import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Contact, InboxFilters, InboxPage, Message, ReplyResult, SendStatus, ThreadPage } from '../types.ts';
import { wantsPerson } from '../whatsapp-handoff.ts';
import type { openStore } from './store.ts';
import type { Queries } from './database.ts';
import { objectFields } from './types.ts';
import type { Business, ConversationRow, MessageRow, MetaConfig, PortalConfig } from './types.ts';
import { businessSuspendedMessage, findBusinessSuspension } from './accounts.ts';
import { decryptToken, isMetaId } from './meta.ts';
import type { AssistantJob } from './assistant-jobs.ts';
import { inboxSearch, inboxWorkColumns, inboxWorkJoin, withConversationWork } from './inbox-work.ts';
import type { InboxWorkRow } from './inbox-work.ts';
import { downloadWhatsAppAudio } from './whatsapp-audio.ts';
import { demoClinic } from '../agenda.ts';
import type { DigestAttempt, DigestResult } from './agenda-digest.ts';

const replyWindow = 24 * 60 * 60 * 1000;
const confirmed = ['accepted', 'sent', 'delivered', 'read'];
const statusRank = ['sending', 'unknown', 'accepted', 'sent', 'delivered', 'read'];
const supportedStatuses = ['sent', 'delivered', 'read', 'failed'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const phonePattern = /^[1-9]\d{6,14}$/;
const userPattern = /^[A-Z]{2}\.[0-9A-Za-z]{1,128}$/;
const confirmationTimeout = 60_000;

function visibleStatus(message: Message): Message['status'] {
  return message.status === 'sending' && Date.now() - message.occurred_at > confirmationTimeout ? 'unknown' : message.status;
}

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

export function createWhatsApp(store: Awaited<ReturnType<typeof openStore>>, config: PortalConfig, fetcher: typeof fetch = fetch) {
  const { get, all, transaction } = store;
  const configured = config.businesses.filter(business => business.token);
  const connections = new Map(configured.map(business => [`${business.wabaId}:${business.phoneId}`, business]));
  const configuredByBusiness = new Map(configured.map(business => [business.id, business]));
  async function credentials(query: Queries, business: Pick<Business, 'id' | 'token' | 'phoneId'>) {
    const signup = config.meta?.signup;
    const saved = signup && await store.whatsappConnections.readForSend(query, business.id);
    return signup && saved ? { phoneId: saved.phoneId, token: decryptToken(saved.encryptedToken, signup.tokenKey, saved), displayPhone: saved.displayPhone } :
      { phoneId: business.phoneId, token: business.token, displayPhone: configuredByBusiness.get(business.id)?.displayPhone ?? '' };
  }
  function postMessage(meta: MetaConfig, phoneId: string, token: string, payload: object) {
    const suffix = meta.signup ? `?appsecret_proof=${createHmac('sha256', meta.appSecret).update(token).digest('hex')}` : '';
    return fetcher(`https://graph.facebook.com/${meta.graphVersion}/${phoneId}/messages${suffix}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12_000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
    });
  }

  async function sendAgendaDigest(businessId: string, attempt: DigestAttempt): Promise<DigestResult> {
    if (config.demo || !config.meta) return { status: 'failed', reason: 'WhatsApp no está configurado.' };
    try {
      const { phoneId, token, displayPhone } = await credentials(store, configuredByBusiness.get(businessId) ?? { id: businessId, phoneId: '' });
      if (!token || !phoneId) return { status: 'failed', reason: 'Conecta o vuelve a autorizar el WhatsApp del negocio.' };
      if (attempt.recipient === displayPhone.replace(/\D/g, '')) {
        return { status: 'failed', reason: 'El número de destino coincide con el WhatsApp del negocio.' };
      }
      const response = await postMessage(config.meta, phoneId, token, {
        to: attempt.recipient,
        type: 'template',
        template: { name: attempt.templateName, language: { code: attempt.language }, components: [
          { type: 'body', parameters: attempt.values.map(text => ({ type: 'text', text })) },
        ] },
        biz_opaque_callback_data: attempt.id,
      });
      if (response.status === 429) return { status: 'retry', reason: 'Meta limitó temporalmente el envío.' };
      const body = await response.json().catch(() => null);
      const providerId = shortText(body?.messages?.[0]?.id, 256);
      if (response.ok && providerId) return { status: 'accepted', providerId };
      if (response.status >= 400 && response.status < 500) {
        const code = objectFields(objectFields(body).error).code;
        return { status: 'failed', reason: typeof code === 'number' && Number.isSafeInteger(code)
          ? `Meta rechazó el envío. Código ${code}.` : 'Meta rechazó el envío.' };
      }
    } catch {
      // Meta may have accepted the request before the connection timed out.
    }
    return { status: 'unknown', reason: 'Meta aún no confirmó el envío.' };
  }
  const findConversation = (query: Queries, businessId: string, id: string) =>
    query.get<ConversationRow>('SELECT * FROM @conversations WHERE business_id = ? AND id = ?', businessId, id);
  function findMessage(query: Queries, businessId: string, id: string) {
    return query.get<MessageRow>('SELECT * FROM @messages WHERE business_id = ? AND id = ?', businessId, id);
  }
  async function requireMessage(query: Queries, businessId: string, id: string) {
    const message = await findMessage(query, businessId, id);
    if (!message) throw new Error('Falta el registro del mensaje.');
    return message;
  }

  async function resolveHandoff(query: Queries, message: MessageRow) {
    if (message.author === 'ai' || !confirmed.includes(message.status)) return;
    await query.run('UPDATE @conversations SET human_requested_at = NULL WHERE business_id = ? AND id = ? AND human_requested_at <= ?',
      message.business_id, message.conversation_id, message.occurred_at);
  }

  async function recordStatus(query: Queries, message: MessageRow, status: SendStatus, providerId: string | null) {
    const existing = providerId && await query.get<{ id: string }>('SELECT id FROM @messages WHERE business_id = ? AND provider_id = ?', message.business_id, providerId);
    if ((existing && existing.id !== message.id) || (providerId && message.provider_id && providerId !== message.provider_id)) return message;
    const current = message.status;
    const newer = status === 'failed' ? !['sent', 'delivered', 'read'].includes(current) :
      current === 'failed' ? ['sent', 'delivered', 'read'].includes(status) : statusRank.indexOf(status) > statusRank.indexOf(current);
    await query.run('UPDATE @messages SET provider_id = COALESCE(provider_id, ?), status = ? WHERE business_id = ? AND id = ?',
      providerId ?? null, newer ? status : current, message.business_id, message.id);
    const updated = await requireMessage(query, message.business_id, message.id);
    await resolveHandoff(query, updated);
    return updated;
  }

  async function saveStatus(query: Queries, businessId: string, input: unknown) {
    const event = objectFields(input);
    const providerId = shortText(event.id, 256);
    const status = event.status;
    if (!providerId || typeof status !== 'string' || !supportedStatuses.includes(status)) return;
    const localId = event.biz_opaque_callback_data;
    const message = await query.get<MessageRow>("SELECT * FROM @messages WHERE business_id = ? AND provider_id = ? AND direction = 'out'", businessId, providerId) ??
      (typeof localId === 'string' && uuid.test(localId) ? await query.get<MessageRow>("SELECT * FROM @messages WHERE business_id = ? AND id = ? AND direction = 'out'", businessId, localId) : null);
    if (message) await recordStatus(query, message, status as SendStatus, providerId);
    else {
      const code = objectFields(entries(event.errors)[0]).code;
      let reason: string | null = null;
      if (status === 'failed') reason = typeof code === 'number' && Number.isSafeInteger(code)
        ? `Meta rechazó el envío. Código ${code}.` : 'Meta reportó un fallo de entrega.';
      await store.agendaDigests.recordStatus(query, businessId, providerId, typeof localId === 'string' && uuid.test(localId) ? localId : null, status, reason);
    }
  }

  async function saveProviderMessage(query: Queries, businessId: string, input: unknown, profiles: Map<string, unknown>, direction: 'in' | 'out' = 'in') {
    const event = objectFields(input);
    const inbound = direction === 'in';
    const providerId = shortText(event.id, 256);
    const contactPhone = inbound ? event.from : event.to;
    const contactUser = inbound ? event.from_user_id : event.to_user_id;
    const phone = typeof contactPhone === 'string' && phonePattern.test(contactPhone) ? contactPhone : null;
    const userId = typeof contactUser === 'string' && userPattern.test(contactUser) ? contactUser : null;
    const kind = shortText(event.type, 30);
    const at = Number(event.timestamp) * 1000;
    const now = Date.now();
    if (!providerId || (!phone && !userId) || !kind || ['system', 'reaction'].includes(kind) ||
        !Number.isSafeInteger(at) || at <= 0 || at > now + 5 * 60_000) return;
    if (await query.get('SELECT 1 FROM @messages WHERE business_id = ? AND provider_id = ?', businessId, providerId)) return;
    const body = kind === 'text' ? shortText(objectFields(event.text).body, 4096) : null;
    const audio = inbound && kind === 'audio';
    const mediaId = audio ? objectFields(event.audio).id : null;
    const profile = objectFields((userId ? profiles.get(userId) : undefined) ?? (phone ? profiles.get(phone) : undefined));
    const name = shortText(profile.name, 100);
    const username = shortText(profile.username, 100);
    const byPhone = phone ? await query.get<ConversationRow>('SELECT * FROM @conversations WHERE business_id = ? AND contact_phone = ?', businessId, phone) : undefined;
    const byUser = userId ? await query.get<ConversationRow>('SELECT * FROM @conversations WHERE business_id = ? AND contact_user_id = ?', businessId, userId) : undefined;
    const conflictingUser = byPhone?.contact_user_id && userId && byPhone.contact_user_id !== userId;
    const conversation = byUser ?? (conflictingUser ? undefined : byPhone);
    const confirmedPhone = !byPhone || conversation?.id === byPhone.id ? phone : null;
    const id = conversation?.id ?? randomUUID();
    const reopens = inbound && conversation?.work_status === 'resolved' && at >= conversation.last_inbound_at &&
      at + 999 >= (conversation.work_status_at ?? 0);
    const canActOnInbound = conversation?.work_status !== 'resolved' || reopens;
    const handoff = inbound && canActOnInbound && Boolean(body && wantsPerson(body));
    const answered = handoff ? await query.get(`SELECT 1 FROM @messages WHERE business_id = ? AND conversation_id = ?
      AND direction = 'out' AND occurred_at >= ? AND status IN ('accepted','sent','delivered','read') LIMIT 1`, businessId, id, at + 1000) : null;
    const pendingAt = handoff && !answered ? now : null;
    const inboundAt = inbound ? at : 0;
    if (conversation) {
      await query.run(`UPDATE @conversations SET contact_name = CASE WHEN ? <> '' AND ? >= last_inbound_at THEN ? ELSE contact_name END,
        contact_username=COALESCE(NULLIF(?,''),contact_username),contact_user_id=COALESCE(contact_user_id,?),
        contact_phone=COALESCE(contact_phone,?),
        last_inbound_at = ?, last_message_at = ? WHERE business_id = ? AND id = ?`,
      name, at, name, username, userId, confirmedPhone, Math.max(inboundAt, conversation.last_inbound_at),
      Math.max(at, conversation.last_message_at), businessId, id);
      if (reopens) {
        await query.run(`UPDATE @conversations SET work_status = 'open', work_status_at = ?, work_version = work_version + 1
          WHERE business_id = ? AND id = ?`, now, businessId, id);
      }
    } else {
      await query.run(`INSERT INTO @conversations (business_id,id,contact,contact_name,last_inbound_at,last_message_at,human_requested_at,
        contact_phone,contact_user_id,contact_username) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      businessId, id, userId ?? phone, name, inboundAt, at, null, confirmedPhone, userId, username || null);
    }
    if (pendingAt !== null) await store.attentionPush.raise(query, businessId, id, pendingAt);
    const messageId = randomUUID();
    await query.run(`INSERT INTO @messages (business_id,id,conversation_id,provider_id,direction,kind,body,status,occurred_at,media_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, businessId, messageId, id, providerId, direction, kind, body, inbound ? 'received' : 'sent', at,
    isMetaId(mediaId) ? mediaId : null);
    if ((config.ai || (config.demo && businessId === demoClinic.id)) && inbound && canActOnInbound && !conversation?.manual_control &&
        (body || audio) && !handoff && at >= (conversation?.last_inbound_at ?? 0)) {
      await store.assistantJobs.enqueue(query, businessId, id, messageId, at);
    }
    if (!inbound) await query.run(`UPDATE @conversations SET human_requested_at = NULL
      WHERE business_id = ? AND id = ? AND human_requested_at <= ?`, businessId, id, at + 999);
  }

  async function ingest(input: unknown) {
    const payload = objectFields(input);
    const affected = new Set<string>();
    if (payload.object !== 'whatsapp_business_account') return affected;
    await transaction(async tx => {
      for (const item of entries(payload.entry)) {
        const entry = objectFields(item);
        for (const item of entries(entry.changes)) {
          const change = objectFields(item);
          const value = objectFields(change.value);
          if (change.field === 'account_update' && isMetaId(entry.id) && ['PARTNER_REMOVED', 'ACCOUNT_OFFBOARDED'].includes(String(value.event))) {
            const at = Number(entry.time) * 1000;
            if (Number.isSafeInteger(at) && at > 0) await store.whatsappConnections.offboard(tx, entry.id, at + 999);
            continue;
          }
          if (change.field !== 'messages' && change.field !== 'smb_message_echoes') continue;
          const phoneId = objectFields(value.metadata).phone_number_id;
          if (!isMetaId(entry.id) || !isMetaId(phoneId)) continue;
          const linked = await store.whatsappConnections.findRoute(tx, entry.id, phoneId);
          const configured = linked ? undefined : connections.get(`${entry.id}:${phoneId}`);
          const business = linked ?? (configured && await tx.get<{ id: string }>('SELECT id FROM @businesses WHERE id = ?', configured.id));
          if (!business || await findBusinessSuspension(tx, business.id)) continue;
          const profiles = new Map<string, unknown>();
          for (const contact of entries(value.contacts)) {
            const item = objectFields(contact);
            if (typeof item.wa_id === 'string') profiles.set(item.wa_id, item.profile);
            if (typeof item.user_id === 'string') profiles.set(item.user_id, item.profile);
          }
          if (change.field === 'smb_message_echoes') {
            for (const event of entries(value.message_echoes)) await saveProviderMessage(tx, business.id, event, profiles, 'out');
            continue;
          }
          const messages = entries(value.messages);
          for (const event of messages) await saveProviderMessage(tx, business.id, event, profiles);
          if (messages.length) affected.add(business.id);
          for (const event of entries(value.statuses)) await saveStatus(tx, business.id, event);
        }
      }
    });
    return affected;
  }

  async function thread(businessId: string, id: string, before: string | null): Promise<ThreadPage> {
    const conversation = await get<ConversationRow & InboxWorkRow>(`SELECT c.*, assignee.email AS assigned_email FROM @conversations c
      ${inboxWorkJoin} WHERE c.business_id = ? AND c.id = ?`, businessId, id);
    if (!conversation) throw new HttpError(404, 'Conversación no encontrada.');
    const cursor = before ? await findMessage(store, businessId, before) : undefined;
    if (before && cursor?.conversation_id !== id) throw new HttpError(404, 'Página no encontrada.');
    const messages = await all<Message>(`SELECT id,direction,author,kind,body,status,occurred_at FROM @messages
      WHERE business_id = ? AND conversation_id = ? ${cursor ? 'AND (occurred_at,id) < (?,?)' : ''}
      ORDER BY occurred_at DESC, id DESC LIMIT 51`, businessId, id, ...(cursor ? [cursor.occurred_at, cursor.id] : []));
    const { assistant_resumed_at: _resumedAt, ...threadContact } = conversation;
    return { conversation: withConversationWork(threadContact), canReply: Date.now() - conversation.last_inbound_at < replyWindow,
      messages: messages.slice(0, 50).reverse().map(message => ({ ...message, status: visibleStatus(message) })), next: messages.length > 50 ? messages[49].id : null };
  }

  async function inbox(businessId: string, before: string | null, pending: boolean,
    filters?: Omit<InboxFilters, 'pending'> & { viewerId: string | null }): Promise<InboxPage> {
    const cursor = before ? await findConversation(store, businessId, before) : undefined;
    if (before && !cursor) throw new HttpError(404, 'Página no encontrada.');
    const search = filters?.search ? inboxSearch(filters.search) : null;
    const status = filters?.status;
    const assignment = filters?.assignment;
    const conversations = await all<Contact & InboxWorkRow & { preview: string | null }>(`SELECT
      c.id,c.contact,c.contact_name,c.contact_phone,c.contact_username,c.last_message_at,c.human_requested_at,${inboxWorkColumns},
      (SELECT COALESCE(m.body, m.kind) FROM @messages m WHERE m.business_id=c.business_id AND m.conversation_id=c.id
        ORDER BY m.occurred_at DESC,m.id DESC LIMIT 1) AS preview
      FROM @conversations c ${inboxWorkJoin} WHERE c.business_id=? ${pending ? 'AND c.human_requested_at IS NOT NULL' : ''}
      ${status ? 'AND c.work_status = ?' : ''}
      ${assignment === 'mine' ? 'AND c.assigned_account_id = ?' : ''}
      ${assignment === 'unassigned' ? 'AND c.assigned_account_id IS NULL' : ''}
      ${search ? `AND ${search.sql}` : ''}
      ${cursor ? 'AND (c.last_message_at,c.id) < (?,?)' : ''} ORDER BY c.last_message_at DESC,c.id DESC LIMIT 31`,
    businessId, ...(status ? [status] : []), ...(assignment === 'mine' ? [filters?.viewerId ?? null] : []),
    ...(search?.args ?? []), ...(cursor ? [cursor.last_message_at, cursor.id] : []));
    const humanPending = (await get<{ total: number }>('SELECT count(*) AS total FROM @conversations WHERE business_id = ? AND human_requested_at IS NOT NULL', businessId))?.total ?? 0;
    return { conversations: conversations.slice(0, 30).map(withConversationWork), humanPending, next: conversations.length > 30 ? conversations[29].id : null };
  }

  async function send(business: Pick<Business, 'id' | 'token' | 'phoneId'>, id: string, input: unknown,
    automatic?: { job: AssistantJob; handoff: boolean; prepare?: (tx: Queries) => Promise<{ body: string; handoff: boolean }> }): Promise<ReplyResult | null> {
    const payload = objectFields(input);
    const { requestId } = payload;
    const body = typeof payload.body === 'string' ? payload.body.trim() : '';
    if ((!automatic?.prepare && !body) || body.length > 4096 || body.includes('\0') || typeof requestId !== 'string' || !uuid.test(requestId)) {
      throw new HttpError(400, 'Escribe un mensaje de hasta 4,096 caracteres.');
    }
    const outgoing = await transaction(async tx => {
      if (automatic && (automatic.job.businessId !== business.id || automatic.job.conversationId !== id ||
          !await store.assistantJobs.current(tx, automatic.job))) return null;
      if (await findBusinessSuspension(tx, business.id)) throw new HttpError(403, businessSuspendedMessage);
      const conversation = await findConversation(tx, business.id, id);
      if (!conversation) throw new HttpError(404, 'Conversación no encontrada.');
      const existing = await tx.get<MessageRow>('SELECT * FROM @messages WHERE business_id=? AND conversation_id=? AND request_id=?', business.id, id, requestId);
      if (existing) {
        if (!automatic && existing.body !== body) throw new HttpError(409, 'Ese envío ya pertenece a otro texto.');
        return { message: existing };
      }
      const { token, phoneId } = await credentials(tx, business);
      if (!config.demo && (!config.meta || !token || !phoneId)) throw new HttpError(409, 'Conecta el número de WhatsApp de este negocio para enviar mensajes.');
      const now = Date.now();
      if (now - conversation.last_inbound_at >= replyWindow) throw new HttpError(409, 'La ventana de 24 horas cerró. Espera otro mensaje del contacto.');
      const target = conversation.contact_user_id ? { recipient: conversation.contact_user_id } : { to: conversation.contact_phone };
      if (!conversation.contact_user_id && !conversation.contact_phone) throw new HttpError(409, 'El contacto no tiene un destino de WhatsApp.');
      const outgoing = automatic?.prepare ? await automatic.prepare(tx) : { body, handoff: automatic?.handoff };
      const messageId = randomUUID();
      await tx.run(`INSERT INTO @messages (business_id,id,conversation_id,request_id,direction,kind,body,status,occurred_at,author)
        VALUES (?,?,?,?,'out','text',?,'sending',?,?)`, business.id, messageId, id, requestId, outgoing.body, now, automatic ? 'ai' : 'human');
      await tx.run('UPDATE @conversations SET last_message_at = ? WHERE business_id = ? AND id = ?',
        Math.max(now, conversation.last_message_at), business.id, id);
      if (outgoing.handoff) await store.attentionPush.raise(tx, business.id, id, now);
      return { message: await requireMessage(tx, business.id, messageId), target, phoneId, token };
    });
    if (!outgoing) return null;
    const { message, target, phoneId, token } = outgoing;
    if (!target) return { id: message.id, status: visibleStatus(message) as SendStatus };

    let status: SendStatus = 'unknown';
    let providerId: string | null = null;
    if (config.demo) {
      status = 'accepted';
    } else if (config.meta && token) {
      try {
        const response = await postMessage(config.meta, phoneId, token, {
          ...target, type: 'text', text: { preview_url: false, body: message.body }, biz_opaque_callback_data: message.id,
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
    const saved = await transaction(async tx => recordStatus(tx, await requireMessage(tx, business.id, message.id), status, providerId));
    return { id: saved.id, status: saved.status as SendStatus };
  }

  async function simulate(businessId: string, id: string, body: unknown) {
    const text = shortText(body, 4096);
    if (!text) throw new HttpError(400, 'Escribe un mensaje para la simulación.');
    await transaction(async tx => {
      if (await findBusinessSuspension(tx, businessId)) throw new HttpError(403, businessSuspendedMessage);
      const conversation = await findConversation(tx, businessId, id);
      if (!conversation) throw new HttpError(404, 'Conversación no encontrada.');
      await saveProviderMessage(tx, businessId, {
        id: `demo.${randomUUID()}`, from: conversation.contact_phone, from_user_id: conversation.contact_user_id,
        type: 'text', text: { body: text }, timestamp: Math.floor(Date.now() / 1000),
      }, new Map());
    });
  }

  return {
    ingest, inbox, thread, send, simulate, sendAgendaDigest,
    async downloadAudio(businessId: string, mediaId: string, signal: AbortSignal) {
      const { token, phoneId } = await credentials(store, configuredByBusiness.get(businessId) ?? { id: businessId, phoneId: '' });
      if (!config.meta || !token) throw new Error('El negocio no tiene una conexión activa con WhatsApp.');
      return downloadWhatsAppAudio(config.meta, { token, phoneId }, mediaId, signal, fetcher);
    },
  };
}
