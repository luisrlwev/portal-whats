import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { AdminBusiness, AdminMember, OwnerProfile, OwnerTwoStep } from '../types.ts';
import type { Database, Queries } from './database.ts';
import { authenticatorUri, createMfaSecret, verifyMfaCode } from './admin-mfa.ts';

export const sessionLength = 8 * 60 * 60 * 1000;
export const loginAttemptWindow = 5 * 60_000;
const invitationLength = 48 * 60 * 60 * 1000;
const supportLength = 15 * 60 * 1000;
const ownerMfaWindow = 10 * 60 * 1000;
const recoveryCodeCount = 8;
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const randomToken = () => randomBytes(32).toString('hex');
export const loginAccountAttemptKey = (email: string) => `login:account:${email}`;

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

export const businessSuspendedMessage = 'El negocio está suspendido. Contacta a la administración del portal.';

export function findBusinessSuspension(query: Queries, businessId: string) {
  return query.get<{ business_id: string }>('SELECT business_id FROM @suspended_businesses WHERE business_id = ?', businessId);
}

function releaseConversationAssignments(query: Queries, businessId: string, accountId: string) {
  return query.run(`UPDATE @conversations SET assigned_account_id = NULL, work_version = work_version + 1
    WHERE business_id = ? AND assigned_account_id = ?`, businessId, accountId);
}

type Account = { id: string; email: string; password_hash: string | null } & (
  { role: 'member'; business_id: string } | { role: 'superadmin'; business_id: null }
);
type MemberAction = 'suspend' | 'reactivate' | 'delete';
type Owner = { id: string; businessId: string };
type MfaFactor = { secret_encrypted: string; last_counter: number | null };

export async function requireOwner(tx: Queries, actor: Owner) {
  if (await findBusinessSuspension(tx, actor.businessId)) throw new AccountError(403, businessSuspendedMessage);
  const allowed = await tx.get(`SELECT 1 FROM @business_owners o
    LEFT JOIN @suspended_accounts s ON s.account_id = o.account_id
    WHERE o.business_id = ? AND o.account_id = ? AND s.account_id IS NULL`, actor.businessId, actor.id);
  if (!allowed) throw new AccountError(403, 'Solo el dueño puede realizar este cambio.');
}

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
  CREATE TABLE IF NOT EXISTS @admin_mfa (
    account_id TEXT PRIMARY KEY REFERENCES @accounts(id) ON DELETE CASCADE,
    secret_encrypted TEXT NOT NULL, last_counter BIGINT
  );
  CREATE TABLE IF NOT EXISTS @owner_mfa (
    account_id TEXT PRIMARY KEY REFERENCES @accounts(id) ON DELETE CASCADE,
    secret_encrypted TEXT NOT NULL, last_counter BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS @owner_mfa_setup (
    account_id TEXT PRIMARY KEY REFERENCES @accounts(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL, secret_encrypted TEXT NOT NULL, expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS @owner_recovery_codes (
    account_id TEXT NOT NULL REFERENCES @owner_mfa(account_id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL, PRIMARY KEY (account_id, code_hash)
  );
  CREATE TABLE IF NOT EXISTS @invitations (
    token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE REFERENCES @accounts(id), expires_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS @suspended_accounts (
    account_id TEXT PRIMARY KEY REFERENCES @accounts(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS @suspended_businesses (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id)
  );
  CREATE TABLE IF NOT EXISTS @business_owners (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id),
    account_id TEXT NOT NULL UNIQUE REFERENCES @accounts(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS @retired_legacy_accounts (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id)
  );
  CREATE TABLE IF NOT EXISTS @support_access (
    id TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES @accounts(id), session_hash TEXT NOT NULL,
    business_id TEXT NOT NULL REFERENCES @businesses(id), opened_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, closed_at BIGINT
  );
`;

export function accountStore(db: Database, initialKnowledge: string, adminMfaKey?: Buffer) {
  const dummyHash = passwordHash(randomToken());
  const findByEmail = (query: Queries, email: string) => query.get<Account & { suspended: boolean | number; business_suspended: boolean | number }>(`
    SELECT a.*, s.account_id IS NOT NULL AS suspended, b.business_id IS NOT NULL AS business_suspended FROM @accounts a
    LEFT JOIN @suspended_accounts s ON s.account_id = a.id LEFT JOIN @suspended_businesses b ON b.business_id = a.business_id
    WHERE a.email = ?`, email);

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
    return { accountId, token, expiresAt };
  }

  async function findTeamMember(tx: Queries, accountId: string, actor?: Owner) {
    if (actor) await requireOwner(tx, actor);
    const account = await tx.get<Extract<Account, { role: 'member' }> & { owner: boolean | number; suspended: boolean | number }>(`
      SELECT a.*, o.account_id IS NOT NULL AS owner, s.account_id IS NOT NULL AS suspended FROM @accounts a
      LEFT JOIN @business_owners o ON o.account_id = a.id LEFT JOIN @suspended_accounts s ON s.account_id = a.id
      WHERE a.id = ? AND a.role = 'member'`, accountId);
    if (actor && (account?.business_id !== actor.businessId || account.owner)) throw new AccountError(404, 'Colaborador no encontrado.');
    return account;
  }

  async function ownerAccount(tx: Queries, actor: Owner, sessionToken: string) {
    await requireOwner(tx, actor);
    const account = await tx.get<OwnerProfile & { password_hash: string; owner_recovered_at: number | null }>(`
      SELECT a.profile_name AS name, a.email, a.password_hash, s.owner_recovered_at FROM @accounts a
      JOIN @account_sessions s ON s.account_id = a.id
      LEFT JOIN @owner_mfa m ON m.account_id = a.id
      WHERE a.id = ? AND a.business_id = ? AND a.role = 'member' AND a.password_hash IS NOT NULL
        AND s.token_hash = ? AND s.expires_at > ? AND (m.account_id IS NULL OR s.owner_mfa_verified = 1)`,
    actor.id, actor.businessId, tokenHash(sessionToken), Date.now());
    if (!account) throw new AccountError(401, 'Inicia sesión para continuar.');
    return account;
  }

  const ownerFactor = (query: Queries, accountId: string) => query.get<MfaFactor>(
    'SELECT secret_encrypted, last_counter FROM @owner_mfa WHERE account_id = ?', accountId);
  const recentRecovery = (at: number | null) => at !== null && at > Date.now() - ownerMfaWindow;

  function ownerKey() {
    if (!adminMfaKey) throw new AccountError(503, 'La verificación en dos pasos no está disponible por el momento.');
    return adminMfaKey;
  }

  function requireCurrentPassword(password: string, hash: string) {
    if (!verifyPassword(password, hash)) throw new AccountError(400, 'La contraseña actual es incorrecta.');
  }

  async function verifyOwnerFactor(tx: Queries, id: string, factor: MfaFactor, code: string, now: number, invalidStatus = 400) {
    const key = ownerKey();
    const recoveryCode = code.replace(/[\s-]/g, '').toUpperCase();
    if (/^[0-9A-F]{24}$/.test(recoveryCode)) {
      if (await tx.run('DELETE FROM @owner_recovery_codes WHERE account_id = ? AND code_hash = ?', id, tokenHash(recoveryCode))) return true;
    } else {
      const counter = verifyMfaCode(key, id, 'owner', factor.secret_encrypted, code, now, factor.last_counter);
      if (counter !== null) {
        await tx.run('UPDATE @owner_mfa SET last_counter = ? WHERE account_id = ?', counter, id);
        return false;
      }
    }
    throw new AccountError(invalidStatus, 'El código es incorrecto, venció o ya se usó.');
  }

  async function newRecoveryCodes(tx: Queries, id: string) {
    const codes: string[] = [];
    await tx.run('DELETE FROM @owner_recovery_codes WHERE account_id = ?', id);
    for (let index = 0; index < recoveryCodeCount; index += 1) {
      const code = randomBytes(12).toString('hex').toUpperCase();
      await tx.run('INSERT INTO @owner_recovery_codes (account_id, code_hash) VALUES (?, ?)', id, tokenHash(code));
      codes.push(code.match(/.{4}/g)!.join('-'));
    }
    return codes;
  }

  async function issueSession(tx: Queries, id: string, now: number, proof: { admin?: boolean; owner?: boolean; recovered?: boolean }) {
    const token = randomToken();
    await tx.run(`INSERT INTO @account_sessions (token_hash, account_id, expires_at, admin_mfa_verified, owner_mfa_verified, owner_recovered_at)
      VALUES (?, ?, ?, ?, ?, ?)`, tokenHash(token), id, now + sessionLength, proof.admin ? 1 : 0, proof.owner ? 1 : 0, proof.recovered ? now : null);
    return token;
  }

  async function replaceOwnerSessions(tx: Queries, id: string, verified: boolean) {
    await tx.run('DELETE FROM @account_sessions WHERE account_id = ?', id);
    return issueSession(tx, id, Date.now(), { owner: verified });
  }

  return {
    ownerProfile(accountId: string) {
      return db.get<OwnerProfile>('SELECT profile_name AS name, email FROM @accounts WHERE id = ?', accountId);
    },
    saveOwnerProfile(actor: Owner, sessionToken: string, name: string) {
      return db.transaction(async tx => {
        const account = await ownerAccount(tx, actor, sessionToken);
        await tx.run('UPDATE @accounts SET profile_name = ? WHERE id = ?', name, actor.id);
        return { name, email: account.email };
      });
    },
    changeOwnerPassword(actor: Owner, sessionToken: string, currentPassword: string, newPassword: string, code = '') {
      return db.transaction(async tx => {
        const account = await ownerAccount(tx, actor, sessionToken);
        requireCurrentPassword(currentPassword, account.password_hash);
        if (currentPassword === newPassword) throw new AccountError(400, 'Elige una contraseña diferente de la actual.');
        const factor = await ownerFactor(tx, actor.id);
        if (factor) await verifyOwnerFactor(tx, actor.id, factor, code, Date.now());
        const hash = passwordHash(newPassword);
        await tx.run('UPDATE @accounts SET password_hash = ?, password_changed = 1 WHERE id = ?', hash, actor.id);
        await tx.run('DELETE FROM @account_sessions WHERE account_id = ?', actor.id);
        await tx.run('DELETE FROM @owner_mfa_setup WHERE account_id = ?', actor.id);
        if (actor.id === `legacy:${actor.businessId}`) {
          await tx.run('UPDATE @users SET password_hash = ? WHERE business_id = ?', hash, actor.businessId);
          await tx.run('DELETE FROM @sessions WHERE business_id = ?', actor.businessId);
        }
      });
    },
    async ownerTwoStep(id: string, sessionToken: string): Promise<OwnerTwoStep> {
      const state = await db.get<{ enabled: boolean | number; remaining: number; owner_recovered_at: number | null }>(`
        SELECT m.account_id IS NOT NULL AS enabled, s.owner_recovered_at,
          (SELECT COUNT(*) FROM @owner_recovery_codes r WHERE r.account_id = s.account_id) AS remaining
        FROM @account_sessions s LEFT JOIN @owner_mfa m ON m.account_id = s.account_id
        WHERE s.account_id = ? AND s.token_hash = ? AND s.expires_at > ? AND (m.account_id IS NULL OR s.owner_mfa_verified = 1)`,
      id, tokenHash(sessionToken), Date.now());
      if (!state) throw new AccountError(401, 'Inicia sesión para continuar.');
      return { available: Boolean(adminMfaKey), enabled: Boolean(state.enabled), remainingCodes: state.remaining, recentRecovery: recentRecovery(state.owner_recovered_at) };
    },
    prepareOwnerMfa(actor: Owner, sessionToken: string, password: string) {
      return db.transaction(async tx => {
        const account = await ownerAccount(tx, actor, sessionToken);
        requireCurrentPassword(password, account.password_hash);
        if (await ownerFactor(tx, actor.id)) throw new AccountError(409, 'La verificación en dos pasos ya está activa.');
        const { secret, storedSecret } = createMfaSecret(ownerKey(), actor.id, 'owner');
        const expiresAt = Date.now() + ownerMfaWindow;
        await tx.run(`INSERT INTO @owner_mfa_setup (account_id, session_hash, secret_encrypted, expires_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (account_id) DO UPDATE SET session_hash = excluded.session_hash, secret_encrypted = excluded.secret_encrypted,
            expires_at = excluded.expires_at`, actor.id, tokenHash(sessionToken), storedSecret, expiresAt);
        return { secret, uri: authenticatorUri(account.email, secret) };
      });
    },
    cancelOwnerMfaSetup(actor: Owner, sessionToken: string) {
      return db.transaction(async tx => {
        await ownerAccount(tx, actor, sessionToken);
        await tx.run('DELETE FROM @owner_mfa_setup WHERE account_id = ? AND session_hash = ?', actor.id, tokenHash(sessionToken));
      });
    },
    enableOwnerMfa(actor: Owner, sessionToken: string, code: string) {
      return db.transaction(async tx => {
        await ownerAccount(tx, actor, sessionToken);
        const key = ownerKey();
        if (await ownerFactor(tx, actor.id)) throw new AccountError(409, 'La verificación en dos pasos ya está activa.');
        const now = Date.now();
        const pending = await tx.get<{ secret_encrypted: string }>(`SELECT secret_encrypted FROM @owner_mfa_setup
          WHERE account_id = ? AND session_hash = ? AND expires_at > ?`, actor.id, tokenHash(sessionToken), now);
        if (!pending) throw new AccountError(409, 'Inicia de nuevo la configuración para obtener una clave vigente.');
        const counter = verifyMfaCode(key, actor.id, 'owner', pending.secret_encrypted, code, now, null);
        if (counter === null) throw new AccountError(400, 'La app autenticadora no confirmó el código. Prueba con un código nuevo.');
        await tx.run('INSERT INTO @owner_mfa (account_id, secret_encrypted, last_counter) VALUES (?, ?, ?)', actor.id, pending.secret_encrypted, counter);
        await tx.run('DELETE FROM @owner_mfa_setup WHERE account_id = ?', actor.id);
        const recoveryCodes = await newRecoveryCodes(tx, actor.id);
        const token = await replaceOwnerSessions(tx, actor.id, true);
        return { token, recoveryCodes };
      });
    },
    updateOwnerMfa(actor: Owner, sessionToken: string, action: 'disable' | 'replace-codes', password: string, code: string) {
      return db.transaction(async tx => {
        const account = await ownerAccount(tx, actor, sessionToken);
        requireCurrentPassword(password, account.password_hash);
        const factor = await ownerFactor(tx, actor.id);
        if (!factor) throw new AccountError(409, 'Activa la verificación en dos pasos primero.');
        if (action !== 'disable' || code || !recentRecovery(account.owner_recovered_at)) {
          await verifyOwnerFactor(tx, actor.id, factor, code, Date.now());
        }
        let recoveryCodes: string[] | undefined;
        if (action === 'disable') await tx.run('DELETE FROM @owner_mfa WHERE account_id = ?', actor.id);
        else recoveryCodes = await newRecoveryCodes(tx, actor.id);
        const token = await replaceOwnerSessions(tx, actor.id, action !== 'disable');
        return { token, recoveryCodes };
      });
    },
    async authenticate(email: string, password: string) {
      const account = await findByEmail(db, email);
      const valid = verifyPassword(password, account?.password_hash ?? dummyHash);
      if (!valid || !account?.password_hash || account.suspended) return null;
      if (account.business_suspended) throw new AccountError(403, businessSuspendedMessage);
      return account;
    },
    configureAdminMfa(email: string, replace = false) {
      return db.transaction(async tx => {
        if (!adminMfaKey) throw new AccountError(503, 'Configura PORTAL_ADMIN_MFA_KEY para activar la verificación en dos pasos.');
        const account = await findByEmail(tx, email);
        if (account?.role !== 'superadmin' || !account.password_hash || account.suspended) {
          throw new AccountError(404, 'Indica el correo de un superadministrador activo.');
        }
        const enrolled = await tx.get('SELECT 1 FROM @admin_mfa WHERE account_id = ?', account.id);
        if (enrolled && !replace) throw new AccountError(409, 'Ya hay una clave configurada. Usa --replace si necesitas invalidarla.');
        const { secret, storedSecret } = createMfaSecret(adminMfaKey, account.id, 'admin');
        await tx.run(`INSERT INTO @admin_mfa (account_id, secret_encrypted) VALUES (?, ?)
          ON CONFLICT (account_id) DO UPDATE SET secret_encrypted = excluded.secret_encrypted, last_counter = NULL`,
        account.id, storedSecret);
        await tx.run('DELETE FROM @account_sessions WHERE account_id = ?', account.id);
        return secret;
      });
    },
    startSession(account: Account, previousToken: string, code?: string) {
      return db.transaction(async tx => {
        const stored = await findByEmail(tx, account.email);
        if (stored?.id !== account.id || stored.suspended || stored.password_hash !== account.password_hash) {
          throw new AccountError(401, 'Correo o contraseña incorrectos.');
        }
        if (stored.business_suspended) throw new AccountError(403, businessSuspendedMessage);
        const now = Date.now();
        const isAdmin = stored.role === 'superadmin';
        let recovered = false;
        let ownerVerified = false;
        if (isAdmin) {
          const factor = await tx.get<MfaFactor>(
            'SELECT secret_encrypted, last_counter FROM @admin_mfa WHERE account_id = ?', stored.id);
          if (!adminMfaKey || !factor) {
            throw new AccountError(503, 'Activa la verificación en dos pasos del superadministrador para iniciar sesión.');
          }
          if (code === undefined) return { requiresSecondFactor: true } as const;
          const counter = verifyMfaCode(adminMfaKey, stored.id, 'admin', factor.secret_encrypted, code, now, factor.last_counter);
          if (counter === null) throw new AccountError(401, 'El código es incorrecto o ya se usó. Prueba con un código nuevo.');
          await tx.run('UPDATE @admin_mfa SET last_counter = ? WHERE account_id = ?', counter, stored.id);
        } else {
          const factor = await ownerFactor(tx, stored.id);
          if (factor) {
            ownerKey();
            if (code === undefined) return { requiresSecondFactor: true, allowsRecovery: true } as const;
            recovered = await verifyOwnerFactor(tx, stored.id, factor, code, now, 401);
            ownerVerified = true;
          }
        }
        await tx.run('DELETE FROM @account_sessions WHERE expires_at <= ? OR token_hash = ?', now, tokenHash(previousToken));
        const token = await issueSession(tx, stored.id, now, { admin: isAdmin, owner: ownerVerified, recovered });
        await tx.run('DELETE FROM @login_attempts WHERE key_hash = ?', tokenHash(loginAccountAttemptKey(account.email)));
        return token;
      });
    },
    session(token: string) {
      if (!token) return undefined;
      return db.get<Pick<Account, 'id' | 'email'> & (
        { role: 'member'; business_id: string; owner: boolean | number } | { role: 'superadmin'; business_id: null }
      )>(`SELECT a.id, a.email, a.role, a.business_id, o.account_id IS NOT NULL AS owner FROM @account_sessions s JOIN @accounts a ON a.id=s.account_id
          LEFT JOIN @business_owners o ON o.account_id = a.id
          LEFT JOIN @suspended_accounts suspended ON suspended.account_id = a.id
          LEFT JOIN @suspended_businesses b ON b.business_id = a.business_id
          LEFT JOIN @owner_mfa m ON m.account_id = a.id
          WHERE s.token_hash = ? AND s.expires_at > ? AND suspended.account_id IS NULL AND b.business_id IS NULL
            AND (m.account_id IS NULL OR s.owner_mfa_verified = 1)
            AND (a.role <> 'superadmin' OR (? = 1 AND s.admin_mfa_verified = 1))`, tokenHash(token), Date.now(), adminMfaKey ? 1 : 0);
    },
    endSession(token: string) {
      return db.run('DELETE FROM @account_sessions WHERE token_hash = ?', tokenHash(token));
    },
    activate(token: string, password: string) {
      return db.transaction(async tx => {
        const invite = await tx.get<{ account_id: string; business_suspended: boolean | number }>(`SELECT i.account_id, b.business_id IS NOT NULL AS business_suspended FROM @invitations i
          JOIN @accounts a ON a.id=i.account_id LEFT JOIN @suspended_accounts s ON s.account_id = a.id
          LEFT JOIN @suspended_businesses b ON b.business_id = a.business_id
          WHERE i.token_hash = ? AND i.expires_at > ? AND a.password_hash IS NULL AND s.account_id IS NULL`,
        tokenHash(token), Date.now());
        if (!invite) return false;
        if (invite.business_suspended) throw new AccountError(403, businessSuspendedMessage);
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
        await tx.run('INSERT INTO @business_onboarding (business_id, open_on_login) VALUES (?, 1)', id);
        const invitation = await invitePending(tx, undefined, email, id);
        await tx.run('INSERT INTO @business_owners (business_id, account_id) VALUES (?, ?)', id, invitation.accountId);
        return invitation;
      });
    },
    inviteMember(businessId: string, email: string, actor?: Owner) {
      return db.transaction(async tx => {
        if (actor) {
          await requireOwner(tx, actor);
          businessId = actor.businessId;
        }
        if (!await tx.get('SELECT id FROM @businesses WHERE id = ?', businessId)) throw new AccountError(404, 'Negocio no encontrado.');
        const existing = await findByEmail(tx, email);
        canInvite(existing, businessId);
        return invitePending(tx, existing, email, businessId);
      });
    },
    editCollaborator(accountId: string, email: string, actor?: Owner) {
      return db.transaction(async tx => {
        const account = await findTeamMember(tx, accountId, actor);
        if (!account || account.owner) throw new AccountError(404, 'Colaborador no encontrado.');
        if (account.email === email) return null;
        if (await findByEmail(tx, email)) throw new AccountError(409, 'Ese correo ya pertenece a una cuenta.');
        await tx.run('DELETE FROM @account_sessions WHERE account_id = ?', accountId);
        await tx.run('DELETE FROM @invitations WHERE account_id = ?', accountId);
        await tx.run('UPDATE @accounts SET email = ?, password_hash = NULL WHERE id = ?', email, accountId);
        await releaseConversationAssignments(tx, account.business_id, accountId);
        return account.suspended ? null : invitePending(tx, account, email, account.business_id);
      });
    },
    assignOwner(accountId: string) {
      return db.transaction(async tx => {
        const account = await findTeamMember(tx, accountId);
        if (!account) throw new AccountError(404, 'Usuario del negocio no encontrado.');
        if (account.owner) return;
        const assigned = await tx.run('INSERT INTO @business_owners (business_id, account_id) VALUES (?, ?) ON CONFLICT (business_id) DO NOTHING',
          account.business_id, accountId);
        if (!assigned) throw new AccountError(409, 'El negocio ya tiene un dueño asignado.');
      });
    },
    changeMemberAccess(accountId: string, action: MemberAction, actor?: Owner) {
      return db.transaction(async tx => {
        const account = await findTeamMember(tx, accountId, actor);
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
        await releaseConversationAssignments(tx, account.business_id, accountId);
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
    changeBusinessAccess(businessId: string, suspended: boolean) {
      return db.transaction(async tx => {
        if (!await tx.get('SELECT 1 FROM @businesses WHERE id = ?', businessId)) throw new AccountError(404, 'Negocio no encontrado.');
        if (!suspended) {
          await tx.run('DELETE FROM @suspended_businesses WHERE business_id = ?', businessId);
          return;
        }
        await tx.run('INSERT INTO @suspended_businesses (business_id) VALUES (?) ON CONFLICT (business_id) DO NOTHING', businessId);
        await tx.run('DELETE FROM @assistant_jobs WHERE business_id = ?', businessId);
        await tx.run('DELETE FROM @account_sessions WHERE account_id IN (SELECT id FROM @accounts WHERE business_id = ?)', businessId);
        await tx.run('DELETE FROM @sessions WHERE business_id = ?', businessId);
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
    async listBusinesses(businessId?: string) {
      const rows = await db.all<{ id: string; name: string; account_id: string | null; email: string | null; active: boolean | number; suspended: boolean | number; owner: boolean | number; business_suspended: boolean | number }>(`
        SELECT b.id, b.name, a.id AS account_id, a.email, a.password_hash IS NOT NULL AS active, s.account_id IS NOT NULL AS suspended,
          o.account_id IS NOT NULL AS owner, paused.business_id IS NOT NULL AS business_suspended
        FROM @businesses b LEFT JOIN @accounts a ON a.business_id=b.id
        LEFT JOIN @suspended_accounts s ON s.account_id = a.id LEFT JOIN @business_owners o ON o.account_id = a.id
        LEFT JOIN @suspended_businesses paused ON paused.business_id = b.id
        ${businessId ? 'WHERE b.id = ?' : ''} ORDER BY b.name,b.id,a.email`, ...(businessId ? [businessId] : []));
      const businesses = new Map<string, AdminBusiness>();
      for (const row of rows) {
        const business = businesses.get(row.id) ?? { id: row.id, name: row.name, suspended: Boolean(row.business_suspended), members: [] as AdminMember[] };
        if (row.account_id && row.email) business.members.push({ id: row.account_id, email: row.email, active: Boolean(row.active && !row.suspended), suspended: Boolean(row.suspended), businessRole: row.owner ? 'owner' : 'collaborator' });
        businesses.set(row.id, business);
      }
      return [...businesses.values()];
    },
  };
}
