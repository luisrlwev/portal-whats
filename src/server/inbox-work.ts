import { conversationStatuses, inboxSearchLimit } from '../types.ts';
import type { ConversationWork, ConversationWorkInput, InboxFilters, InboxMember, InboxTeam } from '../types.ts';
import { foldInboxSearch, phoneSearchTerm } from '../inbox-search.ts';
import { AccountError, businessSuspendedMessage, findBusinessSuspension, tokenHash } from './accounts.ts';
import type { Database, Queries } from './database.ts';
import { objectFields } from './types.ts';
import type { ConversationRow } from './types.ts';

interface Actor { businessId: string; id: string; sessionToken: string }
export type InboxWorkRow = Pick<ConversationRow, 'work_status' | 'work_status_at' | 'work_version' | 'assigned_account_id' | 'manual_control'> & {
  assigned_email: string | null;
};
export const inboxWorkJoin = 'LEFT JOIN @accounts assignee ON assignee.id = c.assigned_account_id AND assignee.business_id = c.business_id';
export const inboxWorkColumns = 'c.work_status, c.work_status_at, c.work_version, c.assigned_account_id, c.manual_control, assignee.email AS assigned_email';

export function withConversationWork<T extends InboxWorkRow>(row: T) {
  const { work_status, work_status_at, work_version, assigned_account_id, assigned_email, manual_control, ...rest } = row;
  const work: ConversationWork = {
    status: work_status, statusChangedAt: work_status_at, version: work_version, manualControl: Boolean(manual_control),
    assignee: assigned_account_id && assigned_email ? { id: assigned_account_id, email: assigned_email } : null,
  };
  return { ...rest, work };
}

function isWorkStatus(value: unknown): value is ConversationWork['status'] {
  return conversationStatuses.some(status => status === value);
}

export function inboxOptions(params: URLSearchParams): InboxFilters {
  const search = params.get('q')?.trim() ?? '';
  const status = params.get('status') ?? '';
  const assignment = params.get('assignment') ?? '';
  if (search.length > inboxSearchLimit || search.includes('\0')) throw new AccountError(400, 'La búsqueda admite hasta 100 caracteres.');
  if (status !== '' && !isWorkStatus(status)) throw new AccountError(400, 'Selecciona un estado válido.');
  if (assignment !== '' && assignment !== 'mine' && assignment !== 'unassigned') throw new AccountError(400, 'Selecciona un filtro de asignación válido.');
  return { pending: params.get('pending') === '1', search, status, assignment };
}

const accents = 'áéíóúüñÁÉÍÓÚÜÑ';
const unaccented = 'aeiouunaeiouun';
const folded = (column: string) => `LOWER(${[...accents].reduce((sql, accent, i) => `REPLACE(${sql},'${accent}','${unaccented[i]}')`, column)})`;
const nameSearch = folded('c.contact_name');
const usernameSearch = folded('c.contact_username');
const messageSearch = folded('m.body');
const escapedLike = (text: string) => `%${text.replace(/[!%_]/g, '!$&')}%`;

export function inboxSearch(search: string) {
  const normalized = foldInboxSearch(search);
  if (!normalized) return null;
  const pattern = escapedLike(normalized);
  const phone = phoneSearchTerm(search);
  return {
    sql: `(${nameSearch} LIKE ? ESCAPE '!' OR ${usernameSearch} LIKE ? ESCAPE '!'
      OR COALESCE(c.contact_phone, c.contact) LIKE ? ESCAPE '!'
      OR EXISTS (SELECT 1 FROM @messages m WHERE m.business_id = c.business_id AND m.conversation_id = c.id
        AND ${messageSearch} LIKE ? ESCAPE '!'))`,
    args: [pattern, escapedLike(normalized.replace(/^@/, '') || normalized), phone ? escapedLike(phone) : pattern, pattern],
  };
}

const activeMembers = `FROM @accounts a LEFT JOIN @suspended_accounts s ON s.account_id = a.id
  WHERE a.business_id = ? AND a.role = 'member' AND a.password_hash IS NOT NULL AND s.account_id IS NULL`;

export async function inboxTeam(query: Queries, businessId: string, viewerId: string, owner: boolean): Promise<InboxTeam> {
  const members = await query.all<InboxMember>(`SELECT a.id, a.email ${activeMembers}
    ${owner ? '' : 'AND a.id = ?'} ORDER BY a.email`, businessId, ...(owner ? [] : [viewerId]));
  return { viewerId, owner, members };
}

export function conversationWorkInput(value: unknown): ConversationWorkInput {
  const { status, assigneeId, version, manualControl } = objectFields(value);
  if (!isWorkStatus(status) || (assigneeId !== null && (typeof assigneeId !== 'string' || !/^(?:legacy:[ab]|(?:legacy:)?[a-f0-9-]{36})$/.test(assigneeId))) ||
      typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0 ||
      (manualControl !== undefined && typeof manualControl !== 'boolean')) {
    throw new AccountError(400, 'Revisa el estado y el responsable de la conversación.');
  }
  return { status, assigneeId, version, manualControl };
}

export function updateConversationWork(db: Database, actor: Actor, conversationId: string, input: ConversationWorkInput) {
  return db.transaction(async tx => {
    const { businessId, id } = actor;
    if (await findBusinessSuspension(tx, businessId)) throw new AccountError(403, businessSuspendedMessage);
    const account = await tx.get<{ owner: boolean | number }>(`SELECT o.account_id IS NOT NULL AS owner
      FROM @account_sessions ses JOIN @accounts a ON a.id = ses.account_id
      LEFT JOIN @business_owners o ON o.account_id = a.id AND o.business_id = a.business_id
      LEFT JOIN @suspended_accounts suspended ON suspended.account_id = a.id
      WHERE a.business_id = ? AND a.id = ? AND a.role = 'member' AND a.password_hash IS NOT NULL
        AND suspended.account_id IS NULL AND ses.token_hash = ? AND ses.expires_at > ?`,
    businessId, id, tokenHash(actor.sessionToken), Date.now());
    if (!account) throw new AccountError(401, 'Inicia sesión para continuar.');
    const read = () => tx.get<InboxWorkRow & Pick<ConversationRow, 'human_requested_at'>>(`SELECT ${inboxWorkColumns}, c.human_requested_at
      FROM @conversations c ${inboxWorkJoin} WHERE c.business_id = ? AND c.id = ?`, businessId, conversationId);
    const current = await read();
    if (!current) throw new AccountError(404, 'Conversación no encontrada.');
    if (!account.owner && ((current.assigned_account_id && current.assigned_account_id !== id) || (input.assigneeId && input.assigneeId !== id))) {
      throw new AccountError(403, 'Solo el dueño puede repartir conversaciones entre otros integrantes.');
    }
    if (input.assigneeId && !await tx.get(`SELECT 1 ${activeMembers} AND a.id = ?`, businessId, input.assigneeId)) {
      throw new AccountError(422, 'Selecciona un integrante activo de este negocio.');
    }
    const manualControl = input.manualControl ?? Boolean(current.manual_control);
    const changingControl = manualControl !== Boolean(current.manual_control);
    const resuming = input.manualControl === false && (changingControl || current.human_requested_at !== null);
    const changedStatus = input.status !== current.work_status;
    if (!changedStatus && input.assigneeId === current.assigned_account_id && !changingControl && !resuming) return withConversationWork(current).work;
    if (input.version !== current.work_version) throw new AccountError(409, 'La conversación cambió. Revisa sus datos antes de volver a guardar.');
    const closing = changedStatus && input.status === 'resolved';
    const now = Date.now();
    await tx.run(`UPDATE @conversations SET work_status = ?, assigned_account_id = ?, work_status_at = ?, work_version = work_version + 1,
      manual_control = ?, assistant_resumed_at = COALESCE(?, assistant_resumed_at),
      human_requested_at = CASE WHEN ? = 1 THEN NULL ELSE human_requested_at END
      WHERE business_id = ? AND id = ?`, input.status, input.assigneeId, changedStatus ? now : current.work_status_at,
    manualControl ? 1 : 0, resuming ? now : null, closing || resuming ? 1 : 0, businessId, conversationId);
    if (closing || changingControl || resuming) {
      await tx.run('DELETE FROM @assistant_jobs WHERE business_id = ? AND conversation_id = ?', businessId, conversationId);
    }
    return withConversationWork((await read())!).work;
  });
}
