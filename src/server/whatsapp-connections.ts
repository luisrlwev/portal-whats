import { randomBytes } from 'node:crypto';
import { AccountError, requireOwner, tokenHash } from './accounts.ts';
import type { Database, Queries } from './database.ts';
import type { TokenHealth, WhatsAppAsset } from './meta.ts';
import type { WhatsAppStatus } from '../types.ts';

export const whatsappConnectionSchema = `
  CREATE TABLE IF NOT EXISTS @whatsapp_connections (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id), encrypted_token TEXT NOT NULL,
    connected_at BIGINT NOT NULL, subscribed INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS @whatsapp_signup_attempts (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id), attempt_hash TEXT NOT NULL,
    session_hash TEXT NOT NULL REFERENCES @account_sessions(token_hash) ON DELETE CASCADE, expires_at BIGINT NOT NULL
  );
`;

type Actor = { id: string; businessId: string; sessionToken: string };
type ConnectionHealth = {
  businessId: string; subscribed: number; displayPhone: string; offboarded: number;
  tokenInvalid: number; tokenExpiresAt: number | null;
};
type Connection = WhatsAppAsset & ConnectionHealth & { encryptedToken: string };
const attemptDuration = 30 * 60 * 1000;
const day = 24 * 60 * 60 * 1000;
const checkRetryDelay = 5 * 60 * 1000;
const connectionChanged = () => new AccountError(409, 'La conexión cambió. Vuelve a iniciar desde el portal.');
const connectionVersion = (connection?: Connection) => connection ? tokenHash(connection.encryptedToken) : null;
const healthColumns = `b.id AS "businessId", b.display_phone AS "displayPhone", c.subscribed, c.offboarded, c.token_invalid AS "tokenInvalid",
  c.token_expires_at AS "tokenExpiresAt"`;
const selection = `${healthColumns}, b.waba_id AS "wabaId", b.phone_id AS "phoneId", c.encrypted_token AS "encryptedToken"`;
const joined = 'FROM @whatsapp_connections c JOIN @businesses b ON b.id = c.business_id';
const activity = '(SELECT MAX(inbox.last_message_at) FROM @conversations inbox WHERE inbox.business_id = b.id) AS "lastMessageAt"';

export function whatsappStatus(connection?: ConnectionHealth & { lastMessageAt?: number | null }): WhatsAppStatus {
  const now = Date.now();
  const expiresAt = connection?.tokenExpiresAt ?? null;
  let status: WhatsAppStatus['status'] = 'disconnected';
  if (connection) {
    if (connection.offboarded) status = 'reauthorize';
    else if (expiresAt && expiresAt <= now) status = 'expired';
    else if (connection.tokenInvalid) status = 'reauthorize';
    else if (expiresAt && expiresAt <= now + 14 * day) status = 'expiring';
    else status = connection.subscribed ? 'connected' : 'pending';
  }
  return { status, displayPhone: connection?.displayPhone ?? '', subscribed: Boolean(connection?.subscribed), expiresAt,
    lastMessageAt: connection?.lastMessageAt ?? null };
}

const canSend = (connection?: Connection) => Boolean(connection?.subscribed && !connection.offboarded &&
  !connection.tokenInvalid && (!connection.tokenExpiresAt || connection.tokenExpiresAt > Date.now()));

export function whatsappConnections(db: Database) {
  const read = (query: Queries, businessId: string) => query.get<Connection>(`SELECT ${selection} ${joined} WHERE c.business_id = ?`, businessId);
  async function requireSession(query: Queries, actor: Actor) {
    await requireOwner(query, actor);
    if (!await query.get('SELECT 1 FROM @account_sessions WHERE token_hash = ? AND account_id = ? AND expires_at > ?',
      tokenHash(actor.sessionToken), actor.id, Date.now())) {
      throw new AccountError(401, 'Inicia sesión para continuar.');
    }
  }

  return {
    read: (businessId: string) => read(db, businessId),
    async statuses(businessId?: string) {
      const rows = await db.all<ConnectionHealth & { lastMessageAt: number | null }>(
        `SELECT ${healthColumns}, ${activity} ${joined} ${businessId ? 'WHERE c.business_id = ?' : ''}`, ...(businessId ? [businessId] : []));
      return new Map(rows.map(row => [row.businessId, whatsappStatus(row)]));
    },
    due(businessId?: string) {
      return db.all<Connection>(`SELECT ${selection} ${joined}
        WHERE c.offboarded = 0 AND c.token_check_after <= ? ${businessId ? 'AND c.business_id = ?' : ''}
        ORDER BY c.token_check_after, c.business_id LIMIT 5`, Date.now(), ...(businessId ? [businessId] : []));
    },
    claimHealthCheck(connection: Connection) {
      const now = Date.now();
      return db.run(`UPDATE @whatsapp_connections SET token_check_after = ?
        WHERE business_id = ? AND encrypted_token = ? AND offboarded = 0 AND token_check_after <= ?`,
      now + checkRetryDelay, connection.businessId, connection.encryptedToken, now);
    },
    recordHealth(connection: Connection, health: TokenHealth) {
      const now = Date.now();
      return db.run(`UPDATE @whatsapp_connections SET token_expires_at = COALESCE(?, token_expires_at),
        token_check_after = ?, token_invalid = ? WHERE business_id = ? AND encrypted_token = ? AND offboarded = 0`,
      health.expiresAt, now + day, health.valid ? 0 : 1, connection.businessId, connection.encryptedToken);
    },
    async connected(businessId: string) {
      return canSend(await read(db, businessId));
    },
    async readForSend(query: Queries, businessId: string) {
      const connection = await read(query, businessId);
      return canSend(connection) ? connection : undefined;
    },
    findRoute(query: Queries, wabaId: string, phoneId: string) {
      return query.get<{ id: string; displayPhone: string }>(`
        SELECT b.id, b.display_phone AS "displayPhone" FROM @businesses b JOIN @whatsapp_connections c ON c.business_id = b.id
        WHERE b.waba_id = ? AND b.phone_id = ? AND c.offboarded = 0`, wabaId, phoneId);
    },
    async start(actor: Actor, reconnect: boolean) {
      const attempt = randomBytes(32).toString('hex');
      await db.transaction(async tx => {
        await requireSession(tx, actor);
        const sessionHash = tokenHash(actor.sessionToken);
        const current = await read(tx, actor.businessId);
        if (Boolean(current) !== reconnect) throw connectionChanged();
        await tx.run(`INSERT INTO @whatsapp_signup_attempts (business_id, attempt_hash, session_hash, expires_at, connection_version) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (business_id) DO UPDATE SET attempt_hash = excluded.attempt_hash, session_hash = excluded.session_hash,
          expires_at = excluded.expires_at, connection_version = excluded.connection_version`,
        actor.businessId, tokenHash(attempt), sessionHash, Date.now() + attemptDuration, connectionVersion(current));
      });
      return attempt;
    },
    claim(actor: Actor, attempt: string) {
      return db.transaction(async tx => {
        await requireSession(tx, actor);
        const claimed = await tx.get<{ connection_version: string | null }>(`SELECT connection_version FROM @whatsapp_signup_attempts
          WHERE business_id = ? AND attempt_hash = ? AND session_hash = ? AND expires_at > ?`,
        actor.businessId, tokenHash(attempt), tokenHash(actor.sessionToken), Date.now());
        if (!claimed) throw new AccountError(409, 'La ventana de conexión venció. Inicia de nuevo desde el portal.');
        const current = await read(tx, actor.businessId);
        if (claimed.connection_version !== connectionVersion(current)) throw connectionChanged();
        await tx.run('DELETE FROM @whatsapp_signup_attempts WHERE business_id = ?', actor.businessId);
        return current;
      });
    },
    save(actor: Actor, asset: WhatsAppAsset & { displayPhone: string; encryptedToken: string }, health: TokenHealth | null, previous?: Connection) {
      return db.transaction(async tx => {
        await requireSession(tx, actor);
        const current = await read(tx, actor.businessId);
        if (current?.encryptedToken !== previous?.encryptedToken) throw connectionChanged();
        const now = Date.now();
        if (previous) {
          if (previous.phoneId !== asset.phoneId || previous.wabaId !== asset.wabaId) throw connectionChanged();
          await tx.run(`UPDATE @whatsapp_connections SET encrypted_token = ?, connected_at = ?, subscribed = 1,
            token_expires_at = ?, token_check_after = ?, token_invalid = 0, offboarded = 0 WHERE business_id = ?`,
          asset.encryptedToken, now, health?.expiresAt ?? null, now + (health ? day : checkRetryDelay), actor.businessId);
          return;
        }
        if (await tx.get('SELECT 1 FROM @businesses WHERE phone_id = ? AND id <> ?', asset.phoneId, actor.businessId)) {
          throw new AccountError(409, 'Este número ya está asignado a otro negocio del portal.');
        }
        const previousNumber = await tx.get<{ waba_id: string; phone_id: string }>('SELECT waba_id, phone_id FROM @businesses WHERE id = ?', actor.businessId);
        if (previousNumber && !previousNumber.phone_id.startsWith('pending:') &&
            (previousNumber.phone_id !== asset.phoneId || previousNumber.waba_id !== asset.wabaId)) {
          throw new AccountError(409, 'Selecciona el mismo número y la misma cuenta de WhatsApp que ya están asignados a este negocio.');
        }
        await tx.run('UPDATE @businesses SET waba_id = ?, phone_id = ?, display_phone = ? WHERE id = ?',
          asset.wabaId, asset.phoneId, asset.displayPhone, actor.businessId);
        await tx.run(`INSERT INTO @whatsapp_connections (business_id, encrypted_token, connected_at, token_expires_at, token_check_after)
          VALUES (?, ?, ?, ?, ?)`,
        actor.businessId, asset.encryptedToken, now, health?.expiresAt ?? null, now + (health ? day : checkRetryDelay));
      });
    },
    markSubscribed(connection: Connection) {
      return db.run('UPDATE @whatsapp_connections SET subscribed = 1 WHERE business_id = ? AND encrypted_token = ?', connection.businessId, connection.encryptedToken);
    },
    offboard(query: Queries, wabaId: string, at: number) {
      return query.run(`UPDATE @whatsapp_connections SET offboarded = 1, subscribed = 0, encrypted_token = '',
        token_expires_at = NULL, token_invalid = 1, last_offboard_at = ? WHERE connected_at <= ? AND last_offboard_at < ? AND business_id IN
        (SELECT id FROM @businesses WHERE waba_id = ?)`, at, at, at, wabaId);
    },
  };
}
