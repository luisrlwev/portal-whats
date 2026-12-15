import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AdminBusiness, AdminMember } from '../types.ts';
import type { Database, Queries } from './database.ts';

export const sessionLength = 8 * 60 * 60 * 1000;
const invitationLength = 48 * 60 * 60 * 1000;
const supportLength = 15 * 60 * 1000;
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const randomToken = () => randomBytes(32).toString('hex');

export function normalizeEmail(value: unknown) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return email.length <= 254 && /^[^\s\0@]+@[^\s\0@]+\.[^\s\0@]+$/.test(email) ? email : '';
}

export function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

export function verifyPassword(password: string, stored: string) {
  const [salt] = stored.split(':');
  return timingSafeEqual(Buffer.from(passwordHash(password, salt)), Buffer.from(stored));
}

export class AccountError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Account = { id: string; email: string; password_hash: string | null } & (
  { role: 'member'; business_id: string } | { role: 'superadmin'; business_id: null }
);
type MemberAction = 'suspend' | 'reactivate' | 'delete';

export const accountSchema = `
  CREATE TABLE IF NOT EXISTS @portal_migrations (id TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS @accounts (
    id TEXT PRIMARY KEY, business_id TEXT REFERENCES @businesses(id),
    email TEXT UNIQUE NOT NULL, password_hash TEXT, role TEXT NOT NULL,
    CHECK ((role = 'member' AND business_id IS NOT NULL) OR (role = 'superadmin' AND business_id IS NULL))
  );
  CREATE INDEX IF NOT EXISTS accounts_business ON @accounts(business_id);
  CREATE UNIQUE INDEX IF NOT EXISTS accounts_superadmin ON @accounts(role) WHERE role = 'superadmin';
  CREATE TABLE IF NOT EXISTS @account_sessions (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES @accounts(id), expires_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS account_sessions_expiry ON @account_sessions(expires_at);
  CREATE TABLE IF NOT EXISTS @invitations (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE REFERENCES @accounts(id), expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS @suspended_accounts (
    account_id TEXT PRIMARY KEY REFERENCES @accounts(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS @retired_legacy_accounts (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id)
  );
  CREATE TABLE IF NOT EXISTS @support_access (
    id TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES @accounts(id), session_hash TEXT NOT NULL,
    business_id TEXT NOT NULL REFERENCES @businesses(id), opened_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, closed_at BIGINT
  );
`;

export function accountStore(db: Database, initialKnowledge: string) {
  const dummyHash = passwordHash(randomToken());
  const findByEmail = (query: Queries, email: string) => query.get<Account & { suspended: boolean | number }>(`
    SELECT a.*, (s.account_id IS NOT NULL) AS suspended FROM @accounts a
    LEFT JOIN @suspended_accounts s ON s.account_id = a.id WHERE a.email = ?`, email);

  function canInvite(account: Awaited<ReturnType<typeof findByEmail>>, businessId: string | null) {
    if (account?.suspended && account.business_id === businessId) throw new AccountError(409, 'Reactiva la cuenta antes de generar una invitación.');
    if (account && (account.business_id !== businessId || account.password_hash)) {
      throw new AccountError(409, 'Ese correo ya pertenece a una cuenta.');
    }
  }

  async function invitePending(tx: Queries, existing: Account | undefined, email: string, businessId: string | null) {
    const accountId = existing?.id ?? randomUUID();
    if (!existing) await tx.run('INSERT INTO @accounts (id,business_id,email,role) VALUES (?,?,?,?)',
      accountId, businessId, email, businessId === null ? 'superadmin' : 'member');
    const token = randomToken();
    const expiresAt = Date.now() + invitationLength;
    await tx.run('INSERT INTO @invitations VALUES (?,?,?) ON CONFLICT (account_id) DO UPDATE SET token_hash=excluded.token_hash, expires_at=excluded.expires_at',
      tokenHash(token), accountId, expiresAt);
    return { token, expiresAt };
  }

  return {
    async authenticate(email: string, password: string) {
      const account = await findByEmail(db, email);
      const valid = verifyPassword(password, account?.password_hash ?? dummyHash);
      return valid && account?.password_hash && !account.suspended ? account : null;
    },
    async startSession(account: Account, previousToken: string) {
      const token = randomToken();
      const now = Date.now();
      await db.transaction(async tx => {
        const stored = await findByEmail(tx, account.email);
        if (stored?.id !== account.id || stored.suspended || stored.password_hash !== account.password_hash) {
          throw new AccountError(401, 'Correo o contraseña incorrectos.');
        }
        await tx.run('DELETE FROM @account_sessions WHERE expires_at <= ? OR token_hash = ?', now, tokenHash(previousToken));
        await tx.run('INSERT INTO @account_sessions VALUES (?, ?, ?)', tokenHash(token), account.id, now + sessionLength);
      });
      return token;
    },
    session(token: string) {
      if (!token) return undefined;
      return db.get<Pick<Account, 'id' | 'email'> & (
        { role: 'member'; business_id: string } | { role: 'superadmin'; business_id: null }
      )>(`SELECT a.id, a.email, a.role, a.business_id FROM @account_sessions s JOIN @accounts a ON a.id=s.account_id
          LEFT JOIN @suspended_accounts suspended ON suspended.account_id = a.id
          WHERE s.token_hash = ? AND s.expires_at > ? AND suspended.account_id IS NULL`, tokenHash(token), Date.now());
    },
    endSession(token: string) {
      return db.run('DELETE FROM @account_sessions WHERE token_hash = ?', tokenHash(token));
    },
    activate(token: string, password: string) {
      return db.transaction(async tx => {
        const invite = await tx.get<{ account_id: string }>(`SELECT i.account_id FROM @invitations i
          JOIN @accounts a ON a.id=i.account_id LEFT JOIN @suspended_accounts s ON s.account_id = a.id
          WHERE i.token_hash = ? AND i.expires_at > ? AND a.password_hash IS NULL AND s.account_id IS NULL`,
        tokenHash(token), Date.now());
        if (!invite) return false;
        await tx.run('UPDATE @accounts SET password_hash = ? WHERE id = ?', passwordHash(password), invite.account_id);
        await tx.run('DELETE FROM @invitations WHERE account_id = ?', invite.account_id);
        return true;
      });
    },
    bootstrapAdmin(email: string, moveBusinessAccountTo?: string) {
      return db.transaction(async tx => {
        const current = await tx.get<Account>("SELECT * FROM @accounts WHERE role = 'superadmin'");
        if (current && (current.email !== email || current.password_hash)) throw new AccountError(409, 'Ya existe un superadministrador.');
        const existing = await findByEmail(tx, email);
        if (moveBusinessAccountTo) {
          if (current?.email === email) throw new AccountError(409, 'El superadministrador ya tiene una invitación. Repite el comando sin --move-business-account-to para renovarla.');
          if (existing?.role !== 'member' || !existing.password_hash || existing.suspended) {
            throw new AccountError(409, 'El correo que se quiere liberar debe pertenecer a una cuenta activa de un negocio.');
          }
          if (await findByEmail(tx, moveBusinessAccountTo) || await tx.get('SELECT 1 FROM @users WHERE email = ?', moveBusinessAccountTo)) {
            throw new AccountError(409, 'El nuevo correo del negocio ya pertenece a una cuenta.');
          }
          await tx.run('UPDATE @accounts SET email = ? WHERE id = ?', moveBusinessAccountTo, existing.id);
          if (existing.id === `legacy:${existing.business_id}`) {
            await tx.run('UPDATE @users SET email = ? WHERE business_id = ? AND email = ?', moveBusinessAccountTo, existing.business_id, email);
          }
          return invitePending(tx, undefined, email, null);
        }
        canInvite(existing, null);
        return invitePending(tx, existing, email, null);
      });
    },
    createBusiness(name: string, email: string) {
      return db.transaction(async tx => {
        if (await findByEmail(tx, email)) throw new AccountError(409, 'Ese correo ya pertenece a una cuenta.');
        const id = randomUUID();
        await tx.run('INSERT INTO @businesses (id,name,waba_id,phone_id) VALUES (?,?,?,?)', id, name, '', `pending:${id}`);
        await tx.run('INSERT INTO @knowledge VALUES (?, ?, 1)', id, initialKnowledge);
        return invitePending(tx, undefined, email, id);
      });
    },
    inviteMember(businessId: string, email: string) {
      return db.transaction(async tx => {
        if (!await tx.get('SELECT id FROM @businesses WHERE id = ?', businessId)) throw new AccountError(404, 'Negocio no encontrado.');
        const existing = await findByEmail(tx, email);
        canInvite(existing, businessId);
        return invitePending(tx, existing, email, businessId);
      });
    },
    changeMemberAccess(accountId: string, action: MemberAction) {
      return db.transaction(async tx => {
        const account = await tx.get<{ business_id: string }>("SELECT business_id FROM @accounts WHERE id = ? AND role = 'member'", accountId);
        if (!account) {
          if (action === 'delete') return;
          throw new AccountError(404, 'Usuario del negocio no encontrado.');
        }
        if (action === 'reactivate') {
          await tx.run('DELETE FROM @suspended_accounts WHERE account_id = ?', accountId);
          return;
        }
        await tx.run('DELETE FROM @account_sessions WHERE account_id = ?', accountId);
        await tx.run('DELETE FROM @invitations WHERE account_id = ?', accountId);
        if (action === 'suspend') {
          await tx.run('INSERT INTO @suspended_accounts (account_id) VALUES (?) ON CONFLICT (account_id) DO NOTHING', accountId);
          return;
        }
        if (accountId === `legacy:${account.business_id}`) {
          await tx.run('INSERT INTO @retired_legacy_accounts (business_id) VALUES (?) ON CONFLICT (business_id) DO NOTHING', account.business_id);
          await tx.run('DELETE FROM @sessions WHERE business_id = ?', account.business_id);
          await tx.run('DELETE FROM @users WHERE business_id = ?', account.business_id);
        }
        await tx.run('DELETE FROM @accounts WHERE id = ?', accountId);
      });
    },
    async openSupport(adminId: string, sessionToken: string, businessId: string) {
      const id = randomUUID();
      const now = Date.now();
      const expiresAt = now + supportLength;
      await db.run('INSERT INTO @support_access (id, admin_id, session_hash, business_id, opened_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, adminId, tokenHash(sessionToken), businessId, now, expiresAt);
      return { id, expiresAt };
    },
    supportBusiness(id: string, sessionToken: string) {
      return db.get<{ business_id: string }>(`SELECT business_id FROM @support_access
        WHERE id = ? AND session_hash = ? AND closed_at IS NULL AND expires_at > ?`, id, tokenHash(sessionToken), Date.now());
    },
    closeSupport(id: string, sessionToken: string) {
      return db.run('UPDATE @support_access SET closed_at = ? WHERE id = ? AND session_hash = ? AND closed_at IS NULL',
        Date.now(), id, tokenHash(sessionToken));
    },
    async listBusinesses() {
      const rows = await db.all<{ id: string; name: string; account_id: string | null; email: string | null; active: boolean | number; suspended: boolean | number }>(`
        SELECT b.id, b.name, a.id AS account_id, a.email, a.password_hash IS NOT NULL AS active, s.account_id IS NOT NULL AS suspended
        FROM @businesses b LEFT JOIN @accounts a ON a.business_id=b.id
        LEFT JOIN @suspended_accounts s ON s.account_id = a.id ORDER BY b.name,b.id,a.email`);
      const businesses = new Map<string, AdminBusiness>();
      for (const row of rows) {
        const business = businesses.get(row.id) ?? { id: row.id, name: row.name, members: [] as AdminMember[] };
        if (row.account_id && row.email) business.members.push({ id: row.account_id, email: row.email, active: Boolean(row.active && !row.suspended), suspended: Boolean(row.suspended) });
        businesses.set(row.id, business);
      }
      return [...businesses.values()];
    },
  };
}
