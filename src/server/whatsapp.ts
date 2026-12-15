import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { ConversationSummary, InboxPage, Message, ReplyResult, SendStatus, ThreadPage } from '../types.ts';
import type { openStore } from './store.ts';
import { objectFields } from './types.ts';
import type { Business, ConversationRow, MessageRow, PortalConfig } from './types.ts';

const replyWindow = 24 * 60 * 60 * 1000;
const confirmed = ['accepted', 'sent', 'delivered', 'read'];
const statusRank = ['sending', 'unknown', 'accepted', 'sent', 'delivered', 'read'];
const supportedStatuses = ['sent', 'delivered', 'read', 'failed'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phonePattern = /^[1-9]\d{6,14}$/;
const userPattern = /^[A-Z]{2}\.[0-9A-Za-z]{1,128}$/;

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function matchesSecret(received: unknown, expected: string) {
  if (typeof received !== 'string' || !expected) return false;
  const left = Buffer.from(received);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function validSignature(body: Buffer, signature: unknown, secret: string) {
  return matchesSecret(signature, `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`);
}

const entries = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const shortText = (value: unknown, limit: number) => typeof value === 'string' ? value.replaceAll('\0', '').trim().slice(0, limit) : '';

// Preserve the panel's text-reply window and explicit handoff behavior in manual mode.
function wantsPerson(body: string) {
  const text = body.normalize('NFD').replace(/\p{Diacritic}/gu, '').trim();
  return /^(?:humano|asesor|atencion humana|persona)[.!?\s]*$/i.test(text) ||
    /\b(?:hablar|contactar|comunicarme)\s+con\s+(?:una persona|alguien del equipo|(?:un |una )?(?:asesor(?:a)?|agente humano|humano))\b/i.test(text);
}

export function createWhatsApp(store: ReturnType<typeof openStore>, config: PortalConfig, fetcher: typeof fetch = fetch) {
  const { get, all, run, transaction } = store;
  const connections = new Map(config.businesses.map(business => [`${business.wabaId}:${business.phoneId}`, business]));
  const findConversation = (businessId: string, id: string) => get<ConversationRow>('SELECT * FROM conversations WHERE business_id = ? AND id = ?', businessId, id);
  function findMessage(businessId: string, id: string) {
    return get<MessageRow>('SELECT * FROM messages WHERE business_id = ? AND id = ?', businessId, id);
  }
  function requireMessage(businessId: string, id: string) {
    const message = findMessage(businessId, id);
    if (!message) throw new Error('Falta el registro del mensaje.');
    return message;
  }

  function resolveHandoff(message: MessageRow) {
    if (!confirmed.includes(message.status)) return;
    run('UPDATE conversations SET human_requested_at = NULL WHERE business_id = ? AND id = ? AND human_requested_at <= ?',
      message.business_id, message.conversation_id, message.occurred_at);
  }

  function recordStatus(message: MessageRow, status: SendStatus, providerId: string | null) {
    const existing = providerId && get<{ id: string }>('SELECT id FROM messages WHERE business_id = ? AND provider_id = ?', message.business_id, providerId);
    if ((existing && existing.id !== message.id) || (providerId && message.provider_id && providerId !== message.provider_id)) return message;
    const current = message.status;
    const newer = status === 'failed' ? !['sent', 'delivered', 'read'].includes(current) :
      current === 'failed' ? ['sent', 'delivered', 'read'].includes(status) : statusRank.indexOf(status) > statusRank.indexOf(current);
    run('UPDATE messages SET provider_id = COALESCE(provider_id, ?), status = ? WHERE business_id = ? AND id = ?',
      providerId ?? null, newer ? status : current, message.business_id, message.id);
    const updated = requireMessage(message.business_id, message.id);
    resolveHandoff(updated);
    return updated;
  }

  function saveStatus(businessId: string, input: unknown) {
    const event = objectFields(input);
    const providerId = shortText(event.id, 256);
    const status = event.status;
    if (!providerId || typeof status !== 'string' || !supportedStatuses.includes(status)) return;
    const localId = event.biz_opaque_callback_data;
    const message = get<MessageRow>("SELECT * FROM messages WHERE business_id = ? AND provider_id = ? AND direction = 'out'", businessId, providerId) ??
      (typeof localId === 'string' && uuid.test(localId) ? get<MessageRow>("SELECT * FROM messages WHERE business_id = ? AND id = ? AND direction = 'out'", businessId, localId) : null);
    if (message) recordStatus(message, status as SendStatus, providerId);
  }

  function saveInbound(businessId: string, input: unknown, profiles: Map<string, unknown>) {
    const event = objectFields(input);
    const providerId = shortText(event.id, 256);
    const phone = typeof event.from === 'string' && phonePattern.test(event.from) ? event.from : null;
    const userId = typeof event.from_user_id === 'string' && userPattern.test(event.from_user_id) ? event.from_user_id : null;
    const kind = shortText(event.type, 30);
    const at = Number(event.timestamp) * 1000;
    const now = Date.now();
    if (!providerId || (!phone && !userId) || !kind || ['system', 'reaction'].includes(kind) ||
        !Number.isSafeInteger(at) || at <= 0 || at > now + 5 * 60_000) return;
    if (get('SELECT 1 FROM messages WHERE business_id = ? AND provider_id = ?', businessId, providerId)) return;
    const body = kind === 'text' ? shortText(objectFields(event.text).body, 4096) : null;
    const profile = objectFields((userId ? profiles.get(userId) : undefined) ?? (phone ? profiles.get(phone) : undefined));
    const name = shortText(profile.name, 100);
    const username = shortText(profile.username, 100);
    const byPhone = phone ? get<ConversationRow>('SELECT * FROM conversations WHERE business_id = ? AND contact_phone = ?', businessId, phone) : undefined;
    const byUser = userId ? get<ConversationRow>('SELECT * FROM conversations WHERE business_id = ? AND contact_user_id = ?', businessId, userId) : undefined;
    const conflictingUser = byPhone?.contact_user_id && userId && byPhone.contact_user_id !== userId;
    const conversation = byUser ?? (conflictingUser ? undefined : byPhone);
    const confirmedPhone = !byPhone || conversation?.id === byPhone.id ? phone : null;
    const id = conversation?.id ?? randomUUID();
    const handoff = Boolean(body && wantsPerson(body));
    const answered = handoff ? get(`SELECT 1 FROM messages WHERE business_id = ? AND conversation_id = ?
      AND direction = 'out' AND occurred_at >= ? AND status IN ('accepted','sent','delivered','read') LIMIT 1`, businessId, id, at + 1000) : null;
    const pendingAt = handoff && !answered ? now : null;
    if (conversation) {
      run(`UPDATE conversations SET contact_name = CASE WHEN ? <> '' AND ? >= last_inbound_at THEN ? ELSE contact_name END,
        contact_username=COALESCE(NULLIF(?,''),contact_username),contact_user_id=COALESCE(contact_user_id,?),
        contact_phone=COALESCE(contact_phone,?),
        last_inbound_at = MAX(last_inbound_at, ?), last_message_at = MAX(last_message_at, ?),
        human_requested_at = COALESCE(?, human_requested_at) WHERE business_id = ? AND id = ?`,
      name, at, name, username, userId, confirmedPhone, at, at, pendingAt, businessId, id);
    } else {
      run(`INSERT INTO conversations (business_id,id,contact,contact_name,last_inbound_at,last_message_at,human_requested_at,
        contact_phone,contact_user_id,contact_username) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      businessId, id, userId ?? phone, name, at, at, pendingAt, confirmedPhone, userId, username || null);
    }
    run(`INSERT INTO messages (business_id,id,conversation_id,provider_id,direction,kind,body,status,occurred_at)
      VALUES (?,?,?,?,'in',?,?,'received',?)`, businessId, randomUUID(), id, providerId, kind, body, at);
  }

  function ingest(input: unknown) {
    const payload = objectFields(input);
    if (payload.object !== 'whatsapp_business_account') return;
    transaction(() => {
      for (const item of entries(payload.entry)) {
        const entry = objectFields(item);
        for (const item of entries(entry.changes)) {
          const change = objectFields(item);
          if (change.field !== 'messages') continue;
          const value = objectFields(change.value);
          const phoneId = objectFields(value.metadata).phone_number_id;
          if (typeof entry.id !== 'string' || typeof phoneId !== 'string') continue;
          const business = connections.get(`${entry.id}:${phoneId}`);
          if (!business) continue;
          const profiles = new Map<string, unknown>();
          for (const contact of entries(value.contacts)) {
            const item = objectFields(contact);
            if (typeof item.wa_id === 'string') profiles.set(item.wa_id, item.profile);
            if (typeof item.user_id === 'string') profiles.set(item.user_id, item.profile);
          }
          for (const event of entries(value.messages)) saveInbound(business.id, event, profiles);
          for (const event of entries(value.statuses)) saveStatus(business.id, event);
        }
      }
    });
  }

  function thread(businessId: string, id: string, before: string | null): ThreadPage {
    const conversation = findConversation(businessId, id);
    if (!conversation) throw new HttpError(404, 'Conversación no encontrada.');
    const cursor = before ? findMessage(businessId, before) : undefined;
    if (before && cursor?.conversation_id !== id) throw new HttpError(404, 'Página no encontrada.');
    const messages = all<Message>(`SELECT id,direction,kind,body,status,occurred_at FROM messages
      WHERE business_id = ? AND conversation_id = ? ${cursor ? 'AND (occurred_at,id) < (?,?)' : ''}
      ORDER BY occurred_at DESC, id DESC LIMIT 51`, businessId, id, ...(cursor ? [cursor.occurred_at, cursor.id] : []));
    return { conversation, canReply: Date.now() - conversation.last_inbound_at < replyWindow,
      messages: messages.slice(0, 50).reverse(), next: messages.length > 50 ? messages[49].id : null };
  }

  function inbox(businessId: string, before: string | null, pending: boolean): InboxPage {
    const cursor = before ? findConversation(businessId, before) : undefined;
    if (before && !cursor) throw new HttpError(404, 'Página no encontrada.');
    const conversations = all<ConversationSummary>(`SELECT c.id,c.contact,c.contact_name,c.contact_phone,c.contact_username,c.last_message_at,c.human_requested_at,
      (SELECT COALESCE(m.body, m.kind) FROM messages m WHERE m.business_id=c.business_id AND m.conversation_id=c.id
        ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1) AS preview
      FROM conversations c WHERE c.business_id=? ${pending ? 'AND c.human_requested_at IS NOT NULL' : ''}
      ${cursor ? 'AND (c.last_message_at,c.id) < (?,?)' : ''} ORDER BY c.last_message_at DESC,c.id DESC LIMIT 31`,
    businessId, ...(cursor ? [cursor.last_message_at, cursor.id] : []));
    const humanPending = get<{ total: number }>('SELECT count(*) AS total FROM conversations WHERE business_id = ? AND human_requested_at IS NOT NULL', businessId)?.total ?? 0;
    return { conversations: conversations.slice(0, 30), humanPending, next: conversations.length > 30 ? conversations[29].id : null };
  }

  async function send(business: Business, id: string, input: unknown): Promise<ReplyResult> {
    const payload = objectFields(input);
    const { requestId } = payload;
    const body = typeof payload.body === 'string' ? payload.body.trim() : '';
    if (!body || body.length > 4096 || body.includes('\0') || typeof requestId !== 'string' || !uuid.test(requestId)) {
      throw new HttpError(400, 'Escribe un mensaje de hasta 4,096 caracteres.');
    }
    const { message, target } = transaction(() => {
      const conversation = findConversation(business.id, id);
      if (!conversation) throw new HttpError(404, 'Conversación no encontrada.');
      const existing = get<MessageRow>('SELECT * FROM messages WHERE business_id=? AND conversation_id=? AND request_id=?', business.id, id, requestId);
      if (existing) {
        if (existing.body !== body) throw new HttpError(409, 'Ese envío ya pertenece a otro texto.');
        return { message: existing };
      }
      const now = Date.now();
      if (now - conversation.last_inbound_at >= replyWindow) throw new HttpError(409, 'La ventana de 24 horas cerró. Espera otro mensaje del contacto.');
      const messageId = randomUUID();
      run(`INSERT INTO messages (business_id,id,conversation_id,request_id,direction,kind,body,status,occurred_at)
        VALUES (?,?,?,?,'out','text',?,'sending',?)`, business.id, messageId, id, requestId, body, now);
      run('UPDATE conversations SET last_message_at=MAX(last_message_at,?) WHERE business_id=? AND id=?', now, business.id, id);
      const target = conversation.contact_user_id ? { recipient: conversation.contact_user_id } : { to: conversation.contact_phone };
      return { message: requireMessage(business.id, messageId), target };
    });
    if (!target) return { id: message.id, status: message.status as SendStatus };

    let status: SendStatus = 'unknown';
    let providerId: string | null = null;
    if (config.demo) {
      status = 'accepted';
    } else {
      try {
        const response = await fetcher(`https://graph.facebook.com/${config.graphVersion}/${business.phoneId}/messages`, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
          headers: { authorization: `Bearer ${business.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...target, type: 'text',
            text: { preview_url: false, body }, biz_opaque_callback_data: message.id }),
        });
        if (response.ok) {
          providerId = shortText((await response.json()).messages?.[0]?.id, 256) || null;
          if (providerId) status = 'accepted';
        } else if (response.status >= 400 && response.status < 500) {
          status = 'failed';
        }
      } catch {
        // The provider may have received a request that timed out. Await a status callback.
      }
    }
    const saved = transaction(() => recordStatus(requireMessage(business.id, message.id), status, providerId));
    return { id: saved.id, status: saved.status as SendStatus };
  }

  function simulate(businessId: string, id: string, body: unknown) {
    const conversation = findConversation(businessId, id);
    if (!conversation) throw new HttpError(404, 'Conversación no encontrada.');
    const text = shortText(body, 4096);
    if (!text) throw new HttpError(400, 'Escribe un mensaje para la simulación.');
    transaction(() => saveInbound(businessId, {
      id: `demo.${randomUUID()}`, from: conversation.contact_phone, from_user_id: conversation.contact_user_id,
      type: 'text', text: { body: text }, timestamp: Math.floor(Date.now() / 1000),
    }, new Map()));
  }

  return { ingest, inbox, thread, send, simulate };
}
