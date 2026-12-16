import type { AssistantQuotaReport, AssistantQuotaRow, AssistantQuotaStatus } from '../types.ts';
import { AccountError } from './accounts.ts';
import type { Database, Queries } from './database.ts';

const defaultLimit = 1_000;
const noticeThreshold = 0.8;

export const assistantQuotaSchema = `
  CREATE TABLE IF NOT EXISTS @assistant_limits (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id),
    conversation_limit BIGINT NOT NULL CHECK (conversation_limit >= 0)
  );
  CREATE TABLE IF NOT EXISTS @assistant_conversations (
    business_id TEXT NOT NULL, usage_month TEXT NOT NULL, conversation_id TEXT NOT NULL,
    PRIMARY KEY (business_id, usage_month, conversation_id),
    FOREIGN KEY (business_id, conversation_id) REFERENCES @conversations(business_id, id)
  );
`;

export function assistantQuotaMonth(at = Date.now()) {
  return new Date(at).toISOString().slice(0, 7);
}

function status({ used, limit }: { used: number; limit: number }): AssistantQuotaStatus {
  if (limit === 0) return 'paused';
  if (used >= limit) return 'reached';
  return used >= Math.ceil(limit * noticeThreshold) ? 'near' : 'available';
}

async function rows(query: Queries, month: string, businessId?: string) {
  const businesses = await query.all<Omit<AssistantQuotaRow, 'status'>>(`
    SELECT b.id AS "businessId", COALESCE(NULLIF(b.name, ''), b.id) AS name,
      COALESCE(l.conversation_limit, ?) AS "limit", COUNT(c.conversation_id) AS used
    FROM @businesses b LEFT JOIN @assistant_limits l ON l.business_id = b.id
    LEFT JOIN @assistant_conversations c ON c.business_id = b.id AND c.usage_month = ?
    ${businessId ? 'WHERE b.id = ?' : ''}
    GROUP BY b.id, b.name, l.conversation_limit ORDER BY b.name, b.id`,
  defaultLimit, month, ...(businessId ? [businessId] : []));
  return businesses.map(row => ({ ...row, status: status(row) }));
}

// Called within the same write transaction that records the request to OpenAI.
export async function admitAssistantConversation(tx: Queries, businessId: string, conversationId: string, requestedAt: number) {
  const month = assistantQuotaMonth(requestedAt);
  const { limit = defaultLimit } = await tx.get<{ limit: number }>(
    'SELECT conversation_limit AS "limit" FROM @assistant_limits WHERE business_id = ?', businessId) ?? {};
  if (limit === 0) return false;
  if (await tx.get('SELECT 1 FROM @assistant_conversations WHERE business_id = ? AND usage_month = ? AND conversation_id = ?', businessId, month, conversationId)) {
    return true;
  }
  const count = await tx.get<{ used: number }>('SELECT COUNT(*) AS used FROM @assistant_conversations WHERE business_id = ? AND usage_month = ?', businessId, month);
  if ((count?.used ?? 0) >= limit) return false;
  await tx.run('INSERT INTO @assistant_conversations (business_id, usage_month, conversation_id) VALUES (?, ?, ?)', businessId, month, conversationId);
  return true;
}

export function assistantQuota(db: Database) {
  return {
    async report(): Promise<AssistantQuotaReport> {
      const month = assistantQuotaMonth();
      return { month, businesses: await rows(db, month) };
    },
    async notice(businessId: string) {
      const [row] = await rows(db, assistantQuotaMonth(), businessId);
      return row?.status ?? 'available';
    },
    setLimit(businessId: string, limit: number) {
      return db.transaction(async tx => {
        if (!await tx.get('SELECT 1 FROM @businesses WHERE id = ?', businessId)) throw new AccountError(404, 'Negocio no encontrado.');
        await tx.run(`INSERT INTO @assistant_limits (business_id, conversation_limit) VALUES (?, ?)
          ON CONFLICT (business_id) DO UPDATE SET conversation_limit = excluded.conversation_limit`, businessId, limit);
        const [row] = await rows(tx, assistantQuotaMonth(), businessId);
        return row;
      });
    },
  };
}
