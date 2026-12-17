import { randomUUID } from 'node:crypto';
import type { AssistantUsageRow } from '../types.ts';
import { AccountError } from './accounts.ts';
import { admitAssistantConversation } from './assistant-quota.ts';
import { isAssistantJobCurrent } from './assistant-jobs.ts';
import type { AssistantJob } from './assistant-jobs.ts';
import type { Database, Queries } from './database.ts';
import { objectFields } from './types.ts';

export const assistantUsageSchema = `
  CREATE TABLE IF NOT EXISTS @assistant_usage (
    id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES @businesses(id),
    requested_at BIGINT NOT NULL, source TEXT NOT NULL CHECK (source IN ('preview', 'automatic')),
    model TEXT NOT NULL, input_tokens BIGINT, cached_tokens BIGINT, cache_write_tokens BIGINT,
    output_tokens BIGINT, estimated_nano_usd BIGINT
  );
  CREATE INDEX IF NOT EXISTS assistant_usage_period ON @assistant_usage(requested_at, business_id);
`;

export type AssistantUsageScope = { source: 'preview'; businessId: string } | { source: 'automatic'; job: AssistantJob };

function tokens(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export function measureAssistantUsage(result: Record<string, unknown>, requestedModel: string) {
  const model = typeof result.model === 'string' && result.model.length <= 120 ? result.model : requestedModel;
  const usage = objectFields(result.usage);
  const input = tokens(usage.input_tokens);
  const output = tokens(usage.output_tokens);
  const details = objectFields(usage.input_tokens_details);
  const cached = tokens(details.cached_tokens) ?? 0;
  const written = tokens(details.cache_write_tokens) ?? 0;
  const longWrites = tokens(objectFields(details.cache_write_tokens_details).ttl_12h_tokens) ?? 0;
  let estimate: number | null = null;
  const isStandard = result.service_tier == null || ['default', 'standard'].includes(String(result.service_tier));

  if (model === 'gpt-6.1-terra' && isStandard && input !== undefined && input <= 272_000 && output !== undefined &&
      cached + written <= input && longWrites <= written) {
    // Standard USD prices per million tokens: $1 input, $0.05 cached, $1.25/$2.50 cache writes, $5 output.
    // https://developers.openai.com/api/docs/models/gpt-6.1-terra
    const ordinary = input - cached - written;
    estimate = ordinary * 1000 + cached * 50 + (written - longWrites) * 1250 + longWrites * 2500 + output * 5000;
  }

  return { model, input: input ?? null, output: output ?? null, cached: input === undefined ? null : cached,
    written: input === undefined ? null : written, estimate };
}

export function assistantUsage(db: Database) {
  return {
    async start(scope: AssistantUsageScope, model: string, operation: 'reply' | 'transcription' = 'reply') {
      const id = randomUUID();
      const record = (query: Queries, businessId: string, requestedAt: number) =>
        query.run(`INSERT INTO @assistant_usage (id, business_id, requested_at, source, model, operation) VALUES (?, ?, ?, ?, ?, ?)`,
          id, businessId, requestedAt, scope.source, model, operation);
      if (scope.source === 'preview') await record(db, scope.businessId, Date.now());
      else {
        const { job } = scope;
        await db.transaction(async tx => {
          if (!await isAssistantJobCurrent(tx, job)) throw new AccountError(409, 'La conversación ya está siendo atendida.');
          const requestedAt = Date.now();
          if (!await admitAssistantConversation(tx, job.businessId, job.conversationId, requestedAt)) {
            throw new AccountError(429, 'El negocio alcanzó su cupo de conversaciones con IA.');
          }
          await record(tx, job.businessId, requestedAt);
        });
      }
      return id;
    },
    record(id: string, result: Record<string, unknown>, requestedModel: string) {
      const usage = measureAssistantUsage(result, requestedModel);
      return db.run(`UPDATE @assistant_usage SET model = ?, input_tokens = ?, cached_tokens = ?, cache_write_tokens = ?,
        output_tokens = ?, estimated_nano_usd = ? WHERE id = ?`, usage.model, usage.input, usage.cached, usage.written, usage.output, usage.estimate, id);
    },
    recordTranscription(id: string, result: Record<string, unknown>) {
      const usage = objectFields(result.usage);
      // GPT-Transcribe is billed at $0.0045 per minute of audio.
      const estimate = typeof usage.seconds === 'number' ? Math.round(usage.seconds * 75_000) : NaN;
      if (usage.type !== 'duration' || !Number.isSafeInteger(estimate) || estimate < 0) return;
      return db.run('UPDATE @assistant_usage SET estimated_nano_usd = ? WHERE id = ?', estimate, id);
    },
    monthly(month: string) {
      const from = Date.parse(`${month}-01T00:00:00.000Z`);
      const end = new Date(from);
      end.setUTCMonth(end.getUTCMonth() + 1);
      return db.all<AssistantUsageRow>(`
        SELECT b.id AS "businessId", COALESCE(NULLIF(b.name, ''), b.id) AS name,
          CAST(SUM(CASE WHEN u.source = 'preview' THEN 1 ELSE 0 END) AS BIGINT) AS "previewRequests",
          CAST(SUM(CASE WHEN u.source = 'automatic' AND u.operation = 'reply' THEN 1 ELSE 0 END) AS BIGINT) AS "automaticRequests",
          CAST(SUM(CASE WHEN u.operation = 'transcription' THEN 1 ELSE 0 END) AS BIGINT) AS "transcriptionRequests",
          CAST(COALESCE(SUM(u.input_tokens), 0) AS BIGINT) AS "inputTokens",
          CAST(COALESCE(SUM(u.cached_tokens), 0) AS BIGINT) AS "cachedTokens",
          CAST(COALESCE(SUM(u.output_tokens), 0) AS BIGINT) AS "outputTokens",
          CAST(COALESCE(SUM(u.estimated_nano_usd), 0) AS BIGINT) AS "estimatedNanoUsd",
          CAST(SUM(CASE WHEN u.id IS NOT NULL AND u.estimated_nano_usd IS NULL THEN 1 ELSE 0 END) AS BIGINT) AS "unpricedRequests"
        FROM @businesses b LEFT JOIN @assistant_usage u ON u.business_id = b.id AND u.requested_at >= ? AND u.requested_at < ?
        GROUP BY b.id, b.name ORDER BY b.name, b.id`, from, end.valueOf());
    },
  };
}
