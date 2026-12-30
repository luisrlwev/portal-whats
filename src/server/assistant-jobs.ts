import { randomUUID } from 'node:crypto';
import { findBusinessSuspension, requireOwner } from './accounts.ts';
import type { Database, Queries } from './database.ts';
import { assistantContextLimit } from '../types.ts';
import type { AssistantMessage } from '../types.ts';
import type { attentionPush } from './attention-push.ts';

export const assistantSchema = `
  CREATE TABLE IF NOT EXISTS @assistant_settings (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id), enabled INTEGER NOT NULL CHECK (enabled IN (0, 1))
  );
  CREATE TABLE IF NOT EXISTS @assistant_jobs (
    business_id TEXT NOT NULL, conversation_id TEXT NOT NULL, message_id TEXT NOT NULL,
    inbound_at BIGINT NOT NULL, queued_at BIGINT NOT NULL, lease TEXT, lease_until BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (business_id, conversation_id),
    FOREIGN KEY (business_id, conversation_id) REFERENCES @conversations(business_id, id),
    FOREIGN KEY (business_id, message_id) REFERENCES @messages(business_id, id)
  );
`;

const leaseDuration = 60_000;
const jobLifetime = 15 * 60_000;
export interface AssistantJob { businessId: string; conversationId: string; messageId: string; inboundAt: number; lease: string }
type AssistantInput = { id: string; direction: AssistantMessage['direction']; kind: string; body: string | null; mediaId: string | null };

// A missing preference uses automatic replies. Only an explicit opt-out disables them.
const allowsAutomaticReplies = (businessId: string) => `NOT EXISTS (
  SELECT 1 FROM @assistant_settings settings WHERE settings.business_id = ${businessId} AND settings.enabled = 0)`;

export async function isAssistantJobCurrent(query: Queries, job: AssistantJob) {
  // A manual reply from before an explicit return to AI can share the next inbound's WhatsApp timestamp.
  return Boolean(await query.get(`SELECT 1 FROM @assistant_jobs j
      JOIN @conversations c ON c.business_id = j.business_id AND c.id = j.conversation_id
      WHERE j.business_id = ? AND j.conversation_id = ? AND j.message_id = ? AND j.lease = ? AND j.lease_until > ?
        AND c.human_requested_at IS NULL AND c.manual_control = 0 AND ${allowsAutomaticReplies('j.business_id')}
        AND NOT EXISTS (SELECT 1 FROM @suspended_businesses s WHERE s.business_id = j.business_id)
        AND NOT EXISTS (SELECT 1 FROM @messages m WHERE m.business_id = j.business_id AND m.conversation_id = j.conversation_id
          AND m.direction = 'out' AND m.author = 'human' AND m.status <> 'failed' AND m.occurred_at >= j.inbound_at
          AND (c.assistant_resumed_at IS NULL OR m.occurred_at > c.assistant_resumed_at))`,
  job.businessId, job.conversationId, job.messageId, job.lease, Date.now()));
}

export function assistantJobs(db: Database, raiseAttention: ReturnType<typeof attentionPush>['raise']) {
  async function finish(query: Queries, job: AssistantJob) {
    if (await query.run(`DELETE FROM @assistant_jobs WHERE business_id = ? AND conversation_id = ? AND message_id = ? AND lease = ?`,
      job.businessId, job.conversationId, job.messageId, job.lease)) return false;
    // A newer message can replace the job while the original worker still holds the lease.
    return Boolean(await query.run(`UPDATE @assistant_jobs SET lease = NULL, lease_until = 0
      WHERE business_id = ? AND conversation_id = ? AND lease = ?`, job.businessId, job.conversationId, job.lease));
  }

  return {
    async enabled(businessId: string) {
      return Boolean(await db.get(`SELECT 1 WHERE ${allowsAutomaticReplies('?')}`, businessId));
    },
    setEnabled(businessId: string, ownerId: string, value: boolean) {
      return db.transaction(async tx => {
        await requireOwner(tx, { id: ownerId, businessId });
        await tx.run(`INSERT INTO @assistant_settings (business_id, enabled) VALUES (?, ?)
          ON CONFLICT (business_id) DO UPDATE SET enabled = excluded.enabled`, businessId, value ? 1 : 0);
        if (!value) await tx.run('DELETE FROM @assistant_jobs WHERE business_id = ?', businessId);
      });
    },
    async enqueue(query: Queries, businessId: string, conversationId: string, messageId: string, inboundAt: number) {
      if (inboundAt < Date.now() - jobLifetime) return;
      await query.run(`INSERT INTO @assistant_jobs AS current_job (business_id, conversation_id, message_id, inbound_at, queued_at)
        SELECT ?, ?, ?, ?, ? WHERE ${allowsAutomaticReplies('?')}
        ON CONFLICT (business_id, conversation_id) DO UPDATE SET message_id = excluded.message_id, inbound_at = excluded.inbound_at,
          queued_at = excluded.queued_at WHERE excluded.inbound_at >= current_job.inbound_at`,
      businessId, conversationId, messageId, inboundAt, Date.now(), businessId);
    },
    pending(businessId: string) {
      const now = Date.now();
      return db.all<{ conversationId: string }>(`SELECT conversation_id AS "conversationId" FROM @assistant_jobs
        WHERE business_id = ? AND queued_at > ? AND lease_until <= ? ORDER BY queued_at, conversation_id LIMIT 12`, businessId, now - jobLifetime, now);
    },
    claim(businessId: string, conversationId: string) {
      return db.transaction(async tx => {
        const now = Date.now();
        const lease = randomUUID();
        const job = await tx.get<AssistantJob>(`UPDATE @assistant_jobs SET lease = ?, lease_until = ?
          WHERE business_id = ? AND conversation_id = ? AND queued_at > ? AND lease_until <= ?
          RETURNING business_id AS "businessId", conversation_id AS "conversationId", message_id AS "messageId", inbound_at AS "inboundAt", lease`,
        lease, now + leaseDuration, businessId, conversationId, now - jobLifetime, now);
        if (!job) return;
        if (await isAssistantJobCurrent(tx, job)) return job;
        await finish(tx, job);
      });
    },
    current: isAssistantJobCurrent,
    async input(job: AssistantJob) {
      const message = await db.get<AssistantInput>(`SELECT id, direction, kind, body, media_id AS "mediaId"
        FROM @messages WHERE business_id = ? AND conversation_id = ? AND id = ?`,
        job.businessId, job.conversationId, job.messageId);
      if (!message) return;
      // Incoming WhatsApp timestamps are rounded to seconds. Include outgoing replies from that same second.
      const context = await db.all<AssistantInput>(`SELECT m.id, m.direction, m.kind, m.body, m.media_id AS "mediaId" FROM @messages m
        WHERE m.business_id = ? AND m.conversation_id = ? AND m.id <> ? AND m.status <> 'failed'
          AND m.occurred_at <= CASE WHEN m.direction = 'out' THEN ? ELSE ? END AND (
          (m.kind IN ('text', 'audio') AND m.body IS NOT NULL) OR
          (m.kind = 'audio' AND m.direction = 'in' AND m.media_id IS NOT NULL AND m.occurred_at >= ? AND NOT EXISTS (
            SELECT 1 FROM @messages response WHERE response.business_id = m.business_id AND response.conversation_id = m.conversation_id
              AND response.direction = 'out' AND response.status <> 'failed' AND response.occurred_at > m.occurred_at))
        ) ORDER BY m.occurred_at DESC, m.id DESC LIMIT ?`,
      job.businessId, job.conversationId, job.messageId, job.inboundAt + 999, job.inboundAt, Date.now() - jobLifetime, assistantContextLimit);
      return { message, context: context.reverse() };
    },
    saveTranscript(job: AssistantJob, messageId: string, transcript: string) {
      return db.run(`UPDATE @messages SET body = ? WHERE business_id = ? AND conversation_id = ? AND id = ?
        AND direction = 'in' AND kind = 'audio' AND media_id IS NOT NULL AND body IS NULL`, transcript, job.businessId, job.conversationId, messageId);
    },
    handoff(job: AssistantJob) {
      return db.transaction(async tx => {
        if (await findBusinessSuspension(tx, job.businessId) || !await isAssistantJobCurrent(tx, job)) return;
        await raiseAttention(tx, job.businessId, job.conversationId, Date.now());
      });
    },
    finish: (job: AssistantJob) => db.transaction(tx => finish(tx, job)),
  };
}
