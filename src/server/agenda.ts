import { randomBytes, randomUUID } from 'node:crypto';
import { defaultAgenda, shiftAgendaDate } from '../agenda.ts';
import type { AgendaAppointmentTime, AgendaCalendarDay, AgendaCalendarWeek, AgendaCustomer, AgendaCustomerAppointment, AgendaReport, AgendaSettings, AgendaTimeRange, Appointment } from '../agenda.ts';
import { AccountError, requireOwner } from './accounts.ts';
import type { Database, Queries } from './database.ts';
import { admitAssistantConversation } from './assistant-quota.ts';
import type { AssistantJob } from './assistant-jobs.ts';
import { readKnowledge } from './knowledge.ts';
import { objectFields } from './types.ts';

export const agendaSchema = `
  CREATE TABLE IF NOT EXISTS @agenda_settings (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id), settings TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS @agenda_closed_dates (
    business_id TEXT NOT NULL REFERENCES @businesses(id), local_date TEXT NOT NULL,
    PRIMARY KEY (business_id, local_date)
  );
  CREATE TABLE IF NOT EXISTS @agenda_appointments (
    business_id TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL, request_id TEXT NOT NULL,
    starts_at BIGINT NOT NULL, ends_at BIGINT NOT NULL, time_zone TEXT NOT NULL, cancelled_at BIGINT,
    PRIMARY KEY (business_id, id), UNIQUE (business_id, request_id),
    FOREIGN KEY (business_id, conversation_id) REFERENCES @conversations(business_id, id)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS agenda_active_slot ON @agenda_appointments(business_id, starts_at) WHERE cancelled_at IS NULL;
  CREATE INDEX IF NOT EXISTS agenda_customer_history ON @agenda_appointments(business_id, conversation_id, starts_at DESC, id DESC);
  CREATE TABLE IF NOT EXISTS @agenda_offers (
    business_id TEXT NOT NULL, conversation_id TEXT NOT NULL, code TEXT NOT NULL, slots TEXT NOT NULL, expires_at BIGINT NOT NULL,
    PRIMARY KEY (business_id, conversation_id),
    FOREIGN KEY (business_id, conversation_id) REFERENCES @conversations(business_id, id)
  );
`;

const day = 86_400_000;
const minute = 60_000;
const horizon = 14;
const offerLifetime = 15 * minute;
const customerPageSize = 20;
type Owner = { businessId: string; id: string };
type Slot = AgendaTimeRange;
type Reservation = Slot & { timeZone: string };
type AgendaSettingsUpdate = Omit<AgendaSettings, 'includeLocation'> & { includeLocation?: boolean };

function minuteOfDay(time: string) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

export function agendaSettingsInput(value: unknown): AgendaSettingsUpdate {
  const { enabled, includeLocation, timeZone, weekdays, opens, closes, duration } = objectFields(value);
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  if (typeof enabled !== 'boolean' || typeof timeZone !== 'string' || timeZone.length > 80 ||
      (includeLocation !== undefined && typeof includeLocation !== 'boolean') ||
      !Array.isArray(weekdays) || !weekdays.length || weekdays.length > 7 ||
      weekdays.some(item => typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item > 6) ||
      typeof opens !== 'string' || !clock.test(opens) || typeof closes !== 'string' || !clock.test(closes) ||
      typeof duration !== 'number' || !Number.isInteger(duration) || duration < 5 || duration > 120 ||
      minuteOfDay(closes) - minuteOfDay(opens) < duration) {
    throw new AccountError(400, 'Revisa los días, las horas de atención y la duración de la cita.');
  }
  let zone: string;
  try { zone = new Intl.DateTimeFormat('es-MX', { timeZone }).resolvedOptions().timeZone; }
  catch { throw new AccountError(400, 'Ingresa una zona horaria válida, como America/Cancun.'); }
  return { enabled, includeLocation, timeZone: zone, weekdays: [...new Set<number>(weekdays)], opens, closes, duration };
}

function datesIn(timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

function localParts(format: Intl.DateTimeFormat, at: number) {
  const parts = Object.fromEntries(format.formatToParts(at).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minute: Number(parts.hour) * 60 + Number(parts.minute) };
}

function localInstant(format: Intl.DateTimeFormat, date: string, wallMinutes: number) {
  const target = Date.parse(`${date}T00:00:00Z`) + wallMinutes * minute;
  let at = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const local = localParts(format, at);
    const offset = Date.parse(`${local.date}T00:00:00Z`) + local.minute * minute - target;
    if (!offset) return at;
    at -= offset;
  }
  return null;
}

export function agendaDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

export const agendaToday = (timeZone: string) => localParts(datesIn(timeZone), Date.now()).date;

export const agendaLocalTime = (timeZone: string, at: number) => localParts(datesIn(timeZone), at);

export async function agendaDayAppointments(query: Queries, businessId: string, date: string, timeZone: string) {
  const central = Date.parse(`${date}T00:00:00Z`);
  const format = datesIn(timeZone);
  const rows = await query.all<{ startsAt: number; name: string }>(`
    SELECT a.starts_at AS "startsAt", c.contact_name AS name FROM @agenda_appointments a
    JOIN @conversations c ON c.business_id = a.business_id AND c.id = a.conversation_id
    WHERE a.business_id = ? AND a.cancelled_at IS NULL AND a.starts_at >= ? AND a.starts_at < ?
    ORDER BY a.starts_at, a.id`, businessId, central - day, central + 2 * day);
  return rows.filter(row => localParts(format, row.startsAt).date === date);
}

async function savedAgendaSettings(query: Queries, businessId: string): Promise<AgendaSettings | null> {
  const row = await query.get<{ settings: string }>('SELECT settings FROM @agenda_settings WHERE business_id = ?', businessId);
  return row ? { ...defaultAgenda, ...JSON.parse(row.settings) as Partial<AgendaSettings> } : null;
}

export const agendaSettings = async (query: Queries, businessId: string) => (await savedAgendaSettings(query, businessId)) ?? defaultAgenda;

export async function agendaAvailability(query: Queries, businessId: string) {
  const saved = await savedAgendaSettings(query, businessId);
  const agendaVisible = Boolean(saved?.enabled ||
    await query.get('SELECT 1 FROM @agenda_appointments WHERE business_id = ? LIMIT 1', businessId));
  return { reservations: saved?.enabled ?? null, settings: saved ?? defaultAgenda, agendaVisible };
}

export async function saveAgendaSettings(tx: Queries, businessId: string, settings: AgendaSettingsUpdate) {
  const previous = await savedAgendaSettings(tx, businessId);
  const includeLocation = settings.includeLocation ?? previous?.includeLocation ?? defaultAgenda.includeLocation;
  await tx.run(`INSERT INTO @agenda_settings (business_id, settings) VALUES (?, ?)
    ON CONFLICT (business_id) DO UPDATE SET settings = excluded.settings`, businessId, JSON.stringify({ ...settings, includeLocation }));
  await tx.run('DELETE FROM @agenda_offers WHERE business_id = ?', businessId);
  if (previous?.enabled !== settings.enabled) {
    await tx.run('UPDATE @business_onboarding SET test_code = NULL WHERE business_id = ? AND completed_at IS NULL', businessId);
  }
}

const closedDates = (query: Queries, businessId: string, start: string) =>
  query.all<{ date: string }>('SELECT local_date AS date FROM @agenda_closed_dates WHERE business_id = ? AND local_date >= ? ORDER BY local_date', businessId, start);

function matchesHours(settings: AgendaSettings, format: Intl.DateTimeFormat, slot: Slot) {
  const starts = localParts(format, slot.startsAt);
  const ends = localParts(format, slot.endsAt);
  const opens = minuteOfDay(settings.opens);
  return starts.date === ends.date && settings.weekdays.includes(new Date(`${starts.date}T00:00:00Z`).getUTCDay()) &&
    starts.minute >= opens && ends.minute <= minuteOfDay(settings.closes) &&
    ends.minute - starts.minute === settings.duration && (starts.minute - opens) % settings.duration === 0;
}

function worksOn(settings: AgendaSettings, date: string) {
  return settings.weekdays.includes(new Date(`${date}T00:00:00Z`).getUTCDay());
}

function* slotsOn(date: string, settings: AgendaSettings, format: Intl.DateTimeFormat, now: number, busy: Slot[]) {
  const closes = minuteOfDay(settings.closes);
  for (let m = minuteOfDay(settings.opens); m + settings.duration <= closes; m += settings.duration) {
    const startsAt = localInstant(format, date, m);
    if (startsAt === null || startsAt <= now) continue;
    const slot = { startsAt, endsAt: startsAt + settings.duration * minute };
    if (matchesHours(settings, format, slot) && !busy.some(item => item.startsAt < slot.endsAt && item.endsAt > slot.startsAt)) yield slot;
  }
}

const slotsInRange = (query: Queries, businessId: string, from: number, until: number, includeCancelled = false) =>
  query.all<AgendaAppointmentTime & { cancelledAt: number | null }>(`
    SELECT id, starts_at AS "startsAt", ends_at AS "endsAt", cancelled_at AS "cancelledAt" FROM @agenda_appointments
    WHERE business_id = ? AND ends_at > ? AND starts_at < ? ${includeCancelled ? '' : 'AND cancelled_at IS NULL'}
    ORDER BY starts_at, id`, businessId, from, until);

async function availableSlots(query: Queries, businessId: string, settings: AgendaSettings, now: number, preferredDate?: string | null) {
  const format = datesIn(settings.timeZone);
  const today = localParts(format, now).date;
  const busy = await slotsInRange(query, businessId, now, now + (horizon + 2) * day);
  const closed = new Set((await closedDates(query, businessId, today)).map(row => row.date));
  const slots: Slot[] = [];
  for (let i = 0; i <= horizon; i++) {
    const date = shiftAgendaDate(today, i);
    if (closed.has(date) || (preferredDate && date !== preferredDate)) continue;
    if (!worksOn(settings, date)) continue;
    for (const slot of slotsOn(date, settings, format, now, busy)) {
      slots.push(slot);
      if (slots.length === 3) return slots;
    }
  }
  return slots;
}

const reply = (body: string, handoff = false) => ({ body, handoff });
const dateLabel = (at: number, timeZone: string) => new Intl.DateTimeFormat('es-MX', {
  timeZone, weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hour12: false,
}).format(at);
async function confirmation(query: Queries, businessId: string, slot: Reservation, includeLocation: boolean) {
  const text = `Tu reserva está confirmada para el ${dateLabel(slot.startsAt, slot.timeZone)} (hora local del negocio).`;
  if (!includeLocation) return reply(text);
  const { content: { address, googleMapsUrl } } = await readKnowledge(query, businessId);
  const location = [address && `Dirección: ${address}`, googleMapsUrl && `Google Maps: ${googleMapsUrl}`].filter(Boolean);
  return reply([text, ...location].join('\n\n'));
}

function offerMessage(slots: Slot[], timeZone: string) {
  const choices = slots.map((slot, index) => `${index + 1}. ${dateLabel(slot.startsAt, timeZone)}`);
  return `Tengo estos horarios disponibles:\n${choices.join('\n')}\n\nResponde con el número del horario que prefieres.`;
}

async function offer(tx: Queries, job: AssistantJob, settings: AgendaSettings, now: number, preferredDate?: string | null) {
  const slots = await availableSlots(tx, job.businessId, settings, now, preferredDate);
  if (!slots.length) {
    await tx.run('DELETE FROM @agenda_offers WHERE business_id = ? AND conversation_id = ?', job.businessId, job.conversationId);
    return preferredDate ? reply('No encuentro horarios disponibles para esa fecha. ¿Qué otro día te funciona?') :
      reply('No encuentro horarios disponibles en la agenda. Le pediré ayuda al equipo.', true);
  }
  const code = randomBytes(3).toString('hex').toUpperCase();
  await tx.run(`INSERT INTO @agenda_offers (business_id, conversation_id, code, slots, expires_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (business_id, conversation_id) DO UPDATE SET code = excluded.code, slots = excluded.slots, expires_at = excluded.expires_at`,
  job.businessId, job.conversationId, code, JSON.stringify(slots), now + offerLifetime);
  return reply(offerMessage(slots, settings.timeZone));
}

export type AgendaAction = { type: 'offer'; date?: string | null } | { type: 'choose'; code: string; option: number };

export function agenda(db: Database) {
  return {
    settings: (businessId: string) => agendaSettings(db, businessId),
    availability: (businessId: string) => agendaAvailability(db, businessId),
    async calendar(businessId: string, date?: string): Promise<AgendaCalendarWeek> {
      const settings = await agendaSettings(db, businessId);
      const { timeZone } = settings;
      const format = datesIn(timeZone);
      const now = Date.now();
      const today = localParts(format, now).date;
      const reference = date ?? today;
      const weekday = new Date(`${reference}T00:00:00Z`).getUTCDay();
      const start = shiftAgendaDate(reference, -((weekday + 6) % 7));
      const end = shiftAgendaDate(start, 7);
      const from = Date.parse(`${start}T00:00:00Z`) - day;
      const until = Date.parse(`${end}T00:00:00Z`) + day;
      const [appointments, blocks] = await Promise.all([
        slotsInRange(db, businessId, from, until, true),
        db.all<{ date: string }>(`SELECT local_date AS date FROM @agenda_closed_dates
          WHERE business_id = ? AND local_date >= ? AND local_date < ?`, businessId, start, end),
      ]);
      const closed = new Set(blocks.map(block => block.date));
      const appointmentDates = appointments.map(({ cancelledAt, ...slot }) => ({ slot, cancelledAt,
        first: localParts(format, slot.startsAt).date, last: localParts(format, slot.endsAt - 1).date }));
      const days = Array.from({ length: 7 }, (_, index): AgendaCalendarDay => {
        const date = shiftAgendaDate(start, index);
        const status = closed.has(date) ? 'blocked' : worksOn(settings, date) ? 'open' : 'closed';
        const visits = appointmentDates.filter(({ first, last }) => first <= date && date <= last);
        const occupied = visits.filter(({ cancelledAt }) => cancelledAt === null).map(({ slot }) => slot);
        const cancelled = visits.filter(({ cancelledAt }) => cancelledAt !== null).map(({ slot }) => slot);
        const available = status === 'open' && date >= today ? [...slotsOn(date, settings, format, now, occupied)] : [];
        return { date, status, available, occupied, cancelled };
      });
      return { today, timeZone, days };
    },
    async choice(job: AssistantJob, text: string): Promise<AgendaAction | null> {
      const legacy = /^CITA\s+([A-F0-9]{6})-([1-3])[.!]?$/i.exec(text);
      if (legacy) return { type: 'choose', code: legacy[1].toUpperCase(), option: Number(legacy[2]) };
      const number = /^(?:(?:la\s+)?opci[oó]n\s+)?([1-3])[.!]?$/i.exec(text);
      if (!number) return null;

      // WhatsApp timestamps are in seconds. Ignore choices sent before this list was created.
      const offer = await db.get<{ code: string }>(`SELECT code FROM @agenda_offers
        WHERE business_id = ? AND conversation_id = ? AND expires_at < ?`,
      job.businessId, job.conversationId, job.inboundAt + offerLifetime + 1000);
      return offer ? { type: 'choose', code: offer.code, option: Number(number[1]) } : null;
    },
    async customer(businessId: string, appointmentId: string, before: string | null): Promise<AgendaCustomer> {
      const contact = await db.get<{ conversationId: string; name: string; phone: string | null }>(`
        SELECT c.id AS "conversationId", c.contact_name AS name, c.contact_phone AS phone
        FROM @agenda_appointments a JOIN @conversations c ON c.business_id = a.business_id AND c.id = a.conversation_id
        WHERE a.business_id = ? AND a.id = ?`, businessId, appointmentId);
      if (!contact) throw new AccountError(404, 'No se encontró la ficha del cliente.');
      const { conversationId, name, phone } = contact;
      const cursor = before ? await db.get<Pick<AgendaAppointmentTime, 'id' | 'startsAt'>>(`
        SELECT id, starts_at AS "startsAt" FROM @agenda_appointments WHERE business_id = ? AND conversation_id = ? AND id = ?`,
      businessId, conversationId, before) : undefined;
      if (before && !cursor) throw new AccountError(404, 'No se encontró esta página del historial.');
      const rows = await db.all<AgendaCustomerAppointment>(`
        SELECT id, starts_at AS "startsAt", ends_at AS "endsAt", time_zone AS "timeZone",
          CASE WHEN cancelled_at IS NOT NULL THEN 'cancelled' WHEN ends_at <= ? THEN 'past' ELSE 'scheduled' END AS status
        FROM @agenda_appointments WHERE business_id = ? AND conversation_id = ?
        ${cursor ? 'AND (starts_at, id) < (?, ?)' : ''} ORDER BY starts_at DESC, id DESC LIMIT ?`,
      Date.now(), businessId, conversationId, ...(cursor ? [cursor.startsAt, cursor.id] : []), customerPageSize + 1);
      const appointments = rows.slice(0, customerPageSize);
      return { name, phone, appointments, next: rows[customerPageSize] ? rows[customerPageSize - 1].id : null };
    },
    async report(businessId: string): Promise<AgendaReport> {
      const { settings, agendaVisible } = await agendaAvailability(db, businessId);
      const appointments = await db.all<Appointment>(`
        SELECT a.id, a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.time_zone AS "timeZone",
          c.contact_name AS "contactName", c.contact_phone AS "contactPhone", m.status AS confirmation
        FROM @agenda_appointments a JOIN @conversations c ON c.business_id = a.business_id AND c.id = a.conversation_id
        LEFT JOIN @messages m ON m.business_id = a.business_id AND m.conversation_id = a.conversation_id AND m.request_id = a.request_id
        WHERE a.business_id = ? AND a.cancelled_at IS NULL AND a.ends_at > ? ORDER BY a.starts_at LIMIT 200`, businessId, Date.now());
      const dates = await closedDates(db, businessId, localParts(datesIn(settings.timeZone), Date.now()).date);
      return { settings, agendaVisible, appointments, closedDates: dates.map(row => row.date) };
    },
    setSettings(actor: Owner, settings: AgendaSettingsUpdate) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        await saveAgendaSettings(tx, actor.businessId, settings);
      });
    },
    setClosedDate(actor: Owner, date: string, closed: boolean) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        if (closed) await tx.run('INSERT INTO @agenda_closed_dates (business_id, local_date) VALUES (?, ?) ON CONFLICT DO NOTHING', actor.businessId, date);
        else await tx.run('DELETE FROM @agenda_closed_dates WHERE business_id = ? AND local_date = ?', actor.businessId, date);
      });
    },
    cancel(actor: Owner, id: string) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        if (!await tx.run('UPDATE @agenda_appointments SET cancelled_at = ? WHERE business_id = ? AND id = ? AND cancelled_at IS NULL',
          Date.now(), actor.businessId, id)) throw new AccountError(404, 'Cita activa no encontrada.');
      });
    },
    async prepareReply(tx: Queries, job: AssistantJob, action: AgendaAction) {
      const now = Date.now();
      const { businessId, conversationId, messageId } = job;
      const settings = await agendaSettings(tx, businessId);
      if (!await admitAssistantConversation(tx, businessId, conversationId, now)) throw new AccountError(429, 'El negocio alcanzó su cupo de IA.');
      if (!settings.enabled) return reply('Le pediré al equipo que te ayude con la reserva.', true);
      const previous = await tx.get<Reservation>(`SELECT starts_at AS "startsAt", ends_at AS "endsAt", time_zone AS "timeZone"
        FROM @agenda_appointments WHERE business_id = ? AND conversation_id = ? AND cancelled_at IS NULL AND starts_at > ?
        ORDER BY starts_at LIMIT 1`, businessId, conversationId, now);
      if (previous) return reply(`Ya tienes una reserva confirmada para el ${dateLabel(previous.startsAt, previous.timeZone)}. Para cambiarla, puedes pedir apoyo al equipo.`);
      if (action.type === 'offer') return offer(tx, job, settings, now, action.date);
      const choice = await tx.get<{ code: string; slots: string; expires: number }>(`SELECT code, slots, expires_at AS expires
        FROM @agenda_offers WHERE business_id = ? AND conversation_id = ?`, businessId, conversationId);
      const validOffer = choice && choice.code === action.code && choice.expires > now;
      const slots = validOffer ? JSON.parse(choice.slots) as Slot[] : [];
      const slot = slots[action.option - 1];
      if (validOffer && !slot) return reply(`Esa opción no aparece en la lista. ${offerMessage(slots, settings.timeZone)}`);
      const format = datesIn(settings.timeZone);
      if (!slot || slot.startsAt <= now || !matchesHours(settings, format, slot) ||
          await tx.get('SELECT 1 FROM @agenda_closed_dates WHERE business_id = ? AND local_date = ?', businessId, localParts(format, slot.startsAt).date) ||
          await tx.get(`SELECT 1 FROM @agenda_appointments WHERE business_id = ? AND cancelled_at IS NULL
            AND starts_at < ? AND ends_at > ? LIMIT 1`, businessId, slot.endsAt, slot.startsAt)) {
        const next = await offer(tx, job, settings, now);
        return { ...next, body: `Ese horario ya no está disponible. ${next.body}` };
      }
      await tx.run(`INSERT INTO @agenda_appointments
        (business_id, id, conversation_id, request_id, starts_at, ends_at, time_zone) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      businessId, randomUUID(), conversationId, messageId, slot.startsAt, slot.endsAt, settings.timeZone);
      await tx.run('DELETE FROM @agenda_offers WHERE business_id = ? AND conversation_id = ?', businessId, conversationId);
      return confirmation(tx, businessId, { ...slot, timeZone: settings.timeZone }, settings.includeLocation);
    },
  };
}
