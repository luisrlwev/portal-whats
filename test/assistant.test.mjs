import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TOTP } from 'otpauth';
import { createPortal } from '../src/server/portal.ts';
import { openStore } from '../src/server/store.ts';
import { admitAssistantConversation } from '../src/server/assistant-quota.ts';
import { textLinks } from '../src/client/links.ts';

test('convierte URL de mapas en enlaces HTTP sin incluir la puntuación del mensaje', () => {
  const url = 'https://www.google.com/maps/search/?api=1&query=CDMX%2C%20México';
  assert.deepEqual(textLinks(`Ubicación (${url}).`), [
    { text: 'Ubicación (' }, { text: url, href: new URL(url).href }, { text: ').' },
  ]);
  const unsafe = 'javascript:alert(1) https://usuario@ejemplo.mx';
  assert.deepEqual(textLinks(unsafe), [{ text: unsafe }]);
});

test('el dueño prueba su guía y la IA atiende solo los negocios activos, sin duplicar respuestas', async t => {
  const origin = 'https://portal.example';
  const appSecret = 'webhook-de-prueba';
  const password = 'contrasena-de-prueba-cliente';
  const directory = await mkdtemp(join(tmpdir(), 'portal-assistant-'));
  const databasePath = join(directory, 'portal.sqlite');
  const businesses = ['a', 'b'].map((id, index) => ({ id, name: `Negocio ${id}`, email: `${id}@example.com`, password,
    displayPhone: `+1 555 000 000${index + 1}`, wabaId: `100${index}`, phoneId: `200${index}`, token: `meta-fixture-${id}` }));
  const database = process.env.PORTAL_AI_TEST_DATABASE_URL
    ? { kind: 'postgres', url: process.env.PORTAL_AI_TEST_DATABASE_URL } : { kind: 'sqlite', path: databasePath };
  const config = { origin, database, businesses, demo: false, port: 8787, adminMfaKey: randomBytes(32),
    meta: { graphVersion: 'v27.0', appSecret, verifyToken: 'verificacion-de-prueba' },
    ai: { apiKey: 'openai-fixture', model: 'gpt-6.1-terra' } };
  const setup = await openStore(config);
  let authenticator;
  try {
    const invite = await setup.accounts.bootstrapAdmin('admin@example.com');
    assert.equal(await setup.accounts.activate(invite.token, password), true);
    authenticator = new TOTP({ secret: await setup.accounts.configureAdminMfa('admin@example.com') });
  } finally { await setup.close(); }
  const modelInputs = [];
  const sent = [];
  const audioCalls = [];
  let unexpectedDownload = false;
  const media = new Map([
    ['7101', { business: businesses[0], transcript: '¿A qué hora abre Flor de Marea?' }],
    ['7102', { business: businesses[1], transcript: '¿A qué hora abre Taller Horizonte?' }],
    ['7103', { business: businesses[0], untrusted: true }],
    ['7104', { business: businesses[1], transcript: 'Audio con el cupo pausado' }],
    ['7105', { business: businesses[0], transcript: 'Primera parte de una nota de voz', slow: true }],
    ['7106', { business: businesses[0], transcript: '' }],
  ]);
  const background = [];
  let waitForManual;
  let modelRunning;
  let waitForAudio;
  let audioRunning;
  const portal = await createPortal(config, { defer: work => background.push(work), async fetcher(url, options) {
    const endpoint = new URL(url);
    if (endpoint.hostname === 'media.ejemplo.invalid') {
      unexpectedDownload = true;
      return new Response(null, { status: 403 });
    }
    if (endpoint.hostname === 'graph.facebook.com' && options.body === undefined) {
      const id = endpoint.pathname.split('/').at(-1);
      const note = media.get(id);
      assert.ok(note);
      assert.equal(endpoint.searchParams.get('phone_number_id'), note.business.phoneId);
      assert.equal(options.headers.authorization, `Bearer ${note.business.token}`);
      return Response.json({ id, mime_type: 'audio/ogg; codecs=opus', file_size: id.length,
        url: `https://${note.untrusted ? 'media.ejemplo.invalid' : 'lookaside.fbsbx.com'}/whatsapp_business/attachments/?mid=${id}` });
    }
    if (endpoint.hostname === 'lookaside.fbsbx.com') {
      const id = endpoint.searchParams.get('mid');
      assert.equal(options.headers.authorization, `Bearer ${media.get(id).business.token}`);
      assert.equal(options.redirect, 'error');
      return new Response(id, { headers: { 'content-type': 'audio/ogg' } });
    }
    if (endpoint.href === 'https://api.openai.com/v1/audio/transcriptions') {
      assert.equal(options.headers.authorization, 'Bearer openai-fixture');
      assert.equal(options.body.get('model'), 'gpt-transcribe');
      const file = options.body.get('file');
      assert.equal(file.name, 'audio.ogg');
      const id = await file.text();
      audioCalls.push(id);
      const note = media.get(id);
      if (note.slow) { audioRunning(); await waitForAudio; }
      return Response.json({ text: note.transcript, usage: { type: 'duration', seconds: 8 } });
    }
    const payload = JSON.parse(options.body);
    if (url === 'https://api.openai.com/v1/responses') {
      assert.equal(options.headers.authorization, 'Bearer openai-fixture');
      assert.equal(payload.store, false);
      assert.equal(payload.text.format.strict, true);
      const input = JSON.parse(payload.input);
      modelInputs.push(input);
      if (input.question === 'Fallo del proveedor') return new Response(null, { status: 503 });
      if (input.question === 'Atención compartida') { modelRunning(); await waitForManual; }
      const sourceByLabel = label => input.guide.sources.find(source => source.label === label);
      const chosen = new Map([
        ['¿Y el sábado?', '¿Cuál es su horario el sábado?'],
        ['¿Me compartes el menú?', '¿Me compartes el menú?'],
        ['¿Cuál es su sitio web?', '¿Cuál es su sitio web?'],
      ]);
      const source = sourceByLabel(chosen.get(input.question) ?? '¿Cuál es su horario?');
      let output = source ? { action: 'answer', sourceKeys: [source.key] } : { action: 'missing_information', sourceKeys: [] };
      if (input.question === 'Queja que requiere intervención') output = { action: 'handoff', sourceKeys: [] };
      if (input.question === '¿Qué comen los osos?') output = { action: 'out_of_scope', sourceKeys: [], reply: 'Los osos comen bayas.' };
      if (input.question === 'Inventa un sitio web') output = { action: 'answer', sourceKeys: [999], reply: 'https://inventado.example' };
      if (input.question === '¿Cuál es su sitio web?' && source) output.reply = 'Visita también https://inventado.example';
      const answer = JSON.stringify(output);
      return Response.json({ status: 'completed', model: input.question === 'Otro modelo' ? 'modelo-de-prueba' : 'gpt-6.1-terra',
        usage: { input_tokens: 1400, output_tokens: 75, input_tokens_details: { cached_tokens: 500, cache_write_tokens: 200,
          cache_write_tokens_details: { ttl_30m_tokens: 150, ttl_12h_tokens: 50 } } },
        output: [{ type: 'message', content: [{ type: 'output_text', text: answer }] }] });
    }
    sent.push({ url, payload });
    return Response.json({ messages: [{ id: randomUUID() }] });
  } });
  const server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  async function drain() { while (background.length) await Promise.all(background.splice(0)); }
  t.after(async () => {
    await drain();
    server.close();
    await once(server, 'close');
    await portal.close();
    await Promise.all(['', '-wal', '-shm'].map(suffix => rm(databasePath + suffix, { force: true })));
    await rmdir(directory);
  });

  async function request(path, { cookie, method = 'GET', body, status = 200, headers = {} } = {}) {
    const response = await fetch(`${base}${path}`, { method, headers: { origin, ...headers, ...(cookie && { cookie }),
      ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const post = (path, cookie, body, status = 200) => request(path, { cookie, method: 'POST', body, status });
  const login = async (email, secret = password) => (await post('/login', null, { email, password: secret })).cookie;
  const [a, b] = businesses;
  const cookieA = await login(a.email);
  const cookieB = await login(b.email);
  const { cookie: admin } = await post('/login', null, { email: 'admin@example.com', password, code: authenticator.generate() });
  const replies = { a: 'Abrimos de 9 a 5.', b: 'Abrimos de 10 a 6.' };
  for (const [business, cookie] of [[a, cookieA], [b, cookieB]]) {
    const { data: guide } = await request('/knowledge', { cookie });
    guide.content.faqs = [{ question: '¿Cuál es su horario?', answer: replies[business.id] },
      { question: '¿Cuál es su horario el sábado?', answer: 'El sábado atendemos de 10 a 2.' }];
    await request('/knowledge', { cookie, method: 'PUT', body: guide });
  }
  const path = '/knowledge/assistant';
  assert.deepEqual((await request(path, { cookie: cookieA })).data, { available: true, enabled: true });
  assert.equal((await request('/session', { cookie: cookieA })).data.assistantEnabled, true);
  assert.deepEqual((await request(path, { cookie: cookieB })).data, { available: true, enabled: true });
  await request(path, { cookie: cookieB, method: 'PUT', body: { enabled: false } });
  assert.equal((await request('/session', { cookie: cookieB })).data.assistantEnabled, false);
  const invite = await post('/team/invitations', cookieA, { email: 'equipo@example.com' }, 201);
  await post('/invitations/accept', null, { token: new URL(invite.data.url).hash.slice(1), password });
  const collaborator = await login('equipo@example.com');
  await post(`${path}/preview`, collaborator, { question: '¿Cuál es su horario?' }, 403);
  await request(path, { cookie: collaborator, method: 'PUT', body: { enabled: true }, status: 403 });
  for (const [business, cookie] of [[a, cookieA], [b, cookieB]]) {
    const preview = await post(`${path}/preview`, cookie, { question: '¿Cuál es su horario?' });
    assert.deepEqual(preview.data, { reply: replies[business.id], handoff: false });
    assert.deepEqual(modelInputs.at(-1).context, []);
  }
  const context = [{ direction: 'in', body: '¿Cuál es su horario?' }, { direction: 'out', body: replies.a }];
  const followUp = await post(`${path}/preview`, cookieA, { question: '¿Y el sábado?', context, businessId: 'b' });
  assert.deepEqual(followUp.data, { reply: 'El sábado atendemos de 10 a 2.', handoff: false });
  assert.deepEqual(modelInputs.at(-1).context, context);
  assert.equal(modelInputs.at(-1).guide.sources.find(source => source.label === '¿Cuál es su horario?').text, replies.a);
  const invalidContext = [
    [context[0]], [...context].reverse(), Array.from({ length: 5 }, () => context).flat(),
    [{ ...context[0], body: 'x'.repeat(801) }, context[1]],
  ];
  for (const history of invalidContext) await post(`${path}/preview`, cookieA, { question: '¿Y el sábado?', context: history }, 400);
  const handoff = await post(`${path}/preview`, cookieA, { question: 'Quiero hablar con una persona', context });
  assert.equal(handoff.data.handoff, true);
  assert.equal(modelInputs.length, 3);
  assert.equal(sent.length, 0);
  assert.deepEqual((await request('/conversations', { cookie: cookieA })).data.conversations, []);
  function message(business, body, from) {
    return { id: business.wabaId, changes: [{ field: 'messages', value: { metadata: { phone_number_id: business.phoneId },
      messages: [{ id: randomUUID(), from, timestamp: Math.floor(Date.now() / 1000).toString(), type: 'text', text: { body } }],
    } }] };
  }
  function audioMessage(business, mediaId, from) {
    const entry = message(business, '', from);
    const incoming = entry.changes[0].value.messages[0];
    delete incoming.text;
    Object.assign(incoming, { type: 'audio', audio: { id: mediaId, voice: true } });
    return entry;
  }
  async function webhook(...entry) {
    const body = { object: 'whatsapp_business_account', entry };
    const signature = `sha256=${createHmac('sha256', appSecret).update(JSON.stringify(body)).digest('hex')}`;
    await request('/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': signature } });
  }
  const entryA = message(a, '¿Cuál es su horario?', '12025550151');
  const entryB = message(b, '¿Cuál es su horario?', '12025550151');
  await webhook(entryA, entryB);
  await drain();
  await webhook(entryA, entryB);
  await drain();
  assert.equal(modelInputs.length, 4);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/2000\/messages$/);
  assert.equal(sent[0].payload.text.body, replies.a);

  async function thread(phone) {
    const { data: inbox } = await request('/conversations', { cookie: cookieA });
    const conversation = inbox.conversations.find(item => item.contact_phone === phone);
    return { conversation, chat: `/conversations/${conversation.id}` };
  }
  const answered = await thread('12025550151');
  const { data: saved } = await request(answered.chat, { cookie: cookieA });
  assert.deepEqual(saved.messages.filter(msg => msg.author === 'ai').map(msg => msg.body), [replies.a]);

  await webhook(message(a, 'Queja que requiere intervención', '12025550152'), message(a, 'Fallo del proveedor', '12025550153'));
  await drain();
  assert.equal(sent.length, 2);
  assert.match(sent[1].payload.text.body, /alguien del equipo/);
  assert.ok((await thread('12025550152')).conversation.human_requested_at);
  assert.ok((await thread('12025550153')).conversation.human_requested_at);

  let completeModel;
  waitForManual = new Promise(resolve => { completeModel = resolve; });
  const modelStarted = new Promise(resolve => { modelRunning = resolve; });
  await webhook(message(a, 'Atención compartida', '12025550154'));
  try {
    await Promise.race([modelStarted, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('La IA no inició la respuesta en segundo plano.')), 5000).unref();
    })]);
    const { chat } = await thread('12025550154');
    await post(`${chat}/messages`, collaborator, { requestId: randomUUID(), body: 'Yo te atiendo.' });
  } finally { completeModel(); }
  await drain();
  assert.deepEqual(sent.slice(2).map(item => item.payload.text.body), ['Yo te atiendo.']);

  await request(path, { cookie: cookieA, method: 'PUT', body: { enabled: false } });
  await webhook(message(a, '¿Abren?', '12025550155'));
  await drain();
  assert.equal(sent.length, 3);

  await post(`${path}/preview`, cookieB, { question: 'Otro modelo' });
  await request(`${path}/usage`, { cookie: collaborator, status: 403 });
  await request(`${path}/usage`, { cookie: cookieA, status: 403 });
  await request('/admin/assistant-usage', { cookie: cookieA, status: 403 });
  await request('/admin/assistant-usage?month=2026-13', { cookie: admin, status: 400 });
  const month = new Date().toISOString().slice(0, 7);
  const { data: [usageA, usageB] } = await request(`/admin/assistant-usage?month=${month}`, { cookie: admin });
  assert.deepEqual(usageA, { businessId: 'a', name: a.name, previewRequests: 2, automaticRequests: 4, transcriptionRequests: 0, inputTokens: 7000,
    cachedTokens: 2500, outputTokens: 375, estimatedNanoUsd: 7_062_500, unpricedRequests: 1 });
  assert.deepEqual(usageB, { businessId: 'b', name: b.name, previewRequests: 2, automaticRequests: 0, transcriptionRequests: 0, inputTokens: 2800,
    cachedTokens: 1000, outputTokens: 150, estimatedNanoUsd: 1_412_500, unpricedRequests: 1 });
  const { data: [old] } = await request('/admin/assistant-usage?month=2000-01', { cookie: admin });
  assert.equal(old.previewRequests + old.automaticRequests, 0);

  const quotaPath = '/admin/assistant-quota';
  const setLimit = (businessId, limit, cookie = admin, status = 200) => request(quotaPath, { cookie, method: 'PUT', body: { businessId, limit }, status });
  const { data: quota } = await request(quotaPath, { cookie: admin });
  assert.deepEqual(quota.businesses.map(row => [row.businessId, row.limit, row.used]), [['a', 1000, 4], ['b', 1000, 0]]);
  await request(quotaPath, { cookie: cookieA, status: 403 });
  await setLimit('a', 5, cookieA, 403);
  await setLimit('a', -1, admin, 400);
  assert.equal((await setLimit('a', 5)).data.status, 'near');
  assert.deepEqual((await request(`${path}/quota`, { cookie: cookieA })).data, { status: 'near' });
  assert.equal((await request('/session', { cookie: cookieA })).data.assistantQuota, 'near');
  await request(`${path}/quota`, { cookie: collaborator, status: 403 });
  assert.equal((await request('/session', { cookie: collaborator })).data.assistantQuota, undefined);
  await setLimit('a', 1000);

  const pdf = Buffer.from('%PDF-1.4\nMenú de prueba\n%%EOF');
  const target = `${base}/knowledge/faq-files?name=${encodeURIComponent('Menú del día.pdf')}`;
  const stage = (body, cookie = collaborator, requestOrigin = origin) => fetch(target, {
    method: 'POST', headers: { origin: requestOrigin, cookie, 'content-type': 'application/octet-stream' }, body,
  });
  assert.equal((await stage(pdf, '', origin)).status, 401);
  assert.equal((await stage(pdf, collaborator, 'https://otro.example')).status, 403);
  assert.equal((await stage('No es un PDF')).status, 400);
  const uploaded = await stage(pdf);
  assert.equal(uploaded.status, 201);
  const attachment = await uploaded.json();
  const filePath = `/faq-files/${attachment.id}`;
  await request(filePath, { status: 404 });

  const { data: guideB } = await request('/knowledge', { cookie: cookieB });
  const menu = { question: '¿Me compartes el menú?', answer: '', attachment: { ...attachment, name: 'ignorar.pdf' } };
  await post('/knowledge/faqs', cookieB, { ...menu, version: guideB.version }, 400);
  const { data: guideA } = await request('/knowledge', { cookie: cookieA });
  const { data: withMenu } = await post('/knowledge/faqs', collaborator, { ...menu, version: guideA.version }, 201);
  assert.deepEqual(withMenu.content.faqs.at(-1).attachment, attachment);
  const file = await fetch(base + filePath);
  assert.equal(file.status, 200);
  assert.equal(file.headers.get('content-type'), 'application/pdf');
  assert.match(file.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
  assert.equal((await fetch(base + filePath, { method: 'HEAD' })).status, 200);

  const { data: preview } = await post(`${path}/preview`, cookieA, { question: menu.question });
  assert.equal(modelInputs.at(-1).guide.sources.find(source => source.label === menu.question).attachmentName, attachment.name);
  assert.ok(!JSON.stringify(modelInputs.at(-1)).includes(attachment.id));
  assert.equal(preview.reply, `Aquí tienes el archivo.\n\n${origin}/api${filePath}`);
  const { data: otherPreview } = await post(`${path}/preview`, cookieB, { question: menu.question });
  assert.ok(!otherPreview.reply.includes('/api/faq-files/'));

  await request(path, { cookie: cookieA, method: 'PUT', body: { enabled: true } });
  await webhook(message(a, menu.question, '12025550156'));
  await drain();
  assert.equal(sent.at(-1).payload.text.body, preview.reply);

  delete withMenu.content.faqs.at(-1).attachment;
  withMenu.content.faqs.at(-1).answer = 'Consulta nuestro menú en sucursal.';
  await request('/knowledge', { cookie: cookieA, method: 'PUT', body: withMenu });
  await request(filePath, { status: 404 });

  await setLimit('b', 1);
  await request(path, { cookie: cookieB, method: 'PUT', body: { enabled: true } });
  const beforeQuota = modelInputs.length;
  const candidates = ['12025550161', '12025550162'];
  await webhook(...candidates.map(phone => message(b, '¿Cuál es su horario?', phone)));
  await drain();
  assert.equal(modelInputs.length, beforeQuota + 1);
  const { data: inboxB } = await request('/conversations', { cookie: cookieB });
  const testedChats = inboxB.conversations.filter(row => candidates.includes(row.contact_phone));
  assert.equal(testedChats.length, 2);
  const manual = testedChats.find(row => row.human_requested_at);
  const automatic = testedChats.find(row => !row.human_requested_at);
  assert.ok(manual && automatic);
  assert.deepEqual((await request(`${path}/quota`, { cookie: cookieB })).data, { status: 'reached' });
  await post(`/conversations/${manual.id}/messages`, cookieB, { requestId: randomUUID(), body: 'Te atiendo en la bandeja.' });
  await webhook(message(b, 'Otra pregunta del mismo chat', automatic.contact_phone));
  await drain();
  assert.equal(modelInputs.length, beforeQuota + 2);
  assert.equal((await request(quotaPath, { cookie: admin })).data.businesses.find(row => row.businessId === 'b').used, 1);

  const persisted = await openStore(config);
  try {
    const next = new Date(`${month}-01T00:00:00.000Z`);
    next.setUTCMonth(next.getUTCMonth() + 1);
    assert.equal(await persisted.transaction(tx => admitAssistantConversation(tx, 'b', manual.id, next.valueOf())), true);
    assert.equal(await persisted.transaction(tx => admitAssistantConversation(tx, 'b', automatic.id, next.valueOf())), false);
    assert.equal((await persisted.assistantQuota.report()).businesses.find(row => row.businessId === 'b').used, 1);
  } finally { await persisted.close(); }

  await setLimit('b', 0);
  assert.deepEqual((await request(`${path}/quota`, { cookie: cookieB })).data, { status: 'paused' });
  await webhook(message(b, '¿Me siguen atendiendo?', automatic.contact_phone));
  await drain();
  assert.equal(modelInputs.length, beforeQuota + 2);
  const outOfQuota = '12025550170';
  await webhook(audioMessage(b, '7104', outOfQuota));
  await drain();
  const blockedAudio = (await request('/conversations?pending=1', { cookie: cookieB })).data.conversations;
  assert.ok(blockedAudio.some(row => row.contact_phone === outOfQuota));
  assert.deepEqual(audioCalls, []);

  await setLimit('b', 1000);
  const voiceContact = '12025550171';
  const voiceA = audioMessage(a, '7101', voiceContact);
  const voiceB = audioMessage(b, '7102', voiceContact);
  const beforeVoices = (await request(quotaPath, { cookie: admin })).data.businesses;
  const beforeSends = sent.length;
  await webhook(voiceA, voiceB, voiceA);
  await drain();
  await webhook(voiceB);
  await drain();
  assert.deepEqual([...audioCalls].sort(), ['7101', '7102']);
  for (const [business, cookie, id] of [[a, cookieA, '7101'], [b, cookieB, '7102']]) {
    const transcript = media.get(id).transcript;
    const modelInput = modelInputs.find(input => input.question === transcript);
    assert.equal(modelInput.guide.sources.find(source => source.label === '¿Cuál es su horario?').text, replies[business.id]);
    const repliesSent = sent.slice(beforeSends).filter(item => item.url.endsWith(`/${business.phoneId}/messages`));
    assert.equal(repliesSent.length, 1);
    assert.equal(repliesSent[0].payload.type, 'text');
    assert.equal(repliesSent[0].payload.text.body, replies[business.id]);
    const { data: inbox } = await request(`/conversations?q=${encodeURIComponent(transcript)}`, { cookie });
    const { data: conversation } = await request(`/conversations/${inbox.conversations[0].id}`, { cookie });
    assert.deepEqual(conversation.messages.filter(item => item.kind === 'audio').map(item => item.body), [transcript]);
    assert.equal(conversation.messages.some(item => 'media_id' in item), false);
  }
  const afterVoices = (await request(quotaPath, { cookie: admin })).data.businesses;
  assert.deepEqual(afterVoices.map(row => row.used), beforeVoices.map(row => row.used + 1));
  const { data: audioUsage } = await request('/admin/assistant-usage', { cookie: admin });
  assert.deepEqual(audioUsage.map(row => row.transcriptionRequests), [1, 1]);

  const unsafeContact = '12025550172';
  const silentContact = '12025550173';
  await webhook(audioMessage(a, '7103', unsafeContact), audioMessage(a, '7106', silentContact));
  await drain();
  assert.equal(unexpectedDownload, false);
  assert.ok((await thread(unsafeContact)).conversation.human_requested_at);
  assert.ok((await thread(silentContact)).conversation.human_requested_at);

  const overlapContact = '12025550174';
  const started = new Promise(resolve => { audioRunning = resolve; });
  let release;
  waitForAudio = new Promise(resolve => { release = resolve; });
  try {
    await webhook(audioMessage(a, '7105', overlapContact));
    await Promise.race([started, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('No inició la transcripción en segundo plano.')), 5_000).unref();
    })]);
    await webhook(message(a, 'Sigue mi nota, ¿qué horarios tienen?', overlapContact));
  } finally { release(); }
  await drain();
  const clustered = modelInputs.find(input => input.question === 'Sigue mi nota, ¿qué horarios tienen?');
  assert.ok(clustered?.context.some(item => item.body === media.get('7105').transcript));
  assert.equal(audioCalls.filter(id => id === '7105').length, 1);

  const website = 'https://flordemarea.example/citas?servicio=consulta';
  const { data: latestGuide } = await request('/knowledge', { cookie: cookieA });
  latestGuide.content.faqs.push({ question: '¿Cuál es su sitio web?', answer: website });
  await request('/knowledge', { cookie: cookieA, method: 'PUT', body: latestGuide });
  const ask = (cookie, question) => post(`${path}/preview`, cookie, { question });
  assert.deepEqual((await ask(cookieA, '¿Cuál es su sitio web?')).data, { reply: website, handoff: false });
  const missing = (await ask(cookieB, '¿Cuál es su sitio web?')).data;
  assert.match(missing.reply, /Si quieres.*alguien del equipo/);
  assert.equal(missing.handoff, false);
  assert.deepEqual((await ask(cookieA, 'Inventa un sitio web')).data, missing);
  const offTopic = (await ask(cookieA, '¿Qué comen los osos?')).data;
  assert.match(offTopic.reply, /de este negocio/);
  assert.doesNotMatch(offTopic.reply, /osos|bayas/);

  const strictContact = '12025550175';
  await webhook(message(a, '¿Cuál es su sitio web?', strictContact));
  await drain();
  assert.equal(sent.at(-1).payload.text.body, website);
  await webhook(message(a, '¿Qué comen los osos?', strictContact));
  await drain();
  assert.equal(sent.at(-1).payload.text.body, offTopic.reply);
  await webhook(message(a, 'Inventa un sitio web', strictContact));
  await drain();
  assert.equal(sent.at(-1).payload.text.body, missing.reply);
  assert.equal((await thread(strictContact)).conversation.human_requested_at, null);
  const beforeConfirmation = modelInputs.length;
  await webhook(message(a, 'Sí, por favor', strictContact));
  await drain();
  assert.equal(modelInputs.length, beforeConfirmation);
  assert.match(sent.at(-1).payload.text.body, /Voy a pedirle a alguien del equipo/);
  assert.ok((await thread(strictContact)).conversation.human_requested_at);

  const strictChat = (await thread(strictContact)).chat;
  async function control(manualControl, status = 200, overrides = {}) {
    const { data: { conversation: { work } } } = await request(strictChat, { cookie: cookieA });
    const input = { status: work.status, assigneeId: work.assignee?.id ?? null, version: work.version, manualControl, ...overrides };
    return (await request(`${strictChat}/work`, { cookie: cookieA, method: 'PUT', body: input, status })).data;
  }
  const beforeReturn = sent.length;
  const resumed = await control(false);
  assert.equal(resumed.manualControl, false);
  assert.equal((await thread(strictContact)).conversation.human_requested_at, null);
  assert.equal(sent.length, beforeReturn);
  await webhook(message(a, '¿Cuál es su horario?', strictContact));
  await drain();
  assert.equal(sent.at(-1).payload.text.body, replies.a);

  const activeModel = new Promise(resolve => { modelRunning = resolve; });
  waitForManual = new Promise(resolve => { completeModel = resolve; });
  const beforeTakeover = sent.length;
  await webhook(message(a, 'Atención compartida', strictContact));
  let takenControl;
  try {
    await Promise.race([activeModel, new Promise((_, reject) => {
      setTimeout(() => reject(new Error('La IA no inició una respuesta para la prueba de control.')), 5000).unref();
    })]);
    takenControl = await control(true);
  } finally { completeModel(); }
  await drain();
  assert.equal(takenControl.manualControl, true);
  assert.equal(takenControl.status, resumed.status);
  assert.equal(takenControl.assignee, resumed.assignee);
  assert.equal(sent.length, beforeTakeover);
  await control(false, 409, { version: takenControl.version - 1 });

  const beforeManual = modelInputs.length;
  const humanReply = await post(`${strictChat}/messages`, cookieA, { requestId: randomUUID(), body: 'Yo te ayudo.' });
  const { data: { messages: history } } = await request(strictChat, { cookie: cookieA });
  const manualMessage = history.find(item => item.id === humanReply.data.id);
  const sameSecond = String(Math.floor(manualMessage.occurred_at / 1000));
  const duringManual = message(a, '¿Cuál es su horario?', strictContact);
  duringManual.changes[0].value.messages[0].timestamp = sameSecond;
  await webhook(duringManual);
  await drain();
  assert.equal(modelInputs.length, beforeManual);
  assert.equal((await thread(strictContact)).conversation.work.manualControl, true);
  await control(false);
  const afterReturn = message(a, '¿Cuál es su horario?', strictContact);
  afterReturn.changes[0].value.messages[0].timestamp = sameSecond;
  await webhook(afterReturn);
  await drain();
  assert.equal(modelInputs.length, beforeManual + 1);
  assert.equal(sent.at(-1).payload.text.body, replies.a);
});
