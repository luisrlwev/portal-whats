import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { loadConfig } from '../src/server/config.ts';
import { createPortal } from '../src/server/portal.ts';
import { startupDiagnostic } from '../src/server/startup-error.ts';
import { originalPortalOrigin, siteOrigin } from '../src/site.ts';

test('producción arranca sin variables por negocio y el diagnóstico protege las credenciales', () => {
  const stage = 'Inicio del servicio de acceso';
  const env = {
    VERCEL: '1', PORTAL_ORIGIN: 'https://portal.example',
    DATABASE_URL_POOLED: 'postgres://fixture:private-value@db.example/postgres',
  };
  const config = loadConfig({ env });
  assert.deepEqual(config.businesses, []);
  assert.equal(new URL(config.database.url).searchParams.get('sslmode'), 'verify-full');
  assert.deepEqual(loadConfig({ env: { ...env, BUSINESS_A_EMAIL: 'anterior@example.com', BUSINESS_B_ACCESS_TOKEN: 'legacy-fixture' } }), config);
  assert.throws(() => loadConfig({ env: { ...env, PORTAL_ORIGIN: '' } }), error => startupDiagnostic(error, stage) === `${stage}. Falta PORTAL_ORIGIN.`);
  assert.equal(loadConfig({ demo: true, env: {} }).businesses.length, 3);

  const driverError = new Error(`Cannot connect to ${env.DATABASE_URL_POOLED}`);
  assert.equal(startupDiagnostic(driverError, 'Conexión a PostgreSQL'), 'Conexión a PostgreSQL. Error sin código.');
  assert.equal(startupDiagnostic(Object.assign(driverError, { code: '28P01' }), 'Conexión a PostgreSQL'), 'Conexión a PostgreSQL [28P01]');
});

test('el acceso admite el dominio comercial en producción y exige que coincida con el host de la solicitud', async t => {
  const config = loadConfig({ demo: true, env: {} });
  const portal = await createPortal({ ...config, origin: originalPortalOrigin, demo: false, database: { kind: 'sqlite', path: ':memory:' } });
  const server = createServer((req, res) => {
    req.headers.host = req.headers['x-test-host'];
    return portal.handle(req, res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await once(server, 'close'); await portal.close(); });

  const { email, password } = config.businesses[0];
  const submit = (origin, host) => fetch(`http://127.0.0.1:${server.address().port}/api/login`, {
    method: 'POST', headers: { origin, 'x-test-host': host, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  assert.equal((await submit(siteOrigin, 'otro.example')).status, 403);
  assert.equal((await submit('https://otro.example', 'citasporwhats.com')).status, 403);
  const response = await submit(siteOrigin, 'citasporwhats.com');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict; Secure/);
});

test('el login limita los intentos por cuenta y recupera el acceso al vencer el plazo', async t => {
  const settings = { ...loadConfig({ demo: true, env: {} }), demo: false, database: { kind: 'sqlite', path: ':memory:' } };
  const portal = await createPortal(settings);
  const server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await once(server, 'close'); await portal.close(); });

  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const [first, second] = settings.businesses;
  const url = 'http://127.0.0.1:' + server.address().port + '/api/';
  const headers = { origin: settings.origin, 'content-type': 'application/json' };
  const login = (email, password) => fetch(url + 'login', {
    method: 'POST', headers, body: JSON.stringify({ email, password }),
  });
  const invalid = 'contraseña de prueba incorrecta';

  for (let attempt = 0; attempt < 9; attempt++) {
    const reply = await login(first.email, invalid);
    assert.equal(reply.status, 401);
    await reply.text();
  }
  const success = await login(first.email, first.password);
  assert.equal(success.status, 200);
  await success.text();

  for (let attempt = 0; attempt < 10; attempt++) {
    const email = attempt % 2 ? first.email : first.email.toUpperCase();
    const reply = await login(email, invalid);
    assert.equal(reply.status, 401);
    await reply.text();
  }
  const limited = await login(first.email, first.password);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '300');
  await limited.text();

  const anotherAccount = await login(second.email, second.password);
  assert.equal(anotherAccount.status, 200);
  await anotherAccount.text();

  now += 5 * 60_000;
  const restored = await login(first.email, first.password);
  assert.equal(restored.status, 200);
  const cookie = restored.headers.get('set-cookie').split(';')[0];
  await restored.text();
  const session = await fetch(url + 'session', { headers: { cookie } });
  assert.equal((await session.json()).email, first.email);
  const logout = await fetch(url + 'logout', { method: 'POST', headers: { ...headers, cookie } });
  assert.equal(logout.status, 200);
  await logout.text();
  const ended = await fetch(url + 'session', { headers: { cookie } });
  assert.equal(ended.status, 401);
  await ended.text();
});

test('dos negocios completan atención manual y mantienen separados la conexión, el historial y la guía', async t => {
  const origin = 'https://portal.example';
  const appSecret = 'test-only-secret';
  const verifyToken = 'test-only-webhook-verification-token';
  const businesses = [
    { id: 'a', name: 'Negocio A', email: 'a@piloto.example', password: 'demo-pass-A-123456', displayPhone: '+1 202 555 0101', wabaId: '101', phoneId: '201', token: 'fixture-A' },
    { id: 'b', name: 'Negocio B', email: 'b@piloto.example', password: 'demo-pass-B-123456', displayPhone: '+1 202 555 0102', wabaId: '102', phoneId: '202', token: 'fixture-B' },
  ];
  const sent = [];
  let nextFailure;
  const database = process.env.PORTAL_TEST_DATABASE_URL ? { kind: 'postgres', url: process.env.PORTAL_TEST_DATABASE_URL } : { kind: 'sqlite', path: ':memory:' };
  const config = { demo: false, origin, meta: { appSecret, verifyToken, graphVersion: 'v27.0' }, port: 8787, businesses, database };
  const options = {
    async fetcher(url, options) {
      sent.push({ url, token: options.headers.authorization, body: JSON.parse(options.body) });
      if (nextFailure === 'timeout') {
        nextFailure = null;
        throw new Error('Tiempo agotado');
      }
      return Response.json({ messages: [{ id: `fixture-out-${sent.length}` }] });
    },
  };
  let base;
  let running;
  async function start(settings) {
    const portal = await createPortal(settings, options);
    const server = createServer(portal.handle);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${server.address().port}`;
    running = { server, portal };
  }
  async function stop() {
    if (!running) return;
    const { server, portal } = running;
    running = undefined;
    server.close();
    await once(server, 'close');
    await portal.close();
  }
  t.after(stop);

  async function request(path, { method = 'GET', input, cookie, headers = {}, status = 200 } = {}) {
    const response = await fetch(`${base}${path}`, { method, headers: { origin, ...(cookie && { cookie }),
      ...(input !== undefined && { 'content-type': 'application/json' }), ...headers }, body: input === undefined ? undefined : JSON.stringify(input) });
    const payload = (response.headers.get('content-type') ?? '').includes('json') ? await response.json() : await response.text();
    assert.equal(response.status, status, JSON.stringify(payload));
    return { payload, cookie: response.headers.get('set-cookie') };
  }

  if (database.kind === 'postgres') {
    await start({ ...config, meta: undefined, businesses: businesses.map(business => ({
      ...business, token: undefined, wabaId: '', phoneId: '', displayPhone: '',
    })) });
    for (const business of businesses) {
      const login = await request('/api/login', { method: 'POST', input: { email: business.email, password: business.password } });
      const cookie = login.cookie.split(';')[0];
      assert.equal((await request('/api/session', { cookie })).payload.connected, false);
      assert.equal((await request('/api/conversations', { cookie })).payload.conversations.length, 0);
    }
    await request('/api/whatsapp/webhook', { status: 503 });
    await stop();
  }
  await start(config);

  const challenge = await request(`/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=hello`);
  assert.equal(challenge.payload, 'hello');
  await request('/api/conversations', { status: 401 });
  const cookies = [];
  for (const business of businesses) {
    const { cookie } = await request('/api/login', { method: 'POST', input: { email: business.email, password: business.password } });
    assert.match(cookie, /HttpOnly; SameSite=Strict; Secure/);
    cookies.push(cookie.split(';')[0]);
    assert.deepEqual((await request('/api/session', { cookie: cookies.at(-1) })).payload,
      { name: business.name, email: business.email, displayPhone: business.displayPhone, demo: false, connected: true, businessRole: 'owner' });
  }

  const entry = (business, messages, statuses = []) => ({ id: business.wabaId, changes: [{ field: 'messages', value: {
    metadata: { phone_number_id: business.phoneId }, contacts: [{ wa_id: '12025550150', profile: { name: 'Mariana' } }], messages, statuses,
  } }] });
  const inbound = (body, id = randomUUID(), timestamp = Math.floor(Date.now() / 1000) - 5) =>
    ({ from: '12025550150', id, type: 'text', timestamp: String(timestamp), text: { body } });
  async function webhook(entry, status = 200, secret = appSecret) {
    const input = { object: 'whatsapp_business_account', entry };
    const signature = `sha256=${createHmac('sha256', secret).update(JSON.stringify(input)).digest('hex')}`;
    await request('/api/whatsapp/webhook', { method: 'POST', input, status, headers: { 'x-hub-signature-256': signature } });
  }
  await webhook([entry(businesses[0], [inbound('Mensaje con firma incorrecta')])], 403, 'secret-incorrecto');
  const incoming = [entry(businesses[0], [inbound('Quiero hablar con una persona')]), entry(businesses[1], [inbound('Mensaje de B')]),
    entry({ ...businesses[0], phoneId: businesses[1].phoneId }, [inbound('Combinación sin conexión')])];
  await webhook(incoming);
  await webhook(incoming);
  assert.equal(sent.length, 0);

  const [cookieA, cookieB] = cookies;
  const [inboxA, inboxB] = await Promise.all(cookies.map(async cookie => (await request('/api/conversations', { cookie })).payload));
  assert.equal(inboxA.humanPending, 1);
  assert.equal(inboxB.humanPending, 0);
  assert.equal(inboxA.conversations.length, 1);
  assert.equal(inboxB.conversations.length, 1);
  const [chatA, chatB] = [inboxA, inboxB].map(inbox => `/api/conversations/${inbox.conversations[0].id}`);
  assert.notEqual(chatA, chatB);
  assert.equal((await request(chatA, { cookie: cookieA })).payload.messages.length, 1);
  assert.equal((await request(chatB, { cookie: cookieB })).payload.messages[0].body, 'Mensaje de B');
  await request(chatB, { cookie: cookieA, status: 404 });
  await request(chatA, { cookie: cookieB, status: 404 });
  await request(`${chatB}/messages`, { cookie: cookieA, method: 'POST', status: 404, input: { requestId: randomUUID(), body: 'Hola' } });

  const names = ['Consultorio Rivera', 'Restaurante La Esquina'];
  for (const [index, cookie] of cookies.entries()) {
    const initial = (await request('/api/knowledge', { cookie })).payload;
    assert.equal(initial.content.businessName, businesses[index].name);
    const input = { ...initial, content: { ...initial.content, businessName: ` ${names[index]} `, services: `Guía ${index}`,
      faqs: [{ question: '¿Qué ofrecen?', answer: `Respuesta ${index}` }] } };
    await request('/api/knowledge', { cookie, method: 'PUT', input: { ...input, content: { ...input.content, businessName: '   ' } }, status: 400 });
    await request('/api/knowledge', { cookie, method: 'PUT', input });
    await request('/api/knowledge', { cookie, method: 'PUT', input, status: 409 });
  }
  const guideA = (await request('/api/knowledge', { cookie: cookieA })).payload;
  const guideB = (await request('/api/knowledge', { cookie: cookieB })).payload;
  assert.equal(guideA.content.services, 'Guía 0');
  assert.equal(guideA.content.businessName, names[0]);
  assert.equal(guideB.content.faqs[0].answer, 'Respuesta 1');
  assert.equal(guideB.content.businessName, names[1]);
  const { businessName: savedName, ...legacyGuide } = guideA.content;
  const legacySave = (await request('/api/knowledge', { cookie: cookieA, method: 'PUT', input: { version: guideA.version, content: legacyGuide } })).payload;
  assert.equal(legacySave.content.businessName, savedName);

  const reply = { requestId: randomUUID(), body: 'Respuesta manual' };
  const first = (await request(`${chatA}/messages`, { cookie: cookieA, method: 'POST', input: reply })).payload;
  assert.equal(first.status, 'accepted');
  assert.deepEqual((await request(`${chatA}/messages`, { cookie: cookieA, method: 'POST', input: reply })).payload, first);
  assert.equal((await request('/api/conversations?pending=1', { cookie: cookieA })).payload.humanPending, 0);
  nextFailure = 'timeout';
  const second = (await request(`${chatB}/messages`, { cookie: cookieB, method: 'POST', input: reply })).payload;
  assert.equal(second.status, 'unknown');
  assert.equal(sent.length, 2);
  for (const [index, message] of sent.entries()) {
    assert.equal(message.body.to, '12025550150');
    assert.match(message.url, new RegExp(`/${businesses[index].phoneId}/messages$`));
    assert.equal(message.token, `Bearer ${businesses[index].token}`);
  }

  const status = { id: 'fixture-out-2', biz_opaque_callback_data: second.id, status: 'read' };
  await webhook([entry(businesses[0], [], [status])]);
  assert.equal((await request(chatB, { cookie: cookieB })).payload.messages.at(-1).status, 'unknown');
  await webhook([entry(businesses[1], [], [status, { ...status, status: 'delivered' }])]);
  assert.equal((await request(chatB, { cookie: cookieB })).payload.messages.at(-1).status, 'read');

  const expired = { ...inbound('Mensaje anterior', randomUUID(), Math.floor(Date.now() / 1000) - 90_000), from: '12025550152' };
  await webhook([entry(businesses[0], [expired])]);
  const expiredId = (await request('/api/conversations', { cookie: cookieA })).payload.conversations.find(row => row.contact === expired.from).id;
  await request(`/api/conversations/${expiredId}/messages`, { cookie: cookieA, method: 'POST', input: reply, status: 409 });

  const usernameEvent = { ...inbound('Hola desde un nombre de usuario'), from: undefined, from_user_id: 'MX.123456789' };
  const usernameEntry = entry(businesses[0], [usernameEvent]);
  usernameEntry.changes[0].value.contacts = [{ user_id: usernameEvent.from_user_id, profile: { username: 'cliente', name: 'Cliente' } }];
  await webhook([usernameEntry]);
  const usernameChat = (await request('/api/conversations', { cookie: cookieA })).payload.conversations.find(row => row.contact_username === 'cliente');
  assert.equal(usernameChat.contact_phone, null);
  await request(`/api/conversations/${usernameChat.id}/messages`, { cookie: cookieA, method: 'POST', input: reply });
  assert.equal(sent.at(-1).body.recipient, usernameEvent.from_user_id);
  assert.equal(sent.at(-1).body.to, undefined);
  await request('/api/logout', { cookie: cookieA, method: 'POST', input: {} });
  await request('/api/knowledge', { cookie: cookieA, status: 401 });
  await request('/api/knowledge', { cookie: cookieB });
  if (database.kind === 'postgres') {
    await stop();
    await start(config);
    const persisted = (await request('/api/knowledge', { cookie: cookieB })).payload.content;
    assert.equal(persisted.services, 'Guía 1');
    assert.equal(persisted.businessName, names[1]);
    assert.equal((await request(chatB, { cookie: cookieB })).payload.messages.at(-1).status, 'read');
    await request(chatA, { cookie: cookieB, status: 404 });
  }

  const collaborator = { email: 'colaborador@example.com', password: 'respuesta-manual-del-equipo' };
  const invite = (await request('/api/team/invitations', { cookie: cookieB, method: 'POST', input: { email: collaborator.email }, status: 201 })).payload;
  await request('/api/invitations/accept', { method: 'POST', input: { token: new URL(invite.url).hash.slice(1), password: collaborator.password } });
  const login = await request('/api/login', { method: 'POST', input: collaborator });
  const helper = login.cookie.split(';')[0];
  assert.equal((await request('/api/session', { cookie: helper })).payload.businessRole, 'collaborator');
  await request('/api/team/businesses', { cookie: helper, status: 403 });
  await request(chatA, { cookie: helper, status: 404 });
  await request(`${chatA}/messages`, { cookie: helper, method: 'POST', input: reply, status: 404 });
  assert.equal((await request(`${chatB}/messages`, { cookie: helper, method: 'POST', input: { ...reply, requestId: randomUUID() } })).payload.status, 'accepted');
  assert.equal(sent.at(-1).token, `Bearer ${businesses[1].token}`);

  const before = (await request('/api/knowledge', { cookie: helper })).payload;
  await request('/api/knowledge', { cookie: helper, method: 'PUT', input: before, status: 403 });
  const faq = { question: '¿Atienden los sábados?', answer: 'Hasta las 2 p. m.' };
  const input = { version: before.version, ...faq };
  const saved = (await request('/api/knowledge/faqs', { cookie: helper, method: 'POST', input, status: 201 })).payload;
  assert.deepEqual(saved.content, { ...before.content, faqs: [...before.content.faqs, faq] });
  await request('/api/knowledge/faqs', { cookie: helper, method: 'POST', input, status: 409 });
  assert.deepEqual((await request('/api/knowledge', { cookie: cookieB })).payload, saved);
});
