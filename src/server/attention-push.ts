import { randomUUID } from 'node:crypto';
import webPush from 'web-push';
import type { PushSubscription } from 'web-push';
import { AccountError, requireOwner } from './accounts.ts';
import type { Database, Queries } from './database.ts';
import { objectFields } from './types.ts';

export interface PushKeys { publicKey: string; privateKey: string; subject: string }
type Owner = { id: string; businessId: string };
type Delivery = { eventId: string; subscriptionId: string; endpoint: string; p256dh: string; auth: string };
const lifetime = 60 * 60_000;
const pushHosts = new Set(['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com',
  'notify.windows.com', 'wns.windows.com']);

export const attentionPushSchema = `
  CREATE TABLE IF NOT EXISTS @attention_push_subscriptions (
    id TEXT PRIMARY KEY, endpoint TEXT UNIQUE NOT NULL, account_id TEXT NOT NULL REFERENCES @accounts(id) ON DELETE CASCADE,
    public_key TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS attention_push_owner ON @attention_push_subscriptions(account_id);
  CREATE TABLE IF NOT EXISTS @attention_push_queue (
    event_id TEXT NOT NULL, subscription_id TEXT NOT NULL REFERENCES @attention_push_subscriptions(id) ON DELETE CASCADE,
    business_id TEXT NOT NULL, conversation_id TEXT NOT NULL, created_at BIGINT NOT NULL, available_at BIGINT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (event_id, subscription_id),
    FOREIGN KEY (business_id, conversation_id) REFERENCES @conversations(business_id, id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS attention_push_due ON @attention_push_queue(available_at, business_id);
`;

export function pushEndpoint(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\\p{C}]/u.test(value) || !value.startsWith('https://')) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.username || url.password || url.port || url.hash || url.pathname === '/') return null;
  const host = url.hostname;
  return pushHosts.has(host) || host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com') ||
    host.endsWith('.wns.windows.com') ? url.href : null;
}

function base64url(value: unknown, length: number) {
  if (typeof value !== 'string' || !/^[\w-]+$/.test(value)) return false;
  const decoded = Buffer.from(value, 'base64url');
  return decoded.length === length && decoded.toString('base64url') === value;
}

export function readPushKeys(publicKey?: string, privateKey?: string, subject?: string): PushKeys | undefined {
  if (!publicKey || !privateKey || !subject || !base64url(publicKey, 65) || !base64url(privateKey, 32)) return;
  try {
    webPush.setVapidDetails(subject, publicKey, privateKey);
    return { publicKey, privateKey, subject };
  } catch { return; }
}

export function attentionPush(db: Database, config?: PushKeys) {
  return {
    async raise(tx: Queries, businessId: string, conversationId: string, at: number) {
      const first = await tx.run(`UPDATE @conversations SET human_requested_at = ?
        WHERE business_id = ? AND id = ? AND human_requested_at IS NULL`, at, businessId, conversationId);
      if (!first) {
        await tx.run('UPDATE @conversations SET human_requested_at = ? WHERE business_id = ? AND id = ?', at, businessId, conversationId);
        return;
      }
      if (!config) return;
      await tx.run('DELETE FROM @attention_push_queue WHERE business_id = ? AND conversation_id = ?', businessId, conversationId);
      await tx.run(`INSERT INTO @attention_push_queue (event_id, subscription_id, business_id, conversation_id, created_at, available_at)
        SELECT ?, s.id, ?, ?, ?, ? FROM @attention_push_subscriptions s JOIN @business_owners o ON o.account_id = s.account_id
        WHERE o.business_id = ? AND s.public_key = ?`, randomUUID(), businessId, conversationId, at, at, businessId, config.publicKey);
    },
    async active(owner: Owner, endpoint: string) {
      return Boolean(config && await db.get(`SELECT 1 FROM @attention_push_subscriptions
        WHERE endpoint = ? AND account_id = ? AND public_key = ?`, endpoint, owner.id, config.publicKey));
    },
    async subscribe(owner: Owner, input: unknown) {
      if (!config) throw new AccountError(503, 'Las notificaciones aún no están configuradas.');
      const { endpoint: rawEndpoint, keys } = objectFields(input);
      const endpoint = pushEndpoint(rawEndpoint);
      const { p256dh, auth } = objectFields(keys);
      if (!endpoint || typeof p256dh !== 'string' || !base64url(p256dh, 65) || typeof auth !== 'string' || !base64url(auth, 16)) {
        throw new AccountError(400, 'La suscripción de este navegador no es válida.');
      }
      await db.transaction(async tx => {
        await requireOwner(tx, owner);
        await tx.run('DELETE FROM @attention_push_subscriptions WHERE endpoint = ? AND account_id <> ?', endpoint, owner.id);
        await tx.run(`INSERT INTO @attention_push_subscriptions (id, endpoint, account_id, public_key, p256dh, auth)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (endpoint) DO UPDATE SET public_key = excluded.public_key,
          p256dh = excluded.p256dh, auth = excluded.auth`, randomUUID(), endpoint, owner.id, config.publicKey, p256dh, auth);
      });
    },
    async disable(owner: Owner, endpoint: string) {
      await db.run('DELETE FROM @attention_push_subscriptions WHERE account_id = ? AND endpoint = ?', owner.id, endpoint);
    },
    async flush(send: (subscription: PushSubscription) => Promise<unknown>, businessId?: string) {
      if (!config) return;
      const now = Date.now();
      const deliveries = await db.transaction(async tx => {
        await tx.run('DELETE FROM @attention_push_queue WHERE created_at <= ? OR attempts >= 3 AND available_at <= ?', now - lifetime, now);
        const due = await tx.all<Delivery>(`SELECT q.event_id AS "eventId", q.subscription_id AS "subscriptionId", s.endpoint, s.p256dh, s.auth
          FROM @attention_push_queue q JOIN @attention_push_subscriptions s ON s.id = q.subscription_id
          JOIN @conversations c ON c.business_id = q.business_id AND c.id = q.conversation_id
          JOIN @business_owners o ON o.business_id = q.business_id AND o.account_id = s.account_id
          LEFT JOIN @suspended_businesses b ON b.business_id = q.business_id
          LEFT JOIN @suspended_accounts a ON a.account_id = s.account_id
          WHERE q.available_at <= ? AND s.public_key = ? AND c.human_requested_at IS NOT NULL
            AND b.business_id IS NULL AND a.account_id IS NULL ${businessId ? 'AND q.business_id = ?' : ''}
          ORDER BY q.created_at LIMIT 30`, now, config.publicKey, ...(businessId ? [businessId] : []));
        for (const row of due) await tx.run(`UPDATE @attention_push_queue SET available_at = ?, attempts = attempts + 1
          WHERE event_id = ? AND subscription_id = ?`, now + 60_000, row.eventId, row.subscriptionId);
        return due;
      });
      await Promise.allSettled(deliveries.map(async row => {
        let status: number | undefined;
        try {
          await send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } });
          status = 201;
        } catch (error) {
          if (typeof error === 'object' && error !== null && 'statusCode' in error && typeof error.statusCode === 'number') status = error.statusCode;
        }
        if (status === 404 || status === 410) {
          await db.run('DELETE FROM @attention_push_subscriptions WHERE id = ?', row.subscriptionId);
        } else if (status !== undefined && status < 500 && status !== 429 && status !== 408) {
          await db.run('DELETE FROM @attention_push_queue WHERE event_id = ? AND subscription_id = ?', row.eventId, row.subscriptionId);
        }
      }));
    },
  };
}

export function sendAttentionPush(keys: PushKeys, subscription: PushSubscription) {
  return webPush.sendNotification(subscription, JSON.stringify({ type: 'attention' }), {
    vapidDetails: keys, TTL: 3600, timeout: 4500, urgency: 'high',
  });
}
