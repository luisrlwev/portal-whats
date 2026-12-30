import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import webPush from 'web-push';
import { createPortal } from '../src/server/portal.ts';

test('avisa al dueño al entrar en Piden atención, respeta su dispositivo y elimina suscripciones vencidas', async t => {
  const origin = 'https://portal.example';
  const password = 'contrasena-de-prueba-push';
  const appSecret = 'fixture-meta-push';
  const businesses = ['a', 'b'].map((id, index) => ({
    id, name: `Negocio ${id}`, email: `${id}@example.com`, password, wabaId: `100${index}`, phoneId: `200${index}`,
    displayPhone: `+1 555 000 000${index + 1}`, token: `meta-fixture-${id}`,
  }));
  const pushes = [];
  const gone = new Set();
  const background = [];
  const portal = await createPortal({
    origin, port: 8787, database: { kind: 'sqlite', path: ':memory:' }, businesses, demo: false,
    meta: { appSecret, graphVersion: 'v27.0', verifyToken: 'fixture-verify' }, ai: { apiKey: 'fixture', model: 'fixture' },
    attentionPush: { ...webPush.generateVAPIDKeys(), subject: origin },
  }, {
    defer: work => background.push(work),
    async fetcher(url) {
      if (url === 'https://api.openai.com/v1/responses') {
        return Response.json({ status: 'completed', output: [{ type: 'message', content: [
          { type: 'output_text', text: '{"action":"missing_information","sourceKeys":[]}' },
        ] }] });
      }
      return Response.json({ messages: [{ id: randomUUID() }] });
    },
    async sendPush(_keys, subscription) {
      pushes.push(subscription.endpoint);
      if (gone.has(subscription.endpoint)) throw { statusCode: 410 };
    },
  });
  const server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const drain = async () => { while (background.length) await Promise.all(background.splice(0)); };
  t.after(async () => {
    await drain();
    await new Promise(resolve => server.close(resolve));
    await portal.close();
  });

  async function request(path, { cookie, method = 'GET', body, status = 200, headers } = {}) {
    const response = await fetch(base + path, { method, headers: { origin, ...(cookie && { cookie }), ...headers,
      ...(body !== undefined && { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = async email => (await request('/login', { method: 'POST', body: { email, password } })).cookie;
  const [a, b] = businesses;
  const ownerA = await login(a.email);
  const ownerB = await login(b.email);
  const path = '/account/attention-push';
  const endpointA = 'https://fcm.googleapis.com/fcm/send/owner-a';
  const endpointB = 'https://web.push.apple.com/owner-b';
  const subscription = endpoint => ({ endpoint, keys: { p256dh: webPush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') } });
  const save = (cookie, endpoint, status = 200) => request(path, { cookie, method: 'PUT', body: subscription(endpoint), status });
  const action = (cookie, action, endpoint) => request(path, { cookie, method: 'POST', body: { action, endpoint } });
  assert.deepEqual(Object.keys((await request(path, { cookie: ownerA })).data), ['publicKey']);
  await save(ownerA, 'https://fcm.googleapis.com.example.test/token', 400);
  await save(ownerA, 'https://127.0.0.1/token', 400);
  await save(ownerA, endpointA);
  await save(ownerA, endpointA);
  await save(ownerB, endpointB);
  assert.deepEqual((await action(ownerB, 'status', endpointA)).data, { active: false });
  await action(ownerB, 'disable', endpointA);
  assert.deepEqual((await action(ownerA, 'status', endpointA)).data, { active: true });

  const invited = (await request('/team/invitations', { cookie: ownerA, method: 'POST', body: { email: 'miembro@example.com' }, status: 201 })).data;
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(invited.url).hash.slice(1), password } });
  await save(await login('miembro@example.com'), endpointA, 403);

  async function incoming(business, from, text) {
    const body = { object: 'whatsapp_business_account', entry: [{ id: business.wabaId, changes: [{ field: 'messages', value: {
      metadata: { phone_number_id: business.phoneId },
      messages: [{ id: randomUUID(), from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
    } }] }] };
    const signature = 'sha256=' + createHmac('sha256', appSecret).update(JSON.stringify(body)).digest('hex');
    await request('/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': signature } });
    await drain();
  }

  await request('/knowledge/assistant', { cookie: ownerA, method: 'PUT', body: { enabled: false } });
  const phone = '12025550101';
  await incoming(a, phone, 'ASESOR');
  await incoming(a, phone, 'Quiero hablar con una persona');
  assert.deepEqual(pushes, [endpointA]);
  const pending = (await request('/conversations?pending=1', { cookie: ownerA })).data.conversations;
  await request(`/conversations/${pending[0].id}/work`, { cookie: ownerA, method: 'PUT', body: {
    status: pending[0].work.status, assigneeId: null, version: pending[0].work.version, manualControl: false,
  } });
  await incoming(a, phone, 'ASESOR');
  assert.deepEqual(pushes, [endpointA, endpointA]);

  const newPhone = '12025550102';
  await incoming(b, newPhone, '¿Tienen cita por la tarde?');
  assert.equal(pushes.length, 2);
  await incoming(b, newPhone, 'Sí, por favor');
  assert.deepEqual(pushes, [endpointA, endpointA, endpointB]);
  assert.equal((await request('/conversations?pending=1', { cookie: ownerB })).data.conversations.length, 1);

  gone.add(endpointB);
  await incoming(b, '12025550103', 'ASESOR');
  assert.deepEqual((await action(ownerB, 'status', endpointB)).data, { active: false });
  await action(ownerA, 'disable', endpointA);
  await incoming(a, '12025550104', 'ASESOR');
  await incoming(b, '12025550105', 'ASESOR');
  assert.deepEqual(pushes, [endpointA, endpointA, endpointB, endpointB]);
});
