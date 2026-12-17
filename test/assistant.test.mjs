import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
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
  const config = { origin, database, businesses, demo: false, port: 8787,
    meta: { graphVersion: 'v27.0', appSecret, verifyToken: 'verificacion-de-prueba' },
    ai: { apiKey: 'openai-fixture', model: 'gpt-6.1-terra' } };
  const setup = await openStore(config);
  try {
    const invite = await setup.accounts.bootstrapAdmin('admin@example.com');
    assert.equal(await setup.accounts.activate(invite.token, password), true);
  } finally { await setup.close(); }
  const modelInputs = [];
  const sent = [];
  const background = [];
  let waitForManual;
  let modelRunning;
  const portal = await createPortal(config, { defer: work => background.push(work), async fetcher(url, options) {
    const payload = JSON.parse(options.body);
    if (url === 'https://api.openai.com/v1/responses') {
      assert.equal(options.headers.authorization, 'Bearer openai-fixture');
      assert.equal(payload.store, false);
      assert.equal(payload.text.format.strict, true);
      const input = JSON.parse(payload.input);
      modelInputs.push(input);
      if (input.question === 'Fallo del proveedor') return new Response(null, { status: 503 });
      if (input.question === 'Atención compartida') { modelRunning(); await waitForManual; }
      const handoff = input.question === 'Tema fuera de la guía';
      const reply = input.question === '¿Y el sábado?' && input.context[0]?.body === '¿Cuál es su horario?'
        ? 'El sábado atendemos de 10 a 2.' : input.guide.faqs[0].answer;
      const isMenu = input.question === '¿Me compartes el menú?';
      const attachmentKey = isMenu ? input.guide.faqs.find(faq => faq.archivo)?.archivo.clave ?? null : null;
      const answer = JSON.stringify({ reply: isMenu ? 'Aquí tienes nuestro menú.' : reply, handoff, attachmentKey });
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
  const admin = await login('admin@example.com');
  const replies = { a: 'Abrimos de 9 a 5.', b: 'Abrimos de 10 a 6.' };
  for (const [business, cookie] of [[a, cookieA], [b, cookieB]]) {
    const { data: guide } = await request('/knowledge', { cookie });
    guide.content.faqs = [{ question: '¿Cuál es su horario?', answer: replies[business.id] }];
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
  assert.equal(modelInputs.at(-1).guide.faqs[0].answer, replies.a);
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

  await webhook(message(a, 'Tema fuera de la guía', '12025550152'), message(a, 'Fallo del proveedor', '12025550153'));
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
  assert.deepEqual(usageA, { businessId: 'a', name: a.name, previewRequests: 2, automaticRequests: 4, inputTokens: 7000,
    cachedTokens: 2500, outputTokens: 375, estimatedNanoUsd: 7_062_500, unpricedRequests: 1 });
  assert.deepEqual(usageB, { businessId: 'b', name: b.name, previewRequests: 2, automaticRequests: 0, inputTokens: 2800,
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
  assert.deepEqual(modelInputs.at(-1).guide.faqs.at(-1).archivo, { clave: 2, nombre: attachment.name });
  assert.ok(!JSON.stringify(modelInputs.at(-1)).includes(attachment.id));
  assert.equal(preview.reply, `Aquí tienes nuestro menú.\n\n${origin}/api${filePath}`);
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
});
