import { randomUUID } from 'node:crypto';
import { openDatabase } from './database.ts';
import { AccountError, accountSchema, accountStore, businessSuspendedMessage, findBusinessSuspension, loginAttemptWindow, passwordHash, requireOwner, tokenHash, verifyPassword } from './accounts.ts';
import { PortalSetupError, startupDiagnostic } from './startup-error.ts';
import type { Branding, Knowledge, KnowledgeContent } from '../types.ts';
import type { PortalConfig } from './types.ts';
import { whatsappConnections, whatsappConnectionSchema } from './whatsapp-connections.ts';
import { assistantJobs, assistantSchema } from './assistant-jobs.ts';
import { assistantUsage, assistantUsageSchema } from './assistant-usage.ts';
import { assistantQuota, assistantQuotaMonth, assistantQuotaSchema } from './assistant-quota.ts';
import { faqFiles, faqFilesSchema } from './faq-files.ts';
import { agenda, agendaSchema } from './agenda.ts';
import { agendaDigests, agendaDigestSchema } from './agenda-digest.ts';
import { onboardingSchema, onboardingStore } from './onboarding.ts';
import { blankKnowledge, readKnowledge } from './knowledge.ts';
import { attentionPush, attentionPushSchema } from './attention-push.ts';

export { blankKnowledge } from './knowledge.ts';

interface DemoThread { contact: string; name: string; texts: string[]; minutes?: number; pending?: boolean }
type BrandingRow = Omit<Branding, 'hasLogo'> & { hasLogo: boolean | number };

const schema = `
    CREATE TABLE IF NOT EXISTS @portal_mode (mode TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS @deleted_seed_businesses (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS @businesses (
      id TEXT PRIMARY KEY, waba_id TEXT NOT NULL, phone_id TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL DEFAULT '', display_phone TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS @business_branding (
      business_id TEXT PRIMARY KEY REFERENCES @businesses(id), color TEXT, logo TEXT, version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS @users (
      business_id TEXT PRIMARY KEY REFERENCES @businesses(id), email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS @sessions (
      token_hash TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES @users(business_id), expires_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON @sessions(expires_at);
    CREATE TABLE IF NOT EXISTS @login_attempts (
      key_hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires_at BIGINT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS login_attempts_expiry ON @login_attempts(expires_at);
    CREATE TABLE IF NOT EXISTS @knowledge (
      business_id TEXT PRIMARY KEY REFERENCES @businesses(id), content TEXT NOT NULL, version INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS @conversations (
      business_id TEXT NOT NULL REFERENCES @businesses(id), id TEXT NOT NULL,
      contact TEXT NOT NULL, contact_name TEXT NOT NULL, last_inbound_at BIGINT NOT NULL,
      last_message_at BIGINT NOT NULL, human_requested_at BIGINT,
      contact_phone TEXT, contact_user_id TEXT, contact_username TEXT,
      PRIMARY KEY (business_id, id), UNIQUE (business_id, contact)
    );
    CREATE INDEX IF NOT EXISTS inbox_order ON @conversations(business_id, last_message_at, id);
    CREATE TABLE IF NOT EXISTS @messages (
      business_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL,
      provider_id TEXT, request_id TEXT, direction TEXT NOT NULL, kind TEXT NOT NULL, body TEXT,
      status TEXT NOT NULL, occurred_at BIGINT NOT NULL, author TEXT NOT NULL DEFAULT 'human',
      PRIMARY KEY (business_id, id), UNIQUE (business_id, provider_id), UNIQUE(business_id, conversation_id, request_id),
      FOREIGN KEY (business_id, conversation_id) REFERENCES @conversations(business_id, id)
    );
    CREATE INDEX IF NOT EXISTS thread_order ON @messages(business_id, conversation_id, occurred_at, id);
`;

export async function openStore(config: PortalConfig) {
  const db = await openDatabase(config.database).catch(error => {
    throw new PortalSetupError(startupDiagnostic(error, 'No se pudo preparar el controlador de base de datos'));
  });
  const postgres = config.database.kind === 'postgres';
  let stage = postgres ? 'Conexión a PostgreSQL' : 'Apertura de SQLite';
  try {
    await db.transaction(async ({ get, all, run, exec }) => {
      stage = 'Preparación del esquema portal_whats';
      if (postgres) await exec('CREATE SCHEMA IF NOT EXISTS portal_whats;');
      await exec(schema);
      await exec(accountSchema);
      await exec(attentionPushSchema);
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'team-inbox-v1'")) {
        await exec(`
          ALTER TABLE @conversations ADD COLUMN work_status TEXT NOT NULL DEFAULT 'open' CHECK (work_status IN ('open','in_progress','resolved'));
          ALTER TABLE @conversations ADD COLUMN assigned_account_id TEXT REFERENCES @accounts(id) ON DELETE SET NULL;
          ALTER TABLE @conversations ADD COLUMN work_status_at BIGINT;
          ALTER TABLE @conversations ADD COLUMN work_version INTEGER NOT NULL DEFAULT 0;
          CREATE INDEX IF NOT EXISTS inbox_assignee ON @conversations(business_id, assigned_account_id, last_message_at, id);
        `);
        await run("INSERT INTO @portal_migrations VALUES ('team-inbox-v1')");
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'conversation-control-v1'")) {
        await exec(`
          ALTER TABLE @conversations ADD COLUMN manual_control INTEGER NOT NULL DEFAULT 0 CHECK (manual_control IN (0, 1));
          ALTER TABLE @conversations ADD COLUMN assistant_resumed_at BIGINT;
        `);
        await run("INSERT INTO @portal_migrations VALUES ('conversation-control-v1')");
      }
      await exec(whatsappConnectionSchema);
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'whatsapp-authorization-v1'")) {
        await exec(`
          ALTER TABLE @whatsapp_connections ADD COLUMN token_expires_at BIGINT;
          ALTER TABLE @whatsapp_connections ADD COLUMN token_check_after BIGINT NOT NULL DEFAULT 0;
          ALTER TABLE @whatsapp_connections ADD COLUMN token_invalid INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE @whatsapp_connections ADD COLUMN offboarded INTEGER NOT NULL DEFAULT 0;
          ALTER TABLE @whatsapp_connections ADD COLUMN last_offboard_at BIGINT NOT NULL DEFAULT 0;
          ALTER TABLE @whatsapp_signup_attempts ADD COLUMN connection_version TEXT;
        `);
        await run("INSERT INTO @portal_migrations VALUES ('whatsapp-authorization-v1')");
      }
      await exec(assistantSchema);
      await exec(assistantUsageSchema);
      await exec(assistantQuotaSchema);
      await exec(faqFilesSchema);
      await exec(agendaSchema);
      await exec(onboardingSchema);
      await exec(agendaDigestSchema);
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'whatsapp-audio-v1'")) {
        await exec(`
          ALTER TABLE @messages ADD COLUMN media_id TEXT;
          ALTER TABLE @assistant_usage ADD COLUMN operation TEXT NOT NULL DEFAULT 'reply' CHECK (operation IN ('reply', 'transcription'));
        `);
        await run("INSERT INTO @portal_migrations VALUES ('whatsapp-audio-v1')");
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'message-author-v1'")) {
        const columns = postgres
          ? await all<{ name: string }>("SELECT column_name AS name FROM information_schema.columns WHERE table_schema = 'portal_whats' AND table_name = 'messages'")
          : await all<{ name: string }>('PRAGMA table_info(messages)');
        if (!columns.some(column => column.name === 'author')) await exec("ALTER TABLE @messages ADD COLUMN author TEXT NOT NULL DEFAULT 'human';");
        await run("INSERT INTO @portal_migrations VALUES ('message-author-v1')");
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'assistant-conversation-quota-v1'")) {
        const month = assistantQuotaMonth();
        const start = Date.parse(`${month}-01T00:00:00.000Z`);
        const end = new Date(start);
        end.setUTCMonth(end.getUTCMonth() + 1);
        await run(`INSERT INTO @assistant_conversations (business_id, usage_month, conversation_id)
          SELECT DISTINCT business_id, ?, conversation_id FROM @messages WHERE author = 'ai' AND occurred_at >= ? AND occurred_at < ?
          ON CONFLICT (business_id, usage_month, conversation_id) DO NOTHING`, month, start, end.valueOf());
        await run("INSERT INTO @portal_migrations VALUES ('assistant-conversation-quota-v1')");
      }
      const businessColumns = postgres
        ? await all<{ name: string }>("SELECT column_name AS name FROM information_schema.columns WHERE table_schema='portal_whats' AND table_name='businesses'")
        : await all<{ name: string }>('PRAGMA table_info(businesses)');
      if (!businessColumns.some(column => column.name === 'name')) await exec("ALTER TABLE @businesses ADD COLUMN name TEXT NOT NULL DEFAULT '';");
      if (!businessColumns.some(column => column.name === 'display_phone')) await exec("ALTER TABLE @businesses ADD COLUMN display_phone TEXT NOT NULL DEFAULT '';");
      if (!postgres) {
        const columns = await all<{ name: string }>('PRAGMA table_info(conversations)');
        if (!columns.some(column => column.name === 'contact_phone')) await exec(`
          ALTER TABLE @conversations ADD COLUMN contact_phone TEXT;
          ALTER TABLE @conversations ADD COLUMN contact_user_id TEXT;
          ALTER TABLE @conversations ADD COLUMN contact_username TEXT;
          UPDATE @conversations SET contact_phone=contact;
        `);
      }
      await exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS conversation_phone ON @conversations(business_id, contact_phone);
        CREATE UNIQUE INDEX IF NOT EXISTS conversation_user ON @conversations(business_id, contact_user_id);
      `);
      const mode = config.demo ? 'demo' : 'live';
      const existing = await get<{ mode: string }>('SELECT mode FROM @portal_mode');
      if (existing && existing.mode !== mode) throw new PortalSetupError('Usa bases distintas para demo y operación real.');
      await run('INSERT INTO @portal_mode VALUES (?) ON CONFLICT (mode) DO NOTHING', mode);
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'accounts-v1'")) {
        await run(`INSERT INTO @accounts (id,business_id,email,password_hash,role)
          SELECT 'legacy:' || business_id,business_id,email,password_hash,'member' FROM @users WHERE 1=1 ON CONFLICT (id) DO NOTHING`);
        await run(`INSERT INTO @account_sessions (token_hash,account_id,expires_at)
          SELECT token_hash,'legacy:' || business_id,expires_at FROM @sessions WHERE expires_at > ? ON CONFLICT (token_hash) DO NOTHING`, Date.now());
        await run("INSERT INTO @portal_migrations VALUES ('accounts-v1')");
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'admin-mfa-v1'")) {
        await exec('ALTER TABLE @account_sessions ADD COLUMN admin_mfa_verified INTEGER NOT NULL DEFAULT 0 CHECK (admin_mfa_verified IN (0, 1))');
        await run("INSERT INTO @portal_migrations VALUES ('admin-mfa-v1')");
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'owner-profile-v1'")) {
        await exec(`
          ALTER TABLE @accounts ADD COLUMN profile_name TEXT NOT NULL DEFAULT '';
          ALTER TABLE @accounts ADD COLUMN password_changed INTEGER NOT NULL DEFAULT 0 CHECK (password_changed IN (0, 1));
        `);
        await run("INSERT INTO @portal_migrations VALUES ('owner-profile-v1')");
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'owner-mfa-v1'")) {
        await exec(`
          ALTER TABLE @account_sessions ADD COLUMN owner_mfa_verified INTEGER NOT NULL DEFAULT 0 CHECK (owner_mfa_verified IN (0, 1));
          ALTER TABLE @account_sessions ADD COLUMN owner_recovered_at BIGINT;
        `);
        await run("INSERT INTO @portal_migrations VALUES ('owner-mfa-v1')");
      }
      for (const business of config.businesses) {
        if (await get('SELECT 1 FROM @deleted_seed_businesses WHERE id = ?', business.id)) continue;
        const slot = business.id.toUpperCase();
        stage = `Inicialización del negocio ${slot}`;
        const placeholder = `pending:${business.id}`;
        const record = await get<{ waba_id: string; phone_id: string }>('SELECT waba_id, phone_id FROM @businesses WHERE id = ?', business.id);
        if (!record) {
          await run('INSERT INTO @businesses (id,waba_id,phone_id,name,display_phone) VALUES (?,?,?,?,?)',
            business.id, business.wabaId || placeholder, business.phoneId || placeholder, business.name, business.displayPhone);
        } else if (business.phoneId && record.phone_id === placeholder) {
          await run('UPDATE @businesses SET waba_id = ?, phone_id = ? WHERE id = ?', business.wabaId, business.phoneId, business.id);
        } else if (business.phoneId && (record.waba_id !== business.wabaId || record.phone_id !== business.phoneId)) {
          throw new PortalSetupError(`Los identificadores de WhatsApp del negocio ${slot} no coinciden con los guardados.`);
        }
        await run('UPDATE @businesses SET name = ?, display_phone = ? WHERE id = ?', business.name, business.displayPhone, business.id);
        await run('INSERT INTO @knowledge VALUES (?, ?, 1) ON CONFLICT (business_id) DO NOTHING', business.id, JSON.stringify(blankKnowledge()));
        if (await get('SELECT 1 FROM @retired_legacy_accounts WHERE business_id = ?', business.id)) continue;
        const accountId = `legacy:${business.id}`;
        const user = await get<{ email: string; password_hash: string; password_changed: number }>(
          'SELECT email, password_hash, password_changed FROM @accounts WHERE id = ?', accountId);
        // The demo and integration tests can supply an initial account directly.
        const resetSeed = user && !postgres && (user.email !== business.email ||
          (!user.password_changed && !verifyPassword(business.password, user.password_hash)));
        if (!user || resetSeed) {
          const hash = user?.password_changed ? user.password_hash : passwordHash(business.password);
          await run(`INSERT INTO @accounts (id,business_id,email,password_hash,role) VALUES (?,?,?,?,'member')
            ON CONFLICT(id) DO UPDATE SET email=excluded.email, password_hash=excluded.password_hash`,
          accountId, business.id, business.email, hash);
          await run('DELETE FROM @account_sessions WHERE account_id = ?', accountId);
        }
        if (!user) await run('INSERT INTO @business_owners (business_id, account_id) VALUES (?, ?) ON CONFLICT (business_id) DO NOTHING', business.id, accountId);
      }
      if (!await get("SELECT id FROM @portal_migrations WHERE id = 'business-owners-v1'")) {
        await run(`INSERT INTO @business_owners (business_id, account_id)
          SELECT business_id, COALESCE(MAX(CASE WHEN id = 'legacy:' || business_id THEN id END), MIN(id))
          FROM @accounts WHERE role = 'member' GROUP BY business_id
          HAVING COUNT(*) = 1 OR MAX(CASE WHEN id = 'legacy:' || business_id THEN 1 ELSE 0 END) = 1
          ON CONFLICT (business_id) DO NOTHING`);
        await run("INSERT INTO @portal_migrations VALUES ('business-owners-v1')");
      }
    });
  } catch (error) {
    await db.close().catch(() => undefined);
    throw new PortalSetupError(startupDiagnostic(error, stage));
  }

  const { get, transaction } = db;
  const push = attentionPush(db, config.demo ? undefined : config.attentionPush);
  return {
    ...db,
    accounts: accountStore(db, JSON.stringify(blankKnowledge()), config.adminMfaKey),
    whatsappConnections: whatsappConnections(db),
    attentionPush: push,
    assistantJobs: assistantJobs(db, push.raise),
    assistantUsage: assistantUsage(db),
    assistantQuota: assistantQuota(db),
    agenda: agenda(db),
    onboarding: onboardingStore(db),
    agendaDigests: agendaDigests(db, config.origin),
    faqFiles: faqFiles(db),
    business(businessId: string) {
      return get<{ id: string; name: string; displayPhone: string; suspended: boolean | number }>(`
        SELECT b.id, COALESCE(NULLIF(b.name, ''), b.id) AS name, b.display_phone AS "displayPhone", s.business_id IS NOT NULL AS suspended
        FROM @businesses b LEFT JOIN @suspended_businesses s ON s.business_id = b.id WHERE b.id = ?`, businessId);
    },
    async readBranding(businessId: string): Promise<Branding> {
      const row = await get<BrandingRow>(`SELECT color, logo IS NOT NULL AS "hasLogo", version
        FROM @business_branding WHERE business_id = ?`, businessId);
      return row ? { ...row, hasLogo: Boolean(row.hasLogo) } : { color: null, hasLogo: false, version: 0 };
    },
    async readLogo(businessId: string) {
      return (await get<{ logo: string | null }>('SELECT logo FROM @business_branding WHERE business_id = ?', businessId))?.logo;
    },
    saveBranding(businessId: string, accountId: string, input: { color: string | null; logo?: string | null; version: number }): Promise<Branding | null> {
      return transaction(async tx => {
        await requireOwner(tx, { id: accountId, businessId });
        const current = await tx.get<Pick<BrandingRow, 'hasLogo' | 'version'>>(`SELECT logo IS NOT NULL AS "hasLogo", version
          FROM @business_branding WHERE business_id = ?`, businessId);
        if ((current?.version ?? 0) !== input.version) return null;
        const version = input.version + 1;
        await tx.run(`INSERT INTO @business_branding AS saved (business_id, color, logo, version) VALUES (?, ?, ?, ?)
          ON CONFLICT (business_id) DO UPDATE SET color = excluded.color, version = excluded.version,
          logo = CASE WHEN ? = 1 THEN excluded.logo ELSE saved.logo END`, businessId, input.color, input.logo ?? null, version, input.logo === undefined ? 0 : 1);
        return { color: input.color, hasLogo: Boolean(input.logo === undefined ? current?.hasLogo : input.logo), version };
      });
    },
    async recordLoginAttempt(key: string, maxAttempts = 30) {
      const now = Date.now();
      const hash = tokenHash(key);
      return transaction(async tx => {
        await tx.run('DELETE FROM @login_attempts WHERE expires_at <= ?', now);
        const row = await tx.get<{ attempts: number }>(`INSERT INTO @login_attempts AS rate VALUES (?, 1, ?)
          ON CONFLICT (key_hash) DO UPDATE SET attempts = rate.attempts + 1
          WHERE rate.attempts < ? RETURNING attempts`, hash, now + loginAttemptWindow, maxAttempts);
        return Boolean(row);
      });
    },
    deleteBusiness(businessId: string) {
      return transaction(async tx => {
        if (!await tx.get('SELECT 1 FROM @businesses WHERE id = ?', businessId)) throw new AccountError(404, 'Negocio no encontrado.');
        if (!await findBusinessSuspension(tx, businessId)) throw new AccountError(409, 'Suspende el negocio antes de eliminarlo.');

        // Clear dependent rows first so both SQLite and PostgreSQL keep their foreign keys enforced.
        const tables = [
          'assistant_jobs', 'assistant_conversations', 'assistant_limits', 'assistant_settings', 'assistant_usage',
          'agenda_appointments', 'agenda_offers', 'agenda_settings', 'agenda_closed_dates', 'agenda_digest_settings', 'agenda_digest_sends',
          'messages', 'conversations', 'faq_files', 'knowledge', 'business_branding', 'business_onboarding',
          'whatsapp_signup_attempts', 'whatsapp_connections', 'support_access', 'business_owners',
          'sessions', 'users', 'retired_legacy_accounts', 'suspended_businesses',
        ];
        for (const table of tables) await tx.run(`DELETE FROM @${table} WHERE business_id = ?`, businessId);
        await tx.run('DELETE FROM @invitations WHERE account_id IN (SELECT id FROM @accounts WHERE business_id = ?)', businessId);
        await tx.run('DELETE FROM @account_sessions WHERE account_id IN (SELECT id FROM @accounts WHERE business_id = ?)', businessId);
        await tx.run('DELETE FROM @accounts WHERE business_id = ?', businessId);
        await tx.run('DELETE FROM @businesses WHERE id = ?', businessId);

        if (config.businesses.some(business => business.id === businessId)) {
          await tx.run('INSERT INTO @deleted_seed_businesses VALUES (?) ON CONFLICT (id) DO NOTHING', businessId);
        }
      });
    },
    readKnowledge: (businessId: string, accountName: string) => readKnowledge(db, businessId, accountName),
    saveKnowledge(businessId: string, version: number, content: KnowledgeContent) {
      return transaction(async (tx): Promise<Knowledge | null> => {
        if (await findBusinessSuspension(tx, businessId)) throw new AccountError(403, businessSuspendedMessage);
        if (!await tx.get('SELECT 1 FROM @knowledge WHERE business_id = ? AND version = ?', businessId, version)) return null;
        const files = await tx.all<{ id: string; name: string }>(`SELECT id, name FROM @faq_files
          WHERE business_id = ? AND (expires_at IS NULL OR expires_at > ?)`, businessId, Date.now());
        const byId = new Map(files.map(file => [file.id, file]));
        const selected = new Set<string>();
        const faqs = content.faqs.map(faq => {
          if (!faq.attachment) return faq;
          const attachment = byId.get(faq.attachment.id);
          if (!attachment || selected.has(attachment.id)) {
            throw new AccountError(400, 'Hay un adjunto duplicado o que ya no está disponible. Vuelve a seleccionarlo.');
          }
          selected.add(attachment.id);
          return { ...faq, attachment };
        });
        const saved = { ...content, faqs };
        const ids = [...selected];
        if (ids.length) {
          await tx.run(`UPDATE @faq_files SET expires_at = NULL WHERE business_id = ? AND expires_at IS NOT NULL
            AND id IN (${ids.map(() => '?').join(',')})`, businessId, ...ids);
        }
        await tx.run(`DELETE FROM @faq_files WHERE business_id = ? AND expires_at IS NULL
          ${ids.length ? `AND id NOT IN (${ids.map(() => '?').join(',')})` : ''}`, businessId, ...ids);
        await tx.run('UPDATE @knowledge SET content = ?, version = version + 1 WHERE business_id = ? AND version = ?',
          JSON.stringify(saved), businessId, version);
        return { version: version + 1, content: saved };
      });
    },
    seedDemo(businessId: string, content: KnowledgeContent, conversations: DemoThread[]) {
      return transaction(async tx => {
        if (!await tx.get('SELECT 1 FROM @businesses WHERE id = ?', businessId)) return;
        if (await tx.get('SELECT 1 FROM @conversations WHERE business_id = ? LIMIT 1', businessId)) return;
        await tx.run('UPDATE @knowledge SET content = ? WHERE business_id = ? AND version = 1', JSON.stringify(content), businessId);
        for (const { contact, name, texts, pending, minutes = 10 } of conversations) {
          const id = randomUUID();
          const at = Date.now() - minutes * 60_000;
          await tx.run(`INSERT INTO @conversations (business_id,id,contact,contact_name,last_inbound_at,last_message_at,human_requested_at,contact_phone)
            VALUES (?,?,?,?,?,?,?,?)`, businessId, id, contact, name, at, at, pending ? at : null, contact);
          for (const [index, text] of texts.entries()) await tx.run(`INSERT INTO @messages
            (business_id, id, conversation_id, direction, kind, body, status, occurred_at) VALUES (?, ?, ?, ?, 'text', ?, ?, ?)`,
          businessId, randomUUID(), id, index % 2 ? 'out' : 'in', text, index % 2 ? 'delivered' : 'received', at - (texts.length - index - 1) * 60_000);
        }
      });
    },
  };
}
