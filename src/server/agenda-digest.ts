import { randomUUID } from 'node:crypto';
import { defaultAgenda, defaultAgendaDigest } from '../agenda.ts';
import type { AgendaDigestReport, AgendaDigestSettings, AgendaDigestStatus } from '../agenda.ts';
import { AccountError, requireOwner } from './accounts.ts';
import { agendaDayAppointments, agendaLocalTime, agendaSettings } from './agenda.ts';
import type { Database, Queries } from './database.ts';
import { objectFields } from './types.ts';
import { portalDashboardPath } from '../site.ts';

export const agendaDigestSchema = `
  CREATE TABLE IF NOT EXISTS @agenda_digest_settings (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id), enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    send_time TEXT NOT NULL, recipient TEXT NOT NULL, template_name TEXT NOT NULL, language TEXT NOT NULL, enabled_at BIGINT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS @agenda_digest_sends (
    business_id TEXT NOT NULL REFERENCES @businesses(id), local_date TEXT NOT NULL, id TEXT NOT NULL,
    status TEXT NOT NULL, reason TEXT, provider_id TEXT, attempted_at BIGINT NOT NULL, attempts INTEGER NOT NULL,
    PRIMARY KEY (business_id, local_date), UNIQUE (business_id, id), UNIQUE (business_id, provider_id)
  );
`;

const retryDelay = 15 * 60_000;
const maxAttempts = 3;
const sendingTimeout = 2 * 60_000;
const fields = 'enabled, send_time AS time, recipient, template_name AS "templateName", language, enabled_at AS "enabledAt"';
type StoredSettings = Omit<AgendaDigestSettings, 'enabled'> & { enabled: number; enabledAt: number };
type LastSend = NonNullable<AgendaDigestReport['last']> & { attemptedAt: number };
type Candidate = { businessId: string; time: string; agenda: string | null; lastDate: string | null;
  status: AgendaDigestStatus | null; attempts: number | null; attemptedAt: number | null };

export interface DigestAttempt {
  id: string;
  recipient: string;
  templateName: string;
  language: string;
  values: string[];
}

export interface DigestResult {
  status: 'accepted' | 'failed' | 'unknown' | 'retry';
  providerId?: string;
  reason?: string;
}

export function agendaDigestInput(value: unknown): AgendaDigestSettings {
  const { enabled, time, recipient, templateName, language } = objectFields(value);
  if (typeof enabled !== 'boolean' || typeof time !== 'string' || !/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/.test(time)) {
    throw new AccountError(400, 'Elige una hora en intervalos de 15 minutos.');
  }
  const phone = typeof recipient === 'string' && /^[+\d ()-]{0,35}$/.test(recipient) ? recipient.replace(/\D/g, '') : null;
  if (phone === null || ((enabled || phone) && !/^[1-9]\d{6,14}$/.test(phone))) {
    throw new AccountError(400, 'Escribe un número de WhatsApp con código de país.');
  }
  if (typeof templateName !== 'string' || !/^[a-z][a-z0-9_]{0,127}$/.test(templateName) ||
      typeof language !== 'string' || !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language)) {
    throw new AccountError(400, 'Revisa el nombre y el código de idioma de la plantilla de Meta.');
  }
  return { enabled, time, recipient: phone, templateName, language };
}

function due(timeZone: string, time: string, at: number) {
  const local = agendaLocalTime(timeZone, at);
  return local.minute >= clockMinutes(time) ? local.date : null;
}

function clockMinutes(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

async function details(query: Queries, businessId: string, date: string, timeZone: string) {
  const appointments = await agendaDayAppointments(query, businessId, date, timeZone);
  const clock = new Intl.DateTimeFormat('es-MX', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const items: string[] = [];
  let length = 0;
  for (const appointment of appointments) {
    const name = appointment.name.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim() || 'Cliente de WhatsApp';
    const item = `${clock.format(appointment.startsAt)} ${Array.from(name).slice(0, 70).join('')}`;
    if (length + item.length + 3 > 560) break;
    items.push(item);
    length += item.length + 3;
  }
  const more = appointments.length - items.length;
  if (more) items.push(`y ${more} más en la agenda`);
  const dateLabel = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
  return [dateLabel.format(new Date(`${date}T00:00:00Z`)), String(appointments.length), items.join(' · ') || 'Sin citas registradas'];
}

export function agendaDigests(db: Database, origin: string) {
  async function claim(businessId: string, at: number) {
    return db.transaction(async tx => {
      const settings = await tx.get<StoredSettings>(`SELECT ${fields} FROM @agenda_digest_settings d
        WHERE d.business_id = ? AND d.enabled = 1
        AND NOT EXISTS (SELECT 1 FROM @suspended_businesses s WHERE s.business_id = d.business_id)
        AND EXISTS (SELECT 1 FROM @business_owners o JOIN @accounts a ON a.id = o.account_id
          WHERE o.business_id = d.business_id AND a.business_id = d.business_id AND a.password_hash IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM @suspended_accounts s WHERE s.account_id = a.id))`, businessId);
      if (!settings) return;
      const { timeZone } = await agendaSettings(tx, businessId);
      const date = due(timeZone, settings.time, at);
      if (!date) return;
      const enabled = agendaLocalTime(timeZone, settings.enabledAt);
      if (enabled.date === date && enabled.minute > clockMinutes(settings.time)) return;
      const current = await tx.get<{ id: string; status: AgendaDigestStatus; attempts: number; attemptedAt: number }>(`
        SELECT id, status, attempts, attempted_at AS "attemptedAt" FROM @agenda_digest_sends WHERE business_id = ? AND local_date = ?`, businessId, date);
      if (current && (current.status !== 'retry' || current.attempts >= maxAttempts || at - current.attemptedAt < retryDelay)) return;
      const id = current?.id ?? randomUUID();
      const attempt = (current?.attempts ?? 0) + 1;
      await tx.run(`INSERT INTO @agenda_digest_sends (business_id, local_date, id, status, attempted_at, attempts)
        VALUES (?, ?, ?, 'sending', ?, ?) ON CONFLICT (business_id, local_date) DO UPDATE
        SET status = 'sending', reason = NULL, attempted_at = excluded.attempted_at, attempts = excluded.attempts`,
      businessId, date, id, at, attempt);
      const values = [...await details(tx, businessId, date, timeZone), `${origin}${portalDashboardPath}`];
      return { id, recipient: settings.recipient, templateName: settings.templateName, language: settings.language, values, attempt };
    });
  }

  return {
    async report(businessId: string) {
      const saved = await db.get<StoredSettings>(`SELECT ${fields} FROM @agenda_digest_settings WHERE business_id = ?`, businessId);
      const { timeZone } = await agendaSettings(db, businessId);
      const last = await db.get<LastSend>(`SELECT local_date AS date, status, reason, attempted_at AS "attemptedAt"
        FROM @agenda_digest_sends WHERE business_id = ? ORDER BY attempted_at DESC LIMIT 1`, businessId);
      const now = Date.now();
      let status = last?.status;
      if (status === 'sending' && last && now - last.attemptedAt > sendingTimeout) status = 'unknown';
      if (status === 'retry' && last?.date !== agendaLocalTime(timeZone, now).date) status = 'failed';
      const settings = saved ? { enabled: Boolean(saved.enabled), time: saved.time, recipient: saved.recipient,
        templateName: saved.templateName, language: saved.language } : defaultAgendaDigest;
      return { settings, timeZone,
        last: last && status ? { date: last.date, status, reason: last.reason } : null };
    },
    save(actor: { businessId: string; id: string }, settings: AgendaDigestSettings) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        const business = await tx.get<{ phone: string }>('SELECT display_phone AS phone FROM @businesses WHERE id = ?', actor.businessId);
        if (settings.enabled && settings.recipient === business?.phone.replace(/\D/g, '')) {
          throw new AccountError(400, 'Usa un número distinto al WhatsApp conectado del negocio.');
        }
        const saved = await tx.get<StoredSettings>(`SELECT ${fields} FROM @agenda_digest_settings WHERE business_id = ?`, actor.businessId);
        const enabledAt = saved?.enabled && saved.time === settings.time ? saved.enabledAt : Date.now();
        await tx.run(`INSERT INTO @agenda_digest_settings (business_id, enabled, send_time, recipient, template_name, language, enabled_at)
          VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (business_id) DO UPDATE SET enabled = excluded.enabled,
          send_time = excluded.send_time, recipient = excluded.recipient, template_name = excluded.template_name,
          language = excluded.language, enabled_at = excluded.enabled_at`,
        actor.businessId, settings.enabled ? 1 : 0, settings.time, settings.recipient, settings.templateName, settings.language, enabledAt);
      });
    },
    async run(at: number, send: (businessId: string, attempt: DigestAttempt) => Promise<DigestResult>) {
      const candidates = await db.all<Candidate>(`SELECT d.business_id AS "businessId", d.send_time AS time, a.settings AS agenda,
        s.local_date AS "lastDate", s.status, s.attempts, s.attempted_at AS "attemptedAt"
        FROM @agenda_digest_settings d LEFT JOIN @agenda_settings a ON a.business_id = d.business_id
        LEFT JOIN @agenda_digest_sends s ON s.business_id = d.business_id AND s.local_date = (
          SELECT MAX(history.local_date) FROM @agenda_digest_sends history WHERE history.business_id = d.business_id)
        WHERE d.enabled = 1`);
      const pending = candidates.filter(candidate => {
        const zone = candidate.agenda ? (JSON.parse(candidate.agenda).timeZone ?? defaultAgenda.timeZone) : defaultAgenda.timeZone;
        const date = due(zone, candidate.time, at);
        return date && (date !== candidate.lastDate || (candidate.status === 'retry' && (candidate.attempts ?? 0) < maxAttempts &&
          at - (candidate.attemptedAt ?? 0) >= retryDelay));
      });
      let failures = 0;
      for (let offset = 0; offset < pending.length; offset += 5) {
        const results = await Promise.allSettled(pending.slice(offset, offset + 5).map(async ({ businessId }) => {
          const attempt = await claim(businessId, at);
          if (!attempt) return;
          const { status, reason, providerId } = await send(businessId, attempt);
          const final = status === 'retry' && attempt.attempt >= maxAttempts ? 'failed' : status;
          await db.run(`UPDATE @agenda_digest_sends SET status = ?, reason = ?, provider_id = COALESCE(?, provider_id)
            WHERE business_id = ? AND id = ? AND status = 'sending'`, final, reason ?? null, providerId ?? null, businessId, attempt.id);
        }));
        failures += results.filter(result => result.status === 'rejected').length;
      }
      return { failures };
    },
    recordStatus(tx: Queries, businessId: string, providerId: string, id: string | null, status: string, reason: string | null) {
      const next = status === 'sent' ? 'accepted' : status === 'failed' ? 'failed' : 'delivered';
      return tx.run(`UPDATE @agenda_digest_sends SET status = ?, reason = ?, provider_id = COALESCE(provider_id, ?)
        WHERE business_id = ? AND (provider_id = ? OR id = ?) AND (provider_id IS NULL OR provider_id = ?)
        AND status <> 'delivered' AND (status <> 'failed' OR ? = 'delivered')`,
      next, reason, providerId, businessId, providerId, id, providerId, next);
    },
  };
}
