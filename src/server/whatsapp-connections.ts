import { randomBytes } from 'node:crypto';
import { AccountError, requireOwner, tokenHash } from './accounts.ts';
import type { Database, Queries } from './database.ts';
import type { WhatsAppAsset } from './meta.ts';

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
type Connection = WhatsAppAsset & { businessId: string; encryptedToken: string; subscribed: number; displayPhone: string };
const attemptDuration = 30 * 60 * 1000;

export function whatsappConnections(db: Database) {
  const read = (query: Queries, businessId: string) => query.get<Connection>(`
    SELECT b.id AS "businessId", b.waba_id AS "wabaId", b.phone_id AS "phoneId", b.display_phone AS "displayPhone",
      c.encrypted_token AS "encryptedToken", c.subscribed FROM @whatsapp_connections c
    JOIN @businesses b ON b.id = c.business_id WHERE c.business_id = ?`, businessId);

  return {
    read: (businessId: string) => read(db, businessId),
    async readForSend(query: Queries, businessId: string) {
      const connection = await read(query, businessId);
      return connection?.subscribed ? connection : undefined;
    },
    findRoute(query: Queries, wabaId: string, phoneId: string) {
      return query.get<{ id: string; displayPhone: string }>(`
        SELECT b.id, b.display_phone AS "displayPhone" FROM @businesses b JOIN @whatsapp_connections c ON c.business_id = b.id
        WHERE b.waba_id = ? AND b.phone_id = ?`, wabaId, phoneId);
    },
    async start(actor: Actor) {
      const attempt = randomBytes(32).toString('hex');
      await db.transaction(async tx => {
        await requireOwner(tx, actor);
        const sessionHash = tokenHash(actor.sessionToken);
        if (!await tx.get('SELECT 1 FROM @account_sessions WHERE token_hash = ? AND account_id = ? AND expires_at > ?', sessionHash, actor.id, Date.now())) {
          throw new AccountError(401, 'Inicia sesión para continuar.');
        }
        if ((await read(tx, actor.businessId))?.subscribed) throw new AccountError(409, 'El negocio ya tiene un número conectado.');
        await tx.run(`INSERT INTO @whatsapp_signup_attempts (business_id, attempt_hash, session_hash, expires_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (business_id) DO UPDATE SET attempt_hash = excluded.attempt_hash, session_hash = excluded.session_hash, expires_at = excluded.expires_at`,
        actor.businessId, tokenHash(attempt), sessionHash, Date.now() + attemptDuration);
      });
      return attempt;
    },
    claim(actor: Actor, attempt: string) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        const claimed = await tx.run(`DELETE FROM @whatsapp_signup_attempts WHERE business_id = ? AND attempt_hash = ? AND session_hash = ? AND expires_at > ?
          AND EXISTS (SELECT 1 FROM @account_sessions WHERE token_hash = ? AND account_id = ? AND expires_at > ?)`,
        actor.businessId, tokenHash(attempt), tokenHash(actor.sessionToken), Date.now(), tokenHash(actor.sessionToken), actor.id, Date.now());
        if (!claimed) throw new AccountError(409, 'La ventana de conexión venció. Inicia de nuevo desde el portal.');
      });
    },
    save(actor: Actor, asset: WhatsAppAsset & { displayPhone: string; encryptedToken: string }) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        if (!await tx.get('SELECT 1 FROM @account_sessions WHERE token_hash = ? AND account_id = ? AND expires_at > ?', tokenHash(actor.sessionToken), actor.id, Date.now())) {
          throw new AccountError(401, 'Inicia sesión para continuar.');
        }
        const previous = await read(tx, actor.businessId);
        if (previous?.subscribed || (previous && (previous.phoneId !== asset.phoneId || previous.wabaId !== asset.wabaId))) {
          throw new AccountError(409, 'Ya existe una conexión para este negocio.');
        }
        if (await tx.get('SELECT 1 FROM @businesses WHERE phone_id = ? AND id <> ?', asset.phoneId, actor.businessId)) {
          throw new AccountError(409, 'Este número ya está asignado a otro negocio del portal.');
        }
        const previousNumber = await tx.get<{ phone_id: string }>('SELECT phone_id FROM @businesses WHERE id = ?', actor.businessId);
        if (previousNumber && previousNumber.phone_id !== asset.phoneId && !previousNumber.phone_id.startsWith('pending:') &&
            await tx.get('SELECT 1 FROM @conversations WHERE business_id = ? LIMIT 1', actor.businessId)) {
          throw new AccountError(409, 'El negocio ya tiene conversaciones asociadas a otro número.');
        }
        await tx.run('UPDATE @businesses SET waba_id = ?, phone_id = ?, display_phone = ? WHERE id = ?',
          asset.wabaId, asset.phoneId, asset.displayPhone, actor.businessId);
        await tx.run(`INSERT INTO @whatsapp_connections (business_id, encrypted_token, connected_at) VALUES (?, ?, ?)
          ON CONFLICT (business_id) DO UPDATE SET encrypted_token = excluded.encrypted_token, connected_at = excluded.connected_at`,
        actor.businessId, asset.encryptedToken, Date.now());
      });
    },
    markSubscribed(connection: Connection) {
      return db.run('UPDATE @whatsapp_connections SET subscribed = 1 WHERE business_id = ? AND encrypted_token = ?', connection.businessId, connection.encryptedToken);
    },
    offboard(query: Queries, wabaId: string, at: number) {
      return query.run(`DELETE FROM @whatsapp_connections WHERE connected_at <= ? AND business_id IN
        (SELECT id FROM @businesses WHERE waba_id = ?)`, at, wabaId);
    },
  };
}
