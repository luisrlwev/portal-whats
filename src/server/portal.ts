import type { IncomingMessage, ServerResponse } from 'node:http';
import { mkdirSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname } from 'node:path';
import { accountNameLimit, assistantContextLimit, assistantContextMessageLimit, assistantQuestionLimit, knowledgeAddressLimit, knowledgeBusinessNameLimit, knowledgeFields, knowledgeMapsUrlLimit, passwordMaxLength, passwordMinLength } from '../types.ts';
import type { AssistantMessage } from '../types.ts';
import { brandingLogoDimensions, brandingLogoUploadMaxBytes, hasLogoImageHeader } from '../branding-logo.ts';
import { objectFields } from './types.ts';
import type { PortalConfig } from './types.ts';
import { AccountError, businessSuspendedMessage, loginAccountAttemptKey, loginAttemptWindow, normalizeEmail, sessionLength } from './accounts.ts';
import { openStore } from './store.ts';
import { blankKnowledge, isGoogleMapsUrl } from './knowledge.ts';
import { createWhatsApp, HttpError, matchesSecret, validSignature } from './whatsapp.ts';
import { wantsPerson } from '../whatsapp-handoff.ts';
import { demoScenarios } from '../demo-scenarios.ts';
import { conversationWorkInput, inboxOptions, inboxTeam, updateConversationWork } from './inbox-work.ts';
import { createMetaClient, decryptToken, encryptToken, isMetaId } from './meta.ts';
import { whatsappStatus } from './whatsapp-connections.ts';
import { assistantHandoff, createAssistant } from './assistant.ts';
import { createTranscriber } from './assistant-transcription.ts';
import type { AssistantJob } from './assistant-jobs.ts';
import { faqAttachmentId, faqAttachmentMaxBytes, faqAttachmentPath } from '../faq-attachment.ts';
import { faqFileType } from './faq-files.ts';
import { defaultAgenda, demoClinic } from '../agenda.ts';
import { agendaDate, agendaSettingsInput, agendaToday } from './agenda.ts';
import type { AgendaAction } from './agenda.ts';
import { agendaDigestInput } from './agenda-digest.ts';
import { originalPortalOrigin, siteOrigin } from '../site.ts';
import { pushEndpoint, sendAttentionPush } from './attention-push.ts';

const cookieName = 'portal_whats_session';
const loginAccountAttemptLimit = 10;
const maxWebhookBytes = 2 * 1024 * 1024;
const maxLogoEncodedLength = Math.ceil(brandingLogoUploadMaxBytes / 3) * 4;
const supportRoute = /^\/api\/admin\/support\/([a-f0-9-]{36})(\/close|\/knowledge|\/branding(?:\/logo)?|\/conversations(?:\/[a-f0-9-]{36}(?:\/work)?)?)$/;

function json(res: ServerResponse, value: unknown, status = 200) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

async function rawBody(req: IncomingMessage, limit = 64_000) {
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new HttpError(413, 'La solicitud es demasiado grande.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function parseJson(body: Buffer): unknown {
  try { return JSON.parse(body.toString('utf8')); }
  catch { throw new HttpError(400, 'Contenido JSON inválido.'); }
}

async function brandingInput(value: unknown) {
  const input = objectFields(value);
  const { color, logo, version } = input;
  if (color !== null && (typeof color !== 'string' || color.length !== 7 || !/^#[a-f\d]{6}$/i.test(color))) {
    throw new HttpError(400, 'Elige un color válido.');
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) throw new HttpError(400, 'Recarga la personalización.');
  return { color: color?.toLowerCase() ?? null, logo: await normalizeLogo(logo), version };
}

async function normalizeLogo(logo: unknown) {
  if (logo === null || logo === undefined) return logo;
  const invalidLogo = 'No se pudo procesar el logotipo. Elige una imagen PNG, JPG o WebP válida.';
  if (typeof logo !== 'string' || logo.length > maxLogoEncodedLength) throw new HttpError(400, invalidLogo);
  const image = Buffer.from(logo, 'base64');
  if (image.length > brandingLogoUploadMaxBytes || image.toString('base64') !== logo || !hasLogoImageHeader(image)) throw new HttpError(400, invalidLogo);
  const { default: sharp } = await import('sharp');
  try {
    const resized = await sharp(image, { limitInputPixels: 16_777_216 }).rotate().resize({
      ...brandingLogoDimensions, fit: 'inside', withoutEnlargement: true,
    }).png().toBuffer();
    return resized.toString('base64');
  } catch { throw new HttpError(400, invalidLogo); }
}

function field(value: unknown, limit: number, required = false) {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0') || (required && !value.trim())) {
    throw new HttpError(400, 'Revisa los campos y sus límites de longitud.');
  }
  return value.trim();
}

function faqInput(value: unknown) {
  const faq = objectFields(value);
  const input = { question: field(faq.question, 180, true), answer: field(faq.answer, 500, faq.attachment === undefined) };
  if (faq.attachment === undefined) return input;
  const { id } = objectFields(faq.attachment);
  if (typeof id !== 'string' || !faqAttachmentId.test(id)) throw new HttpError(400, 'Selecciona un archivo válido para la pregunta.');
  return { ...input, attachment: { id, name: '' } };
}

function previewContext(value: unknown): AssistantMessage[] {
  if (value === undefined) return [];
  const message = 'El historial del chat de prueba no es válido.';
  if (!Array.isArray(value) || value.length > assistantContextLimit || value.length % 2 !== 0) throw new HttpError(400, message);
  return value.map((item, index) => {
    const input = objectFields(item);
    const direction = index % 2 === 0 ? 'in' : 'out';
    if (input.direction !== direction) throw new HttpError(400, message);
    return { direction, body: field(input.body, assistantContextMessageLimit, true) };
  });
}

function knowledgeVersion(version: unknown) {
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) throw new HttpError(400, 'Revisa la versión de la guía.');
  return version;
}

function usageMonth(value: string | null) {
  if (value === null) return new Date().toISOString().slice(0, 7);
  if (value.length !== 7 || !/^[2-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(value)) throw new HttpError(400, 'Selecciona un mes válido.');
  return value;
}

function knowledgeInput(value: unknown) {
  const input = objectFields(value);
  const version = knowledgeVersion(input.version);
  const guide = objectFields(input.content);
  if (!Array.isArray(guide.faqs) || guide.faqs.length > 20) throw new HttpError(400, 'Revisa el límite de 20 preguntas.');
  const googleMapsUrl = guide.googleMapsUrl === undefined ? undefined : field(guide.googleMapsUrl, knowledgeMapsUrlLimit);
  if (googleMapsUrl && !isGoogleMapsUrl(googleMapsUrl)) throw new HttpError(400, 'Pega un enlace válido de Google Maps que empiece con https://.');
  const content = {
    ...blankKnowledge(),
    businessName: guide.businessName === undefined ? undefined : field(guide.businessName, knowledgeBusinessNameLimit, true),
    address: guide.address === undefined ? undefined : field(guide.address, knowledgeAddressLimit),
    googleMapsUrl,
  };
  for (const key of knowledgeFields) content[key] = field(guide[key], 3000);
  content.faqs = guide.faqs.map(faqInput);
  return { version, content };
}

async function seedDemo(store: Awaited<ReturnType<typeof openStore>>, config: PortalConfig) {
  for (const { id, knowledge, conversations } of demoScenarios) {
    await store.seedDemo(id, { ...blankKnowledge(), ...knowledge }, conversations);
  }
  if (!config.businesses.some(business => business.id === demoClinic.id)) return;
  await store.seedDemo(demoClinic.id, { ...blankKnowledge(), businessName: demoClinic.name, services: 'Consultas de valoración con cita.' }, [
    { contact: '12025550175', name: 'Lucía Demo', texts: ['Hola, me interesa una consulta de valoración.'] },
  ]);
  await store.run(`INSERT INTO @agenda_settings (business_id, settings)
    SELECT id, ? FROM @businesses WHERE id = ? ON CONFLICT (business_id) DO NOTHING`,
    JSON.stringify({ ...defaultAgenda, enabled: true }), demoClinic.id);
}

export async function createPortal(config: PortalConfig, { fetcher, defer, sendPush = sendAttentionPush }: {
  fetcher?: typeof fetch; defer?: (work: Promise<void>) => void; sendPush?: typeof sendAttentionPush;
} = {}) {
  if (config.database.kind === 'sqlite' && config.database.path !== ':memory:') mkdirSync(dirname(config.database.path), { recursive: true });
  const store = await openStore(config);
  const push = config.demo ? undefined : config.attentionPush;
  const flushPush = (businessId?: string) => push && store.attentionPush.flush(subscription => sendPush(push, subscription), businessId);
  if (config.demo) await seedDemo(store, config);
  const alternateOrigin = config.origin === originalPortalOrigin ? siteOrigin : config.origin === siteOrigin ? originalPortalOrigin : null;
  const alternateHost = alternateOrigin && new URL(alternateOrigin).host;
  const whatsapp = createWhatsApp(store, config, fetcher);
  const connections = new Map(config.businesses.map(business => [business.id, business]));
  const assistant = config.ai ? createAssistant(config.ai, config.origin, store.assistantUsage, fetcher) : undefined;
  const transcribe = config.ai ? createTranscriber(config.ai.apiKey, store.assistantUsage, fetcher) : undefined;
  const signup = config.meta?.signup;
  const meta = config.meta && signup ? createMetaClient({ ...config.meta, signup }, fetcher) : undefined;
  async function refreshWhatsAppHealth(businessId?: string) {
    if (!signup || !meta) return;
    const due = await store.whatsappConnections.due(businessId);
    await Promise.all(due.map(async connection => {
      if (!await store.whatsappConnections.claimHealthCheck(connection)) return;
      let health;
      try {
        health = await meta.tokenHealth(decryptToken(connection.encryptedToken, signup.tokenKey, connection));
      } catch { return; }
      await store.whatsappConnections.recordHealth(connection, health);
    }));
  }
  function clientAddress(req: IncomingMessage) {
    const forwarded = process.env.VERCEL === '1' ? req.headers['x-vercel-forwarded-for'] : undefined;
    const candidate = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '';
    return isIP(candidate) ? candidate : req.socket.remoteAddress ?? '';
  }

  async function rateLimit(res: ServerResponse, key: string, maxAttempts?: number) {
    if (!await store.recordLoginAttempt(key, maxAttempts)) {
      res.setHeader('retry-after', loginAttemptWindow / 1000);
      throw new HttpError(429, 'Demasiados intentos. Vuelve a intentarlo en unos minutos.');
    }
  }

  function setCookie(res: ServerResponse, token: string, maxAge: number) {
    res.setHeader('set-cookie', `${cookieName}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict${config.demo ? '' : '; Secure'}`);
  }

  async function runAssistant(businessId: string) {
    const demoBooking = config.demo && businessId === demoClinic.id;
    if (!assistant && !demoBooking) return;
    const business = await store.business(businessId);
    if (!business || business.suspended || !await store.assistantJobs.enabled(businessId)) return;
    const pending = await store.assistantJobs.pending(businessId);
    if (!pending.length) return;
    const guide = await store.readKnowledge(businessId, business.name);
    async function answer(job: AssistantJob) {
      const input = await store.assistantJobs.input(job);
      if (!input) return;
      const { message, context } = input;
      const audioNotes = [...context, message].filter(item => item.kind === 'audio' && !item.body);
      const audioDeadline = AbortSignal.timeout(25_000);
      for (const note of audioNotes) {
        if (!note.mediaId || !transcribe) throw new Error('La nota de voz no se puede transcribir.');
        if (!await store.assistantJobs.current(store, job)) return;
        const audio = await whatsapp.downloadAudio(businessId, note.mediaId, audioDeadline);
        note.body = await transcribe(job, audio, audioDeadline);
        await store.assistantJobs.saveTranscript(job, note.id, note.body);
      }
      const question = message.body?.trim();
      if (!question) return;
      const history = context.flatMap<AssistantMessage>(item => item.body ? [{ direction: item.direction, body: item.body.slice(0, assistantContextMessageLimit) }] : []);
      const handoff = audioNotes.some(note => note.body && wantsPerson(note.body)) ||
        (message.kind === 'audio' && wantsPerson(question));
      const settings = await store.agenda.settings(businessId);
      let action: AgendaAction | null = settings.enabled && !handoff ? await store.agenda.choice(job, question) : null;
      if (demoBooking && settings.enabled && !handoff && /\b(?:agendar|reservar|programar)\s+(?:una?\s+)?cita\b/i.test(question)) {
        action = { type: 'offer' };
      }
      const result = action ? null : handoff ? assistantHandoff : assistant && !demoBooking ?
        await assistant({ job, source: 'automatic' }, guide.content, question, history,
          settings.enabled ? { today: agendaToday(settings.timeZone), timeZone: settings.timeZone } : undefined) :
        { reply: 'Para practicar con la agenda, escribe «Quiero agendar una cita».', handoff: false };
      if (result?.booking?.action === 'offer') action = { type: 'offer', date: result.booking.date };
      const bookingAction = action;
      const sent = await whatsapp.send(connections.get(businessId) ?? { id: businessId, phoneId: '' }, job.conversationId,
        { requestId: job.messageId, body: result?.reply ?? '' }, {
          job, handoff: result?.handoff ?? false,
          ...(bookingAction && { prepare: tx => store.agenda.prepareReply(tx, job, bookingAction) }),
        });
      if (sent?.status === 'failed') await store.assistantJobs.handoff(job);
    }
    async function respond(conversationId: string) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const job = await store.assistantJobs.claim(businessId, conversationId);
        if (!job) return;
        let replaced = false;
        try { await answer(job); }
        catch { await store.assistantJobs.handoff(job); }
        finally { replaced = await store.assistantJobs.finish(job); }
        if (!replaced) return;
      }
    }
    for (let index = 0; index < pending.length; index += 3) {
      await Promise.allSettled(pending.slice(index, index + 3).map(item => respond(item.conversationId)));
    }
  }

  async function scheduleAssistant(businesses: Iterable<string>) {
    if (!assistant && !config.demo && !push) return;
    const work = Promise.allSettled(Array.from(businesses, id => runAssistant(id).finally(() => flushPush(id)))).then(results => {
      if (results.some(result => result.status === 'rejected')) console.error('No se pudo procesar la atención de una conversación.');
    });
    if (defer) defer(work);
    else await work;
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('cache-control', 'no-store');
    try {
      const url = new URL(req.url ?? '/', config.origin);
      let { pathname } = url;
      const method = req.method;
      if (method === 'GET' && pathname === '/api/jobs/agenda-digest') {
        if (config.demo || !config.cronSecret || !matchesSecret(req.headers.authorization, `Bearer ${config.cronSecret}`)) {
          throw new HttpError(401, 'Solicitud no autorizada.');
        }
        await flushPush()?.catch(() => console.error('No se pudo reintentar el envío de avisos push.'));
        if (!config.meta) return json(res, { ok: true });
        const { failures } = await store.agendaDigests.run(Date.now(), whatsapp.sendAgendaDigest);
        if (failures) throw new HttpError(503, 'Algunos resúmenes quedaron pendientes.');
        return json(res, { ok: true });
      }
      if (!config.demo && pathname === '/api/whatsapp/webhook') {
        if (!config.meta) throw new HttpError(503, 'La conexión con Meta está pendiente.');
        if (method === 'GET') {
          if (url.searchParams.get('hub.mode') !== 'subscribe' || !matchesSecret(url.searchParams.get('hub.verify_token'), config.meta.verifyToken) ||
              !url.searchParams.has('hub.challenge')) throw new HttpError(403, 'Verificación inválida.');
          res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end(url.searchParams.get('hub.challenge')!);
        }
        if (method === 'POST') {
          const body = await rawBody(req, maxWebhookBytes);
          if (!validSignature(body, req.headers['x-hub-signature-256'], config.meta.appSecret)) throw new HttpError(403, 'Firma inválida.');
          const affected = await whatsapp.ingest(parseJson(body));
          await scheduleAssistant(affected);
          return json(res, { ok: true });
        }
        throw new HttpError(405, 'Método no permitido.');
      }

      if (!pathname.startsWith('/api/')) throw new HttpError(404, 'Ruta no encontrada.');
      if (pathname.startsWith(faqAttachmentPath('')) && (method === 'GET' || method === 'HEAD')) {
        const id = pathname.slice(faqAttachmentPath('').length);
        const file = faqAttachmentId.test(id) && await store.faqFiles.shared(id, method === 'GET');
        if (!file) throw new HttpError(404, 'El archivo ya no está disponible.');
        const filename = encodeURIComponent(file.name).replace(/['()*]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase());
        const disposition = file.mime === 'application/pdf' ? 'attachment' : 'inline';
        res.writeHead(200, { 'content-type': file.mime, 'content-disposition': disposition + "; filename*=UTF-8''" + filename,
          'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'content-security-policy': "default-src 'none'; sandbox" });
        return res.end(file.data ? Buffer.from(file.data, 'base64') : undefined);
      }
      const uploadingFaqFile = method === 'POST' && pathname === '/api/knowledge/faq-files';
      const expectedContentType = uploadingFaqFile ? /^application\/octet-stream(?:\s*;|$)/i : /^application\/json(?:\s*;|$)/i;
      const sameOrigin = req.headers.origin === config.origin ||
        (alternateOrigin && req.headers.origin === alternateOrigin && req.headers.host?.toLowerCase() === alternateHost);
      if ((method === 'POST' || method === 'PUT') && (!sameOrigin || !expectedContentType.test(req.headers['content-type'] ?? ''))) {
        throw new HttpError(403, 'Solicitud no permitida.');
      }
      const token = req.headers.cookie?.match(new RegExp(`(?:^|;\\s*)${cookieName}=([0-9a-f]{64})(?:;|$)`))?.[1] ?? '';
      if (method === 'POST' && pathname === '/api/login') {
        await rateLimit(res, clientAddress(req));
        const input = objectFields(parseJson(await rawBody(req, 4000)));
        const email = normalizeEmail(input.email);
        if (email) await rateLimit(res, loginAccountAttemptKey(email), loginAccountAttemptLimit);
        const password = typeof input.password === 'string' ? input.password : '';
        const account = email && password.length <= passwordMaxLength && await store.accounts.authenticate(email, password);
        if (!account) throw new HttpError(401, 'Correo o contraseña incorrectos.');
        const code = input.code === undefined ? undefined : typeof input.code === 'string' ? input.code : '';
        const sessionToken = await store.accounts.startSession(account, token, code);
        if (typeof sessionToken !== 'string') return json(res, sessionToken);
        setCookie(res, sessionToken, sessionLength / 1000);
        return json(res, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/logout') {
        await store.accounts.endSession(token);
        setCookie(res, '', 0);
        return json(res, { ok: true });
      }
      if (method === 'POST' && pathname === '/api/invitations/accept') {
        await rateLimit(res, clientAddress(req));
        const input = objectFields(parseJson(await rawBody(req, 4000)));
        const { token: invitation, password } = input;
        if (typeof invitation !== 'string' || !/^[a-f0-9]{64}$/.test(invitation)) throw new HttpError(404, 'La invitación es inválida, ya se usó o venció.');
        if (typeof password !== 'string' || password.length < passwordMinLength || password.length > passwordMaxLength) {
          throw new HttpError(400, `Usa una contraseña de entre ${passwordMinLength} y ${passwordMaxLength} caracteres.`);
        }
        if (!await store.accounts.activate(invitation, password)) throw new HttpError(404, 'La invitación es inválida, ya se usó o venció.');
        return json(res, { ok: true });
      }

      const account = await store.accounts.session(token);
      if (!account) throw new HttpError(401, 'Inicia sesión para continuar.');
      let businessId = account.business_id;

      if (pathname === '/api/account/attention-push') {
        if (config.demo || account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede gestionar las notificaciones.');
        if (method === 'GET') return json(res, { publicKey: push?.publicKey ?? null });
        const owner = { id: account.id, businessId: account.business_id };
        if (method === 'PUT') {
          await store.attentionPush.subscribe(owner, parseJson(await rawBody(req, 4000)));
          return json(res, { active: true });
        }
        if (method === 'POST') {
          const input = objectFields(parseJson(await rawBody(req, 4000)));
          const endpoint = pushEndpoint(input.endpoint);
          if (!endpoint) throw new HttpError(400, 'El dispositivo no tiene una suscripción válida.');
          if (input.action === 'status') return json(res, { active: await store.attentionPush.active(owner, endpoint) });
          if (input.action === 'disable') {
            await store.attentionPush.disable(owner, endpoint);
            return json(res, { active: false });
          }
          throw new HttpError(400, 'Selecciona una acción válida.');
        }
        throw new HttpError(405, 'Método no permitido.');
      }

      if (pathname === '/api/account/profile' || pathname === '/api/account/password' || pathname === '/api/account/two-step') {
        if (config.demo || account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede gestionar su cuenta.');
        const actor = { id: account.id, businessId: account.business_id };
        if (pathname === '/api/account/profile') {
          if (method === 'GET') {
            const profile = await store.accounts.ownerProfile(actor.id);
            if (!profile) throw new HttpError(401, 'Inicia sesión para continuar.');
            return json(res, profile);
          }
          if (method === 'PUT') {
            const { name } = objectFields(parseJson(await rawBody(req, 1000)));
            return json(res, await store.accounts.saveOwnerProfile(actor, token, field(name, accountNameLimit, true)));
          }
        } else if (pathname === '/api/account/password' && method === 'POST') {
          const { currentPassword, newPassword, code } = objectFields(parseJson(await rawBody(req, 4000)));
          if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > passwordMaxLength) {
            throw new HttpError(400, 'Introduce tu contraseña actual.');
          }
          if (typeof newPassword !== 'string' || newPassword.length < passwordMinLength || newPassword.length > passwordMaxLength) {
            throw new HttpError(400, `Usa una contraseña nueva de entre ${passwordMinLength} y ${passwordMaxLength} caracteres.`);
          }
          await rateLimit(res, `password-change:${actor.id}`, loginAccountAttemptLimit);
          await store.accounts.changeOwnerPassword(actor, token, currentPassword, newPassword, typeof code === 'string' ? field(code, 64) : '');
          setCookie(res, '', 0);
          return json(res, { ok: true });
        } else if (pathname === '/api/account/two-step') {
          if (method === 'GET') return json(res, await store.accounts.ownerTwoStep(actor.id, token));
          if (method === 'POST') {
            const input = objectFields(parseJson(await rawBody(req, 4000)));
            const { action } = input;
            const password = typeof input.password === 'string' ? input.password : '';
            const code = input.code === undefined ? '' : field(input.code, 64);
            if (action === 'cancel') {
              await store.accounts.cancelOwnerMfaSetup(actor, token);
              return json(res, { ok: true });
            }
            if (action !== 'prepare' && action !== 'enable' && action !== 'disable' && action !== 'replace-codes') {
              throw new HttpError(400, 'Selecciona una acción válida.');
            }
            if (action !== 'enable' && (!password || password.length > passwordMaxLength)) {
              throw new HttpError(400, 'Introduce tu contraseña actual.');
            }
            await rateLimit(res, `owner-mfa:${actor.id}`, loginAccountAttemptLimit);
            if (action === 'prepare') return json(res, await store.accounts.prepareOwnerMfa(actor, token, password));
            const result = action === 'enable' ? await store.accounts.enableOwnerMfa(actor, token, code) :
              await store.accounts.updateOwnerMfa(actor, token, action, password, code);
            setCookie(res, result.token, sessionLength / 1000);
            return json(res, { recoveryCodes: result.recoveryCodes });
          }
        }
        throw new HttpError(405, 'Método no permitido.');
      }

      const isAdminRoute = pathname.startsWith('/api/admin/');
      const isTeamRoute = pathname.startsWith('/api/team/');
      if (isAdminRoute || isTeamRoute) {
        if (isAdminRoute && account.role !== 'superadmin') throw new HttpError(403, 'Solo el superadministrador tiene acceso.');
        const actor = isTeamRoute && account.role === 'member' && account.owner ? { id: account.id, businessId: account.business_id } : undefined;
        if (isTeamRoute && !actor) throw new HttpError(403, 'Solo el dueño puede administrar el equipo.');
        const actionPath = pathname.slice((isTeamRoute ? '/api/team' : '/api/admin').length);
        if (actionPath === '/businesses' && method === 'GET') {
          const businesses = await store.accounts.listBusinesses(actor?.businessId);
          if (!isAdminRoute) return json(res, businesses);
          await refreshWhatsAppHealth();
          const statuses = await store.whatsappConnections.statuses();
          return json(res, businesses.map(business => ({ ...business, whatsapp: statuses.get(business.id) ?? whatsappStatus() })));
        }
        if (isAdminRoute && actionPath === '/assistant-usage' && method === 'GET') {
          return json(res, await store.assistantUsage.monthly(usageMonth(url.searchParams.get('month'))));
        }
        if (isAdminRoute && actionPath === '/assistant-quota') {
          if (method === 'GET') return json(res, await store.assistantQuota.report());
          if (method === 'PUT') {
            const { businessId: target, limit } = objectFields(parseJson(await rawBody(req, 4_000)));
            if (typeof target !== 'string' || !/^(?:[ab]|[a-f0-9-]{36})$/.test(target) ||
                typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
              throw new HttpError(400, 'Selecciona un negocio e ingresa un cupo entero de cero o más.');
            }
            return json(res, await store.assistantQuota.setLimit(target, limit));
          }
          throw new HttpError(405, 'Método no permitido.');
        }
        if (isAdminRoute && actionPath === '/business-access' && method === 'POST') {
          const { businessId: target, suspended } = objectFields(parseJson(await rawBody(req, 4000)));
          if (typeof target !== 'string' || !/^(?:[ab]|[a-f0-9-]{36})$/.test(target) || typeof suspended !== 'boolean') {
            throw new HttpError(400, 'Revisa el negocio y el estado de acceso.');
          }
          await store.accounts.changeBusinessAccess(target, suspended);
          return json(res, { ok: true });
        }
        if (isAdminRoute && actionPath === '/business-delete' && method === 'POST') {
          const { businessId: target } = objectFields(parseJson(await rawBody(req, 4000)));
          if (typeof target !== 'string' || !/^(?:[ab]|[a-f0-9-]{36})$/.test(target)) throw new HttpError(400, 'Selecciona un negocio.');
          await store.deleteBusiness(target);
          return json(res, { ok: true });
        }
        if (method === 'POST' && (actionPath === '/member-access' || actionPath === '/member-edit' || (isAdminRoute && actionPath === '/member-owner'))) {
          const { accountId, action, email: submittedEmail } = objectFields(parseJson(await rawBody(req, 4000)));
          if (typeof accountId !== 'string' || !/^(?:legacy:[ab]|(?:legacy:)?[a-f0-9-]{36})$/.test(accountId)) throw new HttpError(400, 'Selecciona una cuenta.');
          if (actionPath === '/member-edit') {
            const email = normalizeEmail(submittedEmail);
            if (!email) throw new HttpError(400, 'Ingresa un correo válido.');
            const invitation = await store.accounts.editCollaborator(accountId, email, actor);
            return json(res, { invitation: invitation && invitationLink(invitation) });
          }
          if (actionPath === '/member-owner') await store.accounts.assignOwner(accountId);
          else {
            if (action !== 'suspend' && action !== 'reactivate' && action !== 'delete') throw new HttpError(400, 'Revisa la acción de la cuenta.');
            await store.accounts.changeMemberAccess(accountId, action, actor);
          }
          return json(res, { ok: true });
        }
        if (pathname === '/api/admin/support' && method === 'POST') {
          const { businessId: target } = objectFields(parseJson(await rawBody(req, 4000)));
          if (typeof target !== 'string' || !/^(?:[ab]|[a-f0-9-]{36})$/.test(target)) throw new HttpError(400, 'Selecciona un negocio.');
          const business = await store.business(target);
          if (!business) throw new HttpError(404, 'Negocio no encontrado.');
          const support = await store.accounts.openSupport(account.id, token, target);
          const { name, displayPhone } = business;
          return json(res, { ...support, name, displayPhone, email: account.email, demo: config.demo, connected: await isConnected(target) }, 201);
        }
        if (method === 'POST' && (pathname === '/api/admin/businesses' || actionPath === '/invitations')) {
          const input = objectFields(parseJson(await rawBody(req, 4000)));
          const email = normalizeEmail(input.email);
          if (!email) throw new HttpError(400, 'Ingresa un correo válido.');
          let invitation;
          if (pathname === '/api/admin/businesses') {
            const name = typeof input.name === 'string' ? input.name.trim() : '';
            if (!name || name.length > knowledgeBusinessNameLimit || name.includes('\0')) throw new HttpError(400, 'Ingresa un nombre de negocio válido.');
            invitation = await store.accounts.createBusiness(name, email);
          } else {
            const businessId = actor?.businessId ?? input.businessId;
            if (typeof businessId !== 'string' || !businessId || businessId.length > 64 || businessId.includes('\0')) throw new HttpError(400, 'Selecciona un negocio.');
            invitation = await store.accounts.inviteMember(businessId, email, actor);
          }
          return json(res, invitationLink(invitation), 201);
        }
        const support = pathname.match(supportRoute);
        if (!support) throw new HttpError(404, 'Ruta no encontrada.');
        const [, id, path] = support;
        if (method === 'POST' && path === '/close') {
          await store.accounts.closeSupport(id, token);
          return json(res, { ok: true });
        }
        if (method !== 'GET' || path === '/close') throw new HttpError(405, 'El acceso de soporte es de solo lectura.');
        const grant = await store.accounts.supportBusiness(id, token);
        if (!grant) throw new HttpError(410, 'El acceso de soporte terminó.');
        businessId = grant.business_id;
        pathname = `/api${path}`;
      }

      if (!businessId) {
        if (method === 'GET' && pathname === '/api/session') return json(res, { role: 'superadmin', email: account.email });
        throw new HttpError(403, 'Esta ruta requiere una cuenta de negocio.');
      }
      const business = await store.business(businessId);
      if (!business) throw new HttpError(401, 'Inicia sesión para continuar.');
      if (business.suspended && account.role === 'member') throw new HttpError(403, businessSuspendedMessage);
      const connection = connections.get(business.id);
      if (method === 'GET' && pathname === '/api/session') {
        const { name, displayPhone } = business;
        const owner = account.role === 'member' && account.owner;
        const status = owner && signup ? whatsappStatus(await store.whatsappConnections.read(businessId)) : null;
        const { agendaVisible } = await store.agenda.availability(businessId);
        return json(res, { name, email: account.email, displayPhone, demo: config.demo, connected: await isConnected(business.id), businessRole: owner ? 'owner' : 'collaborator',
          ...(agendaVisible && { agendaVisible }),
          ...(status && { whatsappStatus: status.status }),
          ...(owner && !config.demo && await store.onboarding.opensOnLogin(businessId) && { openOnboarding: true }),
          ...(assistant && owner && { assistantQuota: await store.assistantQuota.notice(business.id) }),
          ...(assistant && { assistantEnabled: await store.assistantJobs.enabled(business.id) }) });
      }
      if (pathname === '/api/onboarding' && (method === 'GET' || method === 'POST')) {
        if (account.role !== 'member' || !account.owner || config.demo) throw new HttpError(403, 'El recorrido está disponible para el dueño del negocio.');
        const capabilities = {
          assistantAvailable: Boolean(assistant),
          assistantEnabled: Boolean(assistant && await store.assistantJobs.enabled(businessId)),
          whatsappAvailable: Boolean(signup),
          whatsappConnected: await isConnected(businessId),
        };
        if (method === 'GET') return json(res, await store.onboarding.progress(business, capabilities));
        const { action } = objectFields(parseJson(await rawBody(req, 1000)));
        if (action !== 'later' && action !== 'disable-bookings' && action !== 'start-test' && action !== 'finish') {
          throw new HttpError(400, 'Selecciona un paso válido.');
        }
        return json(res, await store.onboarding.update(business, { id: account.id, businessId }, capabilities, action));
      }
      if (pathname.startsWith('/api/whatsapp/connection')) {
        if (account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede conectar WhatsApp.');
        const actor = { id: account.id, businessId, sessionToken: token };
        if (pathname === '/api/whatsapp/connection' && method === 'GET') {
          await refreshWhatsAppHealth(businessId);
          return json(res, {
            ...((await store.whatsappConnections.statuses(businessId)).get(businessId) ?? whatsappStatus()),
            sdk: signup && config.meta ? { appId: signup.appId, configurationId: signup.configurationId, graphVersion: config.meta.graphVersion } : null,
          });
        }
        if (!meta || !signup) throw new HttpError(503, 'La conexión con Meta aún no está habilitada.');
        if (pathname === '/api/whatsapp/connection/start' && method === 'POST') {
          const { reconnect } = objectFields(parseJson(await rawBody(req, 2_000)));
          if (reconnect !== undefined && typeof reconnect !== 'boolean') throw new HttpError(400, 'Revisa el tipo de conexión.');
          return json(res, { attempt: await store.whatsappConnections.start(actor, reconnect === true) });
        }
        if (pathname === '/api/whatsapp/connection/finish' && method === 'POST') {
          const { attempt, code, wabaId, phoneId } = objectFields(parseJson(await rawBody(req, 8000)));
          if (typeof attempt !== 'string' || !/^[a-f0-9]{64}$/.test(attempt) || typeof code !== 'string' ||
              !/^[A-Za-z0-9._~-]{10,4096}$/.test(code) || !isMetaId(wabaId) || !isMetaId(phoneId)) {
            throw new HttpError(400, 'Meta no devolvió los datos completos de la conexión.');
          }
          const previous = await store.whatsappConnections.claim(actor, attempt);
          if (previous && (previous.phoneId !== phoneId || previous.wabaId !== wabaId)) {
            throw new HttpError(409, 'Selecciona el mismo número y la misma cuenta de WhatsApp que ya están vinculados al negocio.');
          }
          const asset = { wabaId, phoneId };
          const authorized = await meta.authorize(code, asset);
          const health = await meta.tokenHealth(authorized.token).catch(() => null);
          if (health && (!health.valid || (health.expiresAt && health.expiresAt <= Date.now()))) {
            throw new HttpError(422, 'Meta devolvió una autorización sin vigencia. Intenta autorizar el número de nuevo.');
          }
          const encryptedToken = encryptToken(authorized.token, signup.tokenKey, { businessId, ...asset });
          if (previous) {
            await meta.subscribe(wabaId, authorized.token);
            await store.whatsappConnections.save(actor, { ...asset, displayPhone: authorized.displayPhone, encryptedToken }, health, previous);
            return json(res, (await store.whatsappConnections.statuses(businessId)).get(businessId));
          }
          await store.whatsappConnections.save(actor, { ...asset, displayPhone: authorized.displayPhone, encryptedToken }, health);
        } else if (pathname !== '/api/whatsapp/connection/retry' || method !== 'POST') {
          throw new HttpError(404, 'Ruta no encontrada.');
        }
        const saved = await store.whatsappConnections.read(businessId);
        if (!saved) throw new HttpError(404, 'El negocio aún no ha autorizado un número.');
        if (saved.offboarded || saved.tokenInvalid || whatsappStatus(saved).status === 'expired') {
          throw new HttpError(409, 'Vuelve a autorizar el mismo número en Meta para terminar la conexión.');
        }
        if (!saved.subscribed) {
          await meta.subscribe(saved.wabaId, decryptToken(saved.encryptedToken, signup.tokenKey, saved));
          if (!await store.whatsappConnections.markSubscribed(saved)) throw new HttpError(409, 'La conexión cambió. Vuelve a cargar la página.');
        }
        return json(res, (await store.whatsappConnections.statuses(businessId)).get(businessId));
      }
      if (method === 'GET' && pathname === '/api/branding/logo') {
        const logo = await store.readLogo(business.id);
        if (!logo) throw new HttpError(404, 'El negocio aún no tiene logotipo.');
        res.writeHead(200, { 'content-type': 'image/png', 'x-content-type-options': 'nosniff' });
        return res.end(Buffer.from(logo, 'base64'));
      }
      if (pathname === '/api/branding') {
        if (method === 'GET') return json(res, await store.readBranding(business.id));
        if (method === 'PUT') {
          if (account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede editar la personalización.');
          const input = await brandingInput(parseJson(await rawBody(req, maxLogoEncodedLength + 4096)));
          const saved = await store.saveBranding(business.id, account.id, input);
          if (!saved) throw new HttpError(409, 'La personalización cambió en otra sesión. Vuelve a cargar antes de guardar.');
          return json(res, saved);
        }
      }
      if (pathname === '/api/agenda' || pathname.startsWith('/api/agenda/')) {
        if (account.role !== 'member') throw new HttpError(403, 'Esta agenda pertenece al equipo del negocio.');
        if (method === 'GET' && pathname === '/api/agenda') return json(res, await store.agenda.report(businessId));
        if (method === 'GET' && pathname === '/api/agenda/calendar') {
          const date = url.searchParams.get('date');
          const valid = agendaDate(date);
          if (date !== null && (!valid || valid < '0001-01-08' || valid > '9999-12-24')) throw new HttpError(400, 'Selecciona una fecha válida.');
          return json(res, await store.agenda.calendar(businessId, valid ?? undefined));
        }
        const customer = pathname.match(/^\/api\/agenda\/appointments\/([a-f0-9-]{36})\/customer$/);
        if (method === 'GET' && customer) {
          const before = url.searchParams.get('before');
          if (before !== null && !/^[a-f0-9-]{36}$/.test(before)) throw new HttpError(400, 'Selecciona una página válida del historial.');
          return json(res, await store.agenda.customer(businessId, customer[1], before));
        }
        if (!account.owner) throw new HttpError(403, 'Solo el dueño puede administrar la agenda.');
        const actor = { id: account.id, businessId };
        if (pathname === '/api/agenda/digest' && (method === 'GET' || method === 'PUT')) {
          if (method === 'PUT') await store.agendaDigests.save(actor, agendaDigestInput(parseJson(await rawBody(req, 4_000))));
          const digest = await store.agendaDigests.report(businessId);
          return json(res, { ...digest, ready: !config.demo && Boolean(config.meta && config.cronSecret), connected: await isConnected(businessId) });
        }
        if (method === 'PUT' && pathname === '/api/agenda/settings') {
          await store.agenda.setSettings(actor, agendaSettingsInput(parseJson(await rawBody(req, 4_000))));
        } else if (method === 'PUT' && pathname === '/api/agenda/closed-date') {
          const { date, closed } = objectFields(parseJson(await rawBody(req, 2_000)));
          const valid = agendaDate(date);
          if (!valid || typeof closed !== 'boolean') throw new HttpError(400, 'Selecciona una fecha válida.');
          await store.agenda.setClosedDate(actor, valid, closed);
        } else if (method === 'POST' && pathname === '/api/agenda/cancel') {
          const { id } = objectFields(parseJson(await rawBody(req, 2_000)));
          if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new HttpError(400, 'Selecciona una cita.');
          await store.agenda.cancel(actor, id);
        } else throw new HttpError(405, 'Método no permitido.');
        return json(res, await store.agenda.report(businessId));
      }
      if (method === 'GET' && pathname === '/api/conversations') {
        const filters = inboxOptions(url.searchParams);
        if (account.role === 'member') await scheduleAssistant([business.id]);
        return json(res, await whatsapp.inbox(business.id, url.searchParams.get('before'), filters.pending,
          { ...filters, viewerId: account.role === 'member' ? account.id : null }));
      }
      if (method === 'GET' && pathname === '/api/conversations/team' && account.role === 'member') {
        return json(res, await inboxTeam(store, business.id, account.id, Boolean(account.owner)));
      }
      const conversation = pathname.match(/^\/api\/conversations\/([a-f0-9-]{36})(\/messages|\/simulate|\/work)?$/);
      if (conversation) {
        const [, id, action] = conversation;
        if (method === 'GET' && !action) {
          const thread = await whatsapp.thread(business.id, id, url.searchParams.get('before'));
          return json(res, account.role === 'superadmin' ? { ...thread, canReply: false } : thread);
        }
        if (method === 'PUT' && action === '/work' && account.role === 'member') {
          const input = conversationWorkInput(parseJson(await rawBody(req, 4_000)));
          return json(res, await updateConversationWork(store, { id: account.id, businessId: business.id, sessionToken: token }, id, input));
        }
        if (method === 'POST' && action === '/messages') return json(res, await whatsapp.send(connection ?? { id: business.id, phoneId: '' }, id, parseJson(await rawBody(req))));
        if (method === 'POST' && action === '/simulate' && config.demo) {
          await whatsapp.simulate(business.id, id, objectFields(parseJson(await rawBody(req))).body);
          await scheduleAssistant([business.id]);
          return json(res, { ok: true });
        }
      }
      if (pathname === '/api/knowledge/assistant/usage' && method === 'GET') {
        throw new HttpError(403, 'El consumo de OpenAI solo está disponible en la administración del portal.');
      }
      if (pathname === '/api/knowledge/assistant/quota' && method === 'GET') {
        if (account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede consultar el aviso de su negocio.');
        return json(res, { status: await store.assistantQuota.notice(business.id) });
      }
      if (pathname === '/api/knowledge/assistant' || pathname === '/api/knowledge/assistant/preview') {
        if (account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede configurar y probar la IA.');
        if (method === 'GET' && pathname === '/api/knowledge/assistant') return json(res, { available: Boolean(assistant), enabled: Boolean(assistant && await store.assistantJobs.enabled(business.id)) });
        if (method === 'PUT' && pathname === '/api/knowledge/assistant') {
          const { enabled } = objectFields(parseJson(await rawBody(req, 4000)));
          if (typeof enabled !== 'boolean') throw new HttpError(400, 'Selecciona el modo de atención.');
          if (enabled && !assistant) throw new HttpError(503, 'La agencia aún tiene que configurar OpenAI.');
          await store.assistantJobs.setEnabled(business.id, account.id, enabled);
          return json(res, { available: Boolean(assistant), enabled });
        }
        if (method === 'POST' && pathname === '/api/knowledge/assistant/preview') {
          if (!assistant) throw new HttpError(503, 'La agencia aún tiene que configurar OpenAI.');
          const { question, context } = objectFields(parseJson(await rawBody(req)));
          const text = field(question, assistantQuestionLimit, true);
          const history = previewContext(context);
          if (!await store.recordLoginAttempt(`assistant-preview:${account.id}`)) throw new HttpError(429, 'Espera unos minutos antes de hacer otra prueba.');
          const guide = await store.readKnowledge(business.id, business.name);
          const answer = wantsPerson(text) ? assistantHandoff : await assistant({ businessId, source: 'preview' }, guide.content, text, history);
          if (!config.demo && 'grounded' in answer && answer.grounded) await store.onboarding.recordPreview(businessId, guide.version);
          return json(res, { reply: answer.reply, handoff: answer.handoff });
        }
        throw new HttpError(405, 'Método no permitido.');
      }
      if (uploadingFaqFile) {
        const name = url.searchParams.get('name')?.trim();
        if (!name || name.length > 160 || /[\\/\p{C}]/u.test(name)) throw new HttpError(400, 'Elige un archivo con un nombre válido.');
        const file = await rawBody(req, faqAttachmentMaxBytes);
        const mime = faqFileType(name, file);
        if (!mime) throw new HttpError(400, 'Elige un archivo PDF, JPG, PNG o WebP válido.');
        return json(res, await store.faqFiles.stage(business.id, name, mime, file), 201);
      }
      if (pathname === '/api/knowledge/faqs' && method === 'POST') {
        const input = objectFields(parseJson(await rawBody(req, 6000)));
        const version = knowledgeVersion(input.version);
        const faq = faqInput(input);
        const guide = await store.readKnowledge(business.id, business.name);
        if (guide.version !== version) throw new HttpError(409, 'La guía cambió en otra sesión. Recarga antes de guardar.');
        if (guide.content.faqs.length >= 20) throw new HttpError(409, 'La guía admite hasta 20 preguntas frecuentes.');
        const content = { ...guide.content, faqs: [...guide.content.faqs, faq] };
        const saved = await store.saveKnowledge(business.id, version, content);
        if (!saved) throw new HttpError(409, 'La guía cambió en otra sesión. Recarga antes de guardar.');
        return json(res, saved, 201);
      }
      if (pathname === '/api/knowledge') {
        if (method === 'GET') return json(res, await store.readKnowledge(business.id, business.name));
        if (method === 'PUT') {
          if (account.role !== 'member' || !account.owner) throw new HttpError(403, 'Solo el dueño puede editar la guía completa.');
          const { version, content } = knowledgeInput(parseJson(await rawBody(req, 120_000)));
          const previous = content.businessName === undefined || content.address === undefined || content.googleMapsUrl === undefined
            ? (await store.readKnowledge(business.id, business.name)).content : blankKnowledge();
          const saved = await store.saveKnowledge(business.id, version, {
            ...content,
            businessName: content.businessName ?? previous.businessName,
            address: content.address ?? previous.address,
            googleMapsUrl: content.googleMapsUrl ?? previous.googleMapsUrl,
          });
          if (!saved) throw new HttpError(409, 'La guía cambió en otra sesión. Recarga antes de guardar.');
          return json(res, saved);
        }
      }
      throw new HttpError(404, 'Ruta no encontrada.');
    } catch (error) {
      if (error instanceof HttpError || error instanceof AccountError) return json(res, { error: error.message }, error.status);
      console.error('Error del portal:', error instanceof Error ? error.name : 'Desconocido');
      return json(res, { error: 'El portal no pudo completar la solicitud.' }, 500);
    }
  }
  function invitationLink({ token, expiresAt }: { token: string; expiresAt: number }) {
    return { url: `${config.origin}/invitacion#${token}`, expiresAt };
  }
  async function isConnected(businessId: string) {
    const connection = connections.get(businessId);
    if (connection && (config.demo || (connection.token && config.meta))) return true;
    return Boolean(signup && await store.whatsappConnections.connected(businessId));
  }
  return { handle, close: store.close };
}
