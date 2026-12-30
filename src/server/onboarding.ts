import { randomBytes } from 'node:crypto';
import type { OnboardingProgress } from '../types.ts';
import { AccountError, requireOwner } from './accounts.ts';
import { agendaAvailability, agendaSettings, saveAgendaSettings } from './agenda.ts';
import type { Database, Queries } from './database.ts';
import { readKnowledge } from './knowledge.ts';

export const onboardingSchema = `
  CREATE TABLE IF NOT EXISTS @business_onboarding (
    business_id TEXT PRIMARY KEY REFERENCES @businesses(id),
    open_on_login INTEGER NOT NULL DEFAULT 0 CHECK (open_on_login IN (0, 1)),
    preview_version INTEGER, test_code TEXT, completed_at BIGINT
  );
`;

type Owner = { id: string; businessId: string };
type Capabilities = Pick<OnboardingProgress, 'assistantAvailable' | 'assistantEnabled' | 'whatsappAvailable' | 'whatsappConnected'>;
type Business = { id: string; name: string };
type OnboardingRow = { preview_version: number | null; test_code: string | null; completed_at: number | null };
type Action = 'later' | 'disable-bookings' | 'start-test' | 'finish';

function testMessage(code: string, reservations: boolean) {
  const question = reservations ? 'Hola, quiero agendar una cita.' : 'Hola, ¿qué servicios ofrecen?';
  return `${question} Referencia de prueba: CPW-${code}`;
}

async function readTest(query: Queries, businessId: string, code: string, reservations: boolean) {
  const message = testMessage(code, reservations);
  const evidence = await query.get<{ replyDelivered: boolean | number; bookingConfirmed: boolean | number }>(`
    WITH evidence AS (SELECT EXISTS (
      SELECT 1 FROM @messages reply WHERE reply.business_id = inbound.business_id
        AND reply.conversation_id = inbound.conversation_id
        AND reply.direction = 'out' AND reply.status IN ('delivered', 'read')
        AND ((reply.author = 'ai' AND reply.request_id = inbound.id)
          OR (? = 1 AND reply.author = 'human' AND reply.request_id IS NOT NULL AND reply.occurred_at >= inbound.occurred_at))
    ) AS "replyDelivered", CASE WHEN ? = 1 THEN EXISTS (
      SELECT 1 FROM @agenda_appointments a
      JOIN @messages choice ON choice.business_id = a.business_id AND choice.conversation_id = a.conversation_id AND choice.id = a.request_id
      JOIN @messages confirmation ON confirmation.business_id = a.business_id AND confirmation.conversation_id = a.conversation_id
        AND confirmation.request_id = a.request_id
      WHERE a.business_id = inbound.business_id AND a.conversation_id = inbound.conversation_id
        AND choice.direction = 'in' AND choice.id <> inbound.id AND choice.occurred_at >= inbound.occurred_at
        AND confirmation.direction = 'out' AND confirmation.author = 'ai' AND confirmation.status IN ('delivered', 'read')
    ) ELSE FALSE END AS "bookingConfirmed"
    FROM @messages inbound
    WHERE inbound.business_id = ? AND inbound.direction = 'in' AND inbound.kind = 'text'
      AND inbound.provider_id IS NOT NULL AND inbound.body = ?)
    SELECT * FROM evidence
    ORDER BY ("replyDelivered" AND "bookingConfirmed") DESC, "replyDelivered" DESC, "bookingConfirmed" DESC
    LIMIT 1`, reservations ? 0 : 1, reservations ? 1 : 0, businessId, message);
  return { message, received: Boolean(evidence), replyDelivered: Boolean(evidence?.replyDelivered),
    bookingConfirmed: Boolean(evidence?.bookingConfirmed) };
}

export function onboardingStore(db: Database) {
  async function progress(query: Queries, business: Business, capabilities: Capabilities): Promise<OnboardingProgress> {
    const [row, guide, agenda] = await Promise.all([
      query.get<OnboardingRow>('SELECT preview_version, test_code, completed_at FROM @business_onboarding WHERE business_id = ?', business.id),
      readKnowledge(query, business.id, business.name),
      agendaAvailability(query, business.id),
    ]);
    const info = guide.content;
    const knowledge = Boolean(info.businessName.trim() && (info.services.trim() || info.faqs.length));
    const test = row?.test_code ? await readTest(query, business.id, row.test_code, agenda.reservations === true) : null;
    return {
      ...capabilities, knowledge, agenda: agenda.settings.enabled, reservations: agenda.reservations, agendaVisible: agenda.agendaVisible,
      preview: Boolean(knowledge && row?.preview_version === guide.version),
      test, completed: Boolean(row?.completed_at),
    };
  }

  return {
    async opensOnLogin(businessId: string) {
      return Boolean(await db.get('SELECT 1 FROM @business_onboarding WHERE business_id = ? AND open_on_login = 1 AND completed_at IS NULL', businessId));
    },
    recordPreview(businessId: string, version: number) {
      return db.run(`INSERT INTO @business_onboarding AS progress (business_id, preview_version) VALUES (?, ?)
        ON CONFLICT (business_id) DO UPDATE SET preview_version = excluded.preview_version
        WHERE progress.preview_version IS NULL OR progress.preview_version < excluded.preview_version`, businessId, version);
    },
    progress: (business: Business, capabilities: Capabilities) => progress(db, business, capabilities),
    update(business: Business, actor: Owner, capabilities: Capabilities, action: Action) {
      return db.transaction(async tx => {
        await requireOwner(tx, actor);
        if (action === 'later') {
          await tx.run(`INSERT INTO @business_onboarding (business_id) VALUES (?)
            ON CONFLICT (business_id) DO UPDATE SET open_on_login = 0`, business.id);
          return progress(tx, business, capabilities);
        }
        if (action === 'disable-bookings') {
          const settings = await agendaSettings(tx, business.id);
          await saveAgendaSettings(tx, business.id, { ...settings, enabled: false });
          return progress(tx, business, capabilities);
        }

        const current = await progress(tx, business, capabilities);
        if (current.completed) return current;
        const reservations = current.reservations === true;
        if (!current.knowledge || current.reservations === null || ((reservations || current.assistantEnabled) && !current.preview)) {
          throw new AccountError(409, 'Completa la guía, elige si quieres permitir reservas y prueba el asistente si vas a usarlo.');
        }
        if (!current.whatsappConnected) throw new AccountError(409, 'Conecta WhatsApp para hacer la prueba.');
        if (reservations && !current.assistantEnabled) {
          throw new AccountError(409, 'Activa las respuestas automáticas para probar una reserva por WhatsApp.');
        }

        if (action === 'start-test') {
          await tx.run(`INSERT INTO @business_onboarding AS progress (business_id, test_code) VALUES (?, ?)
            ON CONFLICT (business_id) DO UPDATE SET test_code = excluded.test_code WHERE progress.test_code IS NULL`,
          business.id, randomBytes(6).toString('hex').toUpperCase());
        } else {
          if (!current.test?.replyDelivered || (reservations && !current.test.bookingConfirmed)) {
            throw new AccountError(409, reservations ? 'Aún falta confirmar la entrega de la respuesta y de la cita de prueba por WhatsApp.' :
              'Aún falta confirmar que la respuesta al mensaje de prueba llegó por WhatsApp.');
          }
          await tx.run('UPDATE @business_onboarding SET completed_at = ?, open_on_login = 0 WHERE business_id = ?', Date.now(), business.id);
        }
        return progress(tx, business, capabilities);
      });
    },
  };
}
