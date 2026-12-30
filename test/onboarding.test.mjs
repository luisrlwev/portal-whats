import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { defaultAgenda } from '../src/agenda.ts';
import { createPortal } from '../src/server/portal.ts';
import { openStore } from '../src/server/store.ts';

test('el dueño retoma la configuración y la prueba verifica su WhatsApp y su cita', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'portal-onboarding-'));
  const databasePath = join(directory, 'portal.sqlite');
  const origin = 'https://portal.example';
  const appSecret = 'meta-onboarding-fixture';
  const password = 'contraseña-fixture-configuración';
  const businesses = ['a', 'b'].map((id, index) => ({
    id, name: `Negocio ${id}`, email: `${id}@example.com`, password,
    wabaId: `10${index}`, phoneId: `20${index}`, token: `fixture-${id}`, displayPhone: `+52 551111111${index}`,
  }));
  const config = {
    origin, businesses, port: 8787, demo: false,
    database: { kind: 'sqlite', path: databasePath },
    meta: { graphVersion: 'v27.0', appSecret, verifyToken: 'fixture-verify' },
    ai: { apiKey: 'openai-fixture', model: 'gpt-6.1-terra' },
  };
  const store = await openStore(config);
  const sends = [];
  let portal, server;
  t.after(async () => {
    if (server) { server.close(); await once(server, 'close'); }
    await portal?.close();
    await store.close();
    await Promise.all(['', '-wal', '-shm'].map(suffix => rm(databasePath + suffix, { force: true })));
    await rmdir(directory);
  });

  const newcomer = await store.accounts.createBusiness('Negocio nuevo', 'nuevo@example.com');
  const colleague = await store.accounts.inviteMember('a', 'equipo@example.com');
  for (const { token } of [newcomer, colleague]) assert.equal(await store.accounts.activate(token, password), true);

  portal = await createPortal(config, { async fetcher(url, options) {
    const body = JSON.parse(options.body);
    if (url === 'https://api.openai.com/v1/responses') {
      const input = JSON.parse(body.input);
      const services = input.guide.sources.find(source => source.label === 'Servicios, productos y enlaces');
      const output = input.agenda && input.question.includes('Referencia de prueba') ?
        { action: 'booking_offer', bookingDate: null, sourceKeys: [] } :
        { action: 'answer', sourceKeys: [services.key] };
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(output) }] }] });
    }
    const id = randomUUID();
    sends.push({ id, text: body.text.body });
    return Response.json({ messages: [{ id }] });
  } });
  server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  async function request(path, { cookie, method = 'GET', body, status = 200, signature } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { origin, ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }),
        ...(signature && { 'x-hub-signature-256': signature }) },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = async email => (await request('/login', { method: 'POST', body: { email, password } })).cookie;
  let owner = await login(businesses[0].email);
  const other = await login(businesses[1].email);
  const fresh = await login('nuevo@example.com');
  const member = await login('equipo@example.com');
  const read = async (cookie = owner) => (await request('/onboarding', { cookie })).data;
  const change = async (action, cookie = owner, status = 200) => (await request('/onboarding', { cookie, method: 'POST', body: { action }, status })).data;
  assert.equal((await request('/session', { cookie: fresh })).data.openOnboarding, true);
  assert.equal((await request('/session', { cookie: owner })).data.openOnboarding, undefined);
  assert.equal((await read(fresh)).reservations, null);
  assert.equal((await read(fresh)).agendaVisible, false);
  await request('/onboarding', { cookie: member, status: 403 });
  await change('later', member, 403);
  await change('disable-bookings', member, 403);
  await change('later', fresh);
  assert.equal((await request('/session', { cookie: fresh })).data.openOnboarding, undefined);
  await change('start-test', owner, 409);

  async function editGuide(services, cookie = owner) {
    const { data } = await request('/knowledge', { cookie });
    await request('/knowledge', { cookie, method: 'PUT', body: { ...data, content: { ...data.content, services } } });
  }
  const saveAgenda = (enabled, cookie = owner) => request('/agenda/settings', { cookie, method: 'PUT',
    body: { ...defaultAgenda, enabled, weekdays: [0, 1, 2, 3, 4, 5, 6] } });
  const preview = question => request('/knowledge/assistant/preview', { cookie: owner, method: 'POST', body: { question } });
  await editGuide('Consultas con cita.');
  await saveAgenda(true);
  assert.equal((await request('/session', { cookie: owner })).data.agendaVisible, true);
  await preview('Quiero hablar con una persona.');
  assert.equal((await read()).preview, false);
  await preview('¿Con qué servicios cuentan?');
  assert.equal((await read()).preview, true);
  await editGuide('Consultas y valoraciones con cita.');
  assert.equal((await read()).preview, false);
  await preview('¿Atienden con cita?');
  await request('/logout', { cookie: owner, method: 'POST', body: {} });
  owner = await login(businesses[0].email);
  const states = await Promise.all([read(), read(other)]);
  assert.deepEqual(states.map(({ knowledge, agenda, preview }) => [knowledge, agenda, preview]),
    [[true, true, true], [false, false, false]]);

  const { test: prepared } = await change('start-test');
  assert.equal((await change('start-test')).test.message, prepared.message);
  await change('finish', owner, 409);

  function webhook(business, payload) {
    const body = { object: 'whatsapp_business_account', entry: [{ id: business.wabaId, changes: [{
      field: 'messages', value: { ...payload, metadata: { phone_number_id: business.phoneId } },
    }] }] };
    const signature = `sha256=${createHmac('sha256', appSecret).update(JSON.stringify(body)).digest('hex')}`;
    return request('/whatsapp/webhook', { method: 'POST', body, signature });
  }
  const inbound = body => ({ messages: [{ id: randomUUID(), from: '12025550310', timestamp: String(Math.floor(Date.now() / 1000)),
    type: 'text', text: { body } }] });
  const delivery = id => webhook(businesses[0], { statuses: [{ id, status: 'delivered' }] });
  await webhook(businesses[1], inbound(prepared.message));
  assert.equal((await read()).test.received, false);
  await webhook(businesses[0], inbound(prepared.message));
  assert.equal((await read()).test.received, true);
  assert.match(sends.at(-1).text, /^1\. /m);
  assert.equal((await read()).test.replyDelivered, false);
  await delivery(sends.at(-1).id);
  assert.equal((await read()).test.replyDelivered, true);
  await webhook(businesses[0], inbound('1'));
  assert.match(sends.at(-1).text, /Tu reserva está confirmada/);
  assert.equal((await read()).test.bookingConfirmed, false);
  await delivery(sends.at(-1).id);
  assert.equal((await read()).test.bookingConfirmed, true);
  const repeated = inbound(prepared.message);
  repeated.messages[0].from = '12025550311';
  await webhook(businesses[0], repeated);
  assert.equal((await read()).test.bookingConfirmed, true);
  assert.equal((await change('finish')).completed, true);
  assert.equal((await read(await login(businesses[0].email))).completed, true);
  assert.equal((await read(other)).completed, false);

  const paused = await change('disable-bookings');
  assert.equal(paused.reservations, false);
  assert.equal(paused.completed, true);
  assert.equal(paused.agendaVisible, true);
  const { data: pausedAgenda } = await request('/agenda', { cookie: owner });
  assert.equal(pausedAgenda.settings.enabled, false);
  assert.deepEqual(pausedAgenda.settings.weekdays, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(pausedAgenda.appointments.length, 1);
  await saveAgenda(true);
  assert.equal((await read()).reservations, true);

  await editGuide('Venta de productos para el hogar.', other);
  await request('/knowledge/assistant', { cookie: other, method: 'PUT', body: { enabled: false } });
  await change('start-test', other, 409);
  const withoutBookings = await change('disable-bookings', other);
  assert.equal(withoutBookings.reservations, false);
  assert.equal(withoutBookings.agendaVisible, false);
  assert.equal((await request('/session', { cookie: other })).data.agendaVisible, undefined);
  const firstMessageTest = (await change('start-test', other)).test;
  assert.match(firstMessageTest.message, /qué servicios ofrecen/);
  await saveAgenda(true, other);
  assert.equal((await read(other)).test, null);
  assert.equal((await request('/session', { cookie: other })).data.agendaVisible, true);
  const disabledAgain = await change('disable-bookings', other);
  assert.equal(disabledAgain.agendaVisible, false);
  const { test: messageTest } = await change('start-test', other);
  assert.notEqual(messageTest.message, firstMessageTest.message);
  await change('finish', other, 409);

  const contact = '12025550355';
  const message = inbound(messageTest.message);
  message.messages[0].from = contact;
  const beforeInbound = sends.length;
  await webhook(businesses[1], message);
  assert.equal(sends.length, beforeInbound);
  const { data: { conversations: [thread] } } = await request(`/conversations?q=${contact}`, { cookie: other });
  const received = (await read(other)).test;
  assert.equal(received.received, true);
  assert.equal(received.replyDelivered, false);
  await request(`/conversations/${thread.id}/messages`, { cookie: other, method: 'POST',
    body: { requestId: randomUUID(), body: 'Hola, vendemos productos para el hogar.' } });
  await change('finish', other, 409);
  await webhook(businesses[1], { statuses: [{ id: sends.at(-1).id, status: 'delivered' }] });
  const verified = (await read(other)).test;
  assert.equal(verified.replyDelivered, true);
  assert.equal(verified.bookingConfirmed, false);
  assert.equal((await change('finish', other)).completed, true);
  assert.equal((await request('/agenda', { cookie: other })).data.appointments.length, 0);
});
