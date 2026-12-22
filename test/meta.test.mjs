import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TOTP } from 'otpauth';
import { decryptToken } from '../src/server/meta.ts';
import { createPortal } from '../src/server/portal.ts';
import { openStore } from '../src/server/store.ts';

test('Embedded Signup vincula y reconecta números aislados, conserva el historial y avisa del vencimiento', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'portal-meta-test-'));
  const path = join(folder, 'portal.sqlite');
  const password = 'contrasena-de-prueba-whatsapp';
  const origin = 'https://portal.example';
  const meta = { graphVersion: 'v27.0', appSecret: 'fixture-meta-secret', verifyToken: 'fixture-para-verificar-webhook',
    signup: { appId: '123', configurationId: '456', tokenKey: randomBytes(32) } };
  const database = process.env.PORTAL_META_TEST_DATABASE_URL
    ? { kind: 'postgres', url: process.env.PORTAL_META_TEST_DATABASE_URL } : { kind: 'sqlite', path };
  const config = { origin, database, meta, port: 8787, businesses: [], demo: false, adminMfaKey: randomBytes(32) };
  const accounts = [{ email: 'duena-a@example.com', phoneId: '201', wabaId: '101', auth: 'business-token-a', number: '+52 5511111111' },
    { email: 'dueno-b@example.com', phoneId: '202', wabaId: '102', auth: 'business-token-b', number: '+52 5522222222' }];
  const store = await openStore(config);
  let portal, server;
  t.after(async () => {
    if (server) { server.close(); await once(server, 'close'); }
    await portal?.close();
    await store.close();
    await Promise.all(['', '-wal', '-shm'].map(suffix => rm(path + suffix, { force: true })));
    await rmdir(folder);
  });
  for (const [index, account] of accounts.entries()) {
    const { token } = await store.accounts.createBusiness(`Negocio ${index + 1}`, account.email);
    assert.equal(await store.accounts.activate(token, password), true);
  }
  const businessA = (await store.accounts.authenticate(accounts[0].email, password)).business_id;
  const helperInvite = await store.accounts.inviteMember(businessA, 'equipo@example.com');
  assert.equal(await store.accounts.activate(helperInvite.token, password), true);
  const adminInvite = await store.accounts.bootstrapAdmin('admin@example.com');
  assert.equal(await store.accounts.activate(adminInvite.token, password), true);
  const authenticator = new TOTP({ secret: await store.accounts.configureAdminMfa('admin@example.com') });

  let canSubscribe = false;
  let exchangeCount = 0;
  const sends = [];
  const renewedToken = 'business-token-renewed-a';
  const now = Math.floor(Date.now() / 1_000);
  const day = 24 * 60 * 60;
  const firstExpiry = now + 8 * day;
  const renewedExpiry = now + 60 * day;
  portal = await createPortal(config, { async fetcher(url, options) {
    const endpoint = new URL(url);
    const graphPath = endpoint.pathname.replace('/v27.0/', '');
    if (graphPath === 'oauth/access_token') {
      exchangeCount++;
      assert.equal(endpoint.searchParams.get('client_id'), meta.signup.appId);
      assert.equal(endpoint.searchParams.get('client_secret'), meta.appSecret);
      const code = endpoint.searchParams.get('code');
      if (code === 'renew-business-a') return Response.json({ access_token: renewedToken });
      const account = accounts[code === 'for-business-b' ? 1 : 0];
      return Response.json({ access_token: account.auth });
    }
    if (graphPath === 'debug_token') {
      assert.equal(options.headers.authorization, `Bearer ${meta.signup.appId}|${meta.appSecret}`);
      const token = endpoint.searchParams.get('input_token');
      assert.ok([accounts[0].auth, accounts[1].auth, renewedToken].includes(token));
      return Response.json({ data: {
        app_id: meta.signup.appId, is_valid: true,
        expires_at: token === accounts[1].auth ? 0 : renewedExpiry,
        data_access_expires_at: token === accounts[0].auth ? firstExpiry : 0,
      } });
    }
    const auth = options.headers.authorization.slice('Bearer '.length);
    const account = auth === renewedToken ? accounts[0] : accounts.find(item => item.auth === auth);
    assert.ok(account);
    if (graphPath === `${account.wabaId}/phone_numbers`) return Response.json({ data: [{ id: account.phoneId }] });
    if (graphPath === account.phoneId) return Response.json({ id: account.phoneId, display_phone_number: account.number, is_on_biz_app: true, platform_type: 'CLOUD_API' });
    if (graphPath === `${account.wabaId}/subscribed_apps`) {
      return canSubscribe ? Response.json({ success: true }) : Response.json({ error: { code: 200, message: 'Fixture privada' } }, { status: 403 });
    }
    assert.equal(graphPath, `${account.phoneId}/messages`);
    sends.push({ phone: account.phoneId, auth, body: JSON.parse(options.body) });
    return Response.json({ messages: [{ id: randomUUID() }] });
  } });
  server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function request(route, { cookie, body, status = 200, signature } = {}) {
    const response = await fetch(`${base}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { origin, ...(cookie && { cookie }), ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(signature && { 'x-hub-signature-256': signature }) }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  const login = async email => (await request('/login', { body: { email, password } })).cookie;
  const ownerA = await login(accounts[0].email);
  const ownerB = await login(accounts[1].email);
  const helper = await login('equipo@example.com');
  const { cookie: admin } = await request('/login', { body: { email: 'admin@example.com', password, code: authenticator.generate() } });
  const settings = '/whatsapp/connection';
  const start = async (cookie, reconnect = false) => (await request(`${settings}/start`, { cookie, body: { reconnect } })).data.attempt;
  const finish = (cookie, attempt, { wabaId, phoneId }, code, status = 200) => request(`${settings}/finish`, { cookie, body: { attempt, wabaId, phoneId, code }, status });
  await request(settings, { cookie: helper, status: 403 });
  await request(`${settings}/start`, { cookie: helper, body: {}, status: 403 });
  assert.deepEqual((await request(settings, { cookie: ownerA })).data.sdk, { appId: '123', configurationId: '456', graphVersion: 'v27.0' });
  const attemptA = await start(ownerA);
  await finish(ownerB, attemptA, accounts[0], 'for-business-a', 409);
  assert.equal(exchangeCount, 0);
  const rejected = await finish(ownerA, attemptA, accounts[0], 'for-business-a', 502);
  assert.match(rejected.data.error, /Código de Meta 200/);
  const pending = (await request(settings, { cookie: ownerA })).data;
  assert.equal(pending.status, 'expiring');
  assert.equal(pending.subscribed, false);
  assert.equal((await request('/session', { cookie: ownerA })).data.connected, false);
  await finish(ownerA, attemptA, accounts[0], 'for-business-a', 409);
  canSubscribe = true;
  await request(`${settings}/retry`, { cookie: ownerA, body: {} });
  assert.equal((await request('/session', { cookie: ownerA })).data.connected, true);
  const saved = await store.whatsappConnections.read(businessA);
  assert.ok(!saved.encryptedToken.includes(accounts[0].auth));
  assert.equal(decryptToken(saved.encryptedToken, meta.signup.tokenKey, saved), accounts[0].auth);
  assert.throws(() => decryptToken(saved.encryptedToken, meta.signup.tokenKey, { ...saved, businessId: 'otro-negocio' }));

  await finish(ownerB, await start(ownerB), accounts[0], 'for-business-a', 409);
  await finish(ownerB, await start(ownerB), { ...accounts[1], phoneId: accounts[0].phoneId }, 'for-business-b', 422);
  await finish(ownerB, await start(ownerB), accounts[1], 'for-business-b');
  assert.equal((await request('/session', { cookie: ownerB })).data.displayPhone, accounts[1].number);
  await request('/admin/businesses', { cookie: ownerA, status: 403 });
  await request(`${settings}/start`, { cookie: admin, body: { reconnect: true }, status: 403 });
  const listed = (await request('/admin/businesses', { cookie: admin })).data;
  assert.deepEqual(listed.map(item => [item.whatsapp.status, item.whatsapp.expiresAt]), [['expiring', firstExpiry * 1_000], ['connected', 0]]);
  assert.ok(!JSON.stringify(listed).includes('business-token'));

  function webhook(entry, signature, status = 200) {
    const body = { object: 'whatsapp_business_account', entry };
    return request('/whatsapp/webhook', { body, status,
      signature: signature ?? `sha256=${createHmac('sha256', meta.appSecret).update(JSON.stringify(body)).digest('hex')}` });
  }
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const contact = '16505551234';
  const event = (body, parts = {}) => ({ id: randomUUID(), from: contact, timestamp, type: 'text', text: { body }, ...parts });
  const change = (account, field, messageData) => ({ id: account.wabaId, changes: [{ field, value: {
    metadata: { phone_number_id: account.phoneId }, ...messageData,
  } }] });
  const [a, b] = accounts;
  const echo = change(a, 'smb_message_echoes', { message_echoes: [event('Respuesta desde el celular', { from: '525511111111', to: contact })] });
  await webhook([echo], 'sha256=denied', 403);
  await webhook([echo]);
  await webhook([echo]);
  const { data: inbox } = await request('/conversations', { cookie: ownerA });
  const chat = `/conversations/${inbox.conversations[0].id}`;
  const firstThread = (await request(chat, { cookie: ownerA })).data;
  assert.equal(firstThread.canReply, false);
  assert.deepEqual(firstThread.messages.map(message => [message.direction, message.body]), [['out', 'Respuesta desde el celular']]);
  await request(chat, { cookie: ownerB, status: 404 });
  await webhook([change(a, 'messages', { messages: [event('Hola negocio A')] }), change(b, 'messages', { messages: [event('Hola negocio B')] })]);
  await request(`${chat}/messages`, { cookie: helper, body: { requestId: randomUUID(), body: 'Respuesta desde el portal' } });
  assert.equal(sends[0].phone, a.phoneId);
  assert.equal((await request('/conversations', { cookie: ownerB })).data.conversations[0].preview, 'Hola negocio B');

  const beforeReconnect = (await request(chat, { cookie: ownerA })).data;
  await store.run('UPDATE @whatsapp_connections SET token_expires_at = NULL, token_check_after = 0 WHERE business_id = ?', businessA);
  const backfilled = (await request(settings, { cookie: ownerA })).data;
  assert.equal(backfilled.status, 'expiring');
  assert.equal(backfilled.expiresAt, firstExpiry * 1_000);
  assert.ok(backfilled.lastMessageAt > 0);
  await request(`${settings}/start`, { cookie: ownerA, body: {}, status: 409 });
  await request(`${settings}/start`, { cookie: helper, body: { reconnect: true }, status: 403 });
  const wrong = await start(ownerA, true);
  const exchangesBeforeWrongNumber = exchangeCount;
  await finish(ownerB, wrong, accounts[0], 'renew-business-a', 409);
  await finish(ownerA, wrong, accounts[1], 'renew-business-a', 409);
  assert.equal(exchangeCount, exchangesBeforeWrongNumber);

  canSubscribe = false;
  await finish(ownerA, await start(ownerA, true), accounts[0], 'renew-business-a', 502);
  assert.equal((await store.whatsappConnections.read(businessA)).encryptedToken, saved.encryptedToken);
  assert.equal((await request('/session', { cookie: ownerA })).data.connected, true);
  canSubscribe = true;
  await store.run('UPDATE @whatsapp_connections SET token_expires_at = ? WHERE business_id = ?', (now - 1) * 1_000, businessA);
  assert.equal((await request(settings, { cookie: ownerA })).data.status, 'expired');
  await request(`${chat}/messages`, { cookie: helper, body: { requestId: randomUUID(), body: 'Token vencido' }, status: 409 });
  const renewed = (await finish(ownerA, await start(ownerA, true), accounts[0], 'renew-business-a')).data;
  assert.equal(renewed.status, 'connected');
  assert.equal(renewed.expiresAt, renewedExpiry * 1_000);
  assert.deepEqual((await request(chat, { cookie: ownerA })).data.messages, beforeReconnect.messages);
  await request(`${chat}/messages`, { cookie: helper, body: { requestId: randomUUID(), body: 'Respuesta con la nueva autorización' } });
  assert.equal(sends[1].auth, renewedToken);

  const offboard = time => ({ id: a.wabaId, time, changes: [{ field: 'account_update', value: { event: 'PARTNER_REMOVED' } }] });
  await webhook([offboard(now - 3600)]);
  assert.equal((await request(settings, { cookie: ownerA })).data.status, 'connected');
  const revocation = offboard(Math.floor(Date.now() / 1000));
  await webhook([revocation]);
  assert.equal((await request(settings, { cookie: ownerA })).data.status, 'reauthorize');
  const previousMessages = (await request(chat, { cookie: ownerA })).data.messages;
  await webhook([change(a, 'messages', { messages: [event('Ignorar después de la revocación')] })]);
  assert.deepEqual((await request(chat, { cookie: ownerA })).data.messages, previousMessages);
  await finish(ownerA, await start(ownerA, true), accounts[0], 'renew-business-a');
  await webhook([revocation]);
  assert.equal((await request(settings, { cookie: ownerA })).data.status, 'connected');
  assert.deepEqual((await request(chat, { cookie: ownerA })).data.messages, previousMessages);
  assert.equal((await request(settings, { cookie: ownerB })).data.status, 'connected');
});
