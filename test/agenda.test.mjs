import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { defaultAgenda, demoClinic } from '../src/agenda.ts';
import { agendaToday } from '../src/server/agenda.ts';
import { loadConfig } from '../src/server/config.ts';
import { createPortal } from '../src/server/portal.ts';

async function serve(t, config, dependencies) {
  const portal = await createPortal(config, dependencies);
  const server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { server.close(); await once(server, 'close'); await portal.close(); });

  async function request(path, { cookie, method = 'GET', body, expected = 200, headers = {} } = {}) {
    const result = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { origin: config.origin, ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    const data = await result.json();
    assert.equal(result.status, expected, JSON.stringify(data));
    return { data, cookie: result.headers.get('set-cookie')?.split(';')[0] };
  }
  return request;
}

test('la clínica demo permite reservar y ver una cita sin credenciales externas', async t => {
  const config = loadConfig({ demo: true, env: {} });
  config.database = { kind: 'sqlite', path: ':memory:' };
  const request = await serve(t, config, { fetcher: async () => { throw new Error('La demo de agenda debe ser local'); } });
  const { email, password } = demoClinic;
  const { cookie } = await request('/login', { method: 'POST', body: { email, password } });
  const { data: inbox } = await request('/conversations', { cookie });
  const path = `/conversations/${inbox.conversations[0].id}`;
  const simulate = body => request(`${path}/simulate`, { cookie, method: 'POST', body: { body } });
  const lastReply = async () => (await request(path, { cookie })).data.messages.at(-1).body;
  const { data: initial } = await request('/agenda', { cookie });
  assert.equal(initial.settings.includeLocation, false);
  await request('/agenda/settings', { cookie, method: 'PUT', body: { ...initial.settings, includeLocation: true } });
  await simulate('2');
  assert.match(await lastReply(), /Para practicar con la agenda/);
  await simulate('Quiero agendar una cita');
  const offered = await lastReply();
  const [, secondTime] = offered.match(/^2\. (.+)$/m);
  assert.match(offered, /Responde con el número/);
  await simulate('2');
  const { data: agenda } = await request('/agenda', { cookie });
  assert.equal(agenda.appointments.length, 1);
  assert.equal(agenda.appointments[0].contactName, 'Lucía Demo');
  assert.equal(agenda.appointments[0].confirmation, 'accepted');
  assert.equal(await lastReply(), `Tu cita está confirmada para el ${secondTime} (hora local de la clínica).`);
});

test('la agenda confirma por WhatsApp, aísla clínicas y rechaza una doble reserva', async t => {
  const origin = 'https://portal.example';
  const password = 'contrasena-clinica-prueba';
  const appSecret = 'fixture-meta-agenda';
  const today = agendaToday(defaultAgenda.timeZone);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const businesses = ['a', 'b'].map((id, i) => ({ id, name: 'Clínica ' + id, email: id + '@ejemplo.example', password,
    displayPhone: '+1 202 555 010' + i, phoneId: '20' + i, wabaId: '10' + i, token: 'fixture-' + id }));
  const database = process.env.PORTAL_AGENDA_TEST_DATABASE_URL
    ? { kind: 'postgres', url: process.env.PORTAL_AGENDA_TEST_DATABASE_URL } : { kind: 'sqlite', path: ':memory:' };
  const config = { origin, businesses, database, demo: false, port: 8787,
    meta: { appSecret, graphVersion: 'v27.0', verifyToken: 'fixture-agenda' }, ai: { apiKey: 'fixture-ai', model: 'fixture' } };
  const deliveries = [];
  const request = await serve(t, config, { async fetcher(url, options) {
    const payload = JSON.parse(options.body);
    if (String(url).endsWith('/responses')) {
      const input = JSON.parse(payload.input);
      assert.deepEqual(input.agenda, { today, timeZone: defaultAgenda.timeZone });
      assert.equal(input.guide.address, undefined);
      assert.equal(input.guide.googleMapsUrl, undefined);
      return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
        reply: '', handoff: false, attachmentKey: null, bookingAction: 'offer', bookingDate: tomorrow,
      }) }] }] });
    }
    const business = businesses.find(item => String(url).includes(`/${item.phoneId}/messages`));
    assert.ok(business);
    assert.equal(options.headers.authorization, `Bearer ${business.token}`);
    deliveries.push({ businessId: business.id, phone: payload.to, text: payload.text.body });
    return Response.json({ messages: [{ id: randomUUID() }] });
  } });
  const login = async business => (await request('/login', { method: 'POST', body: { email: business.email, password } })).cookie;
  const ownerA = await login(businesses[0]);
  const ownerB = await login(businesses[1]);
  const settings = { ...defaultAgenda, enabled: true, weekdays: [0, 1, 2, 3, 4, 5, 6] };
  const write = (path, cookie, body, expected = 200, method = 'PUT') => request(`/agenda/${path}`, { cookie, method, body, expected });
  const agenda = async cookie => (await request('/agenda', { cookie })).data;
  const calendar = async (cookie, date = tomorrow) => (await request(`/agenda/calendar?date=${date}`, { cookie })).data;
  const calendarDay = async cookie => (await calendar(cookie)).days.find(day => day.date === tomorrow);
  await write('settings', ownerA, { ...settings, includeLocation: true });
  const { includeLocation: _includeLocation, ...legacySettings } = settings;
  await write('settings', ownerA, legacySettings);
  assert.equal((await agenda(ownerA)).settings.includeLocation, true);
  const { settings: initialB } = await agenda(ownerB);
  assert.equal(initialB.enabled, false);
  assert.equal(initialB.includeLocation, false);
  await write('settings', ownerB, { ...settings, closes: '09:30' });
  await write('settings', ownerA, { ...settings, includeLocation: 'true' }, 400);
  await write('settings', ownerA, { ...settings, timeZone: 'zona-no-válida' }, 400);
  await request('/agenda/calendar?date=2026-02-30', { cookie: ownerA, expected: 400 });
  const week = await calendar(ownerA);
  assert.equal(week.timeZone, settings.timeZone);
  assert.equal(week.days.length, 7);
  assert.equal(new Date(`${week.days[0].date}T00:00:00Z`).getUTCDay(), 1);

  const memberAddress = 'equipo@ejemplo.example';
  const { data: invite } = await request('/team/invitations', { cookie: ownerA, method: 'POST', body: { email: memberAddress }, expected: 201 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(invite.url).hash.slice(1), password } });
  const member = await login({ email: memberAddress });
  await write('settings', member, settings, 403);
  assert.equal((await agenda(member)).settings.enabled, true);
  const availableBeforeBooking = (await calendarDay(member)).available;
  assert.equal(availableBeforeBooking.length, 16);

  async function saveLocation(cookie, location, expected = 200) {
    const { data: guide } = await request('/knowledge', { cookie });
    return request('/knowledge', { cookie, method: 'PUT', body: { ...guide, content: { ...guide.content, ...location } }, expected });
  }

  const locationA = { address: 'Calle del Piloto 10, Clínica A', googleMapsUrl: 'https://www.google.com/maps/search/?api=1&query=Clinica+A' };
  const locationB = { address: 'Avenida de Prueba 55, Clínica B', googleMapsUrl: 'https://maps.app.goo.gl/CLINICADEMO' };
  await saveLocation(ownerA, { googleMapsUrl: 'https://maps.app.goo.gl.example.test/CLINICADEMO' }, 400);
  await saveLocation(member, locationA, 403);
  await saveLocation(ownerB, locationB);

  function inbound(business, from, body) {
    return { id: business.wabaId, changes: [{ field: 'messages', value: { metadata: { phone_number_id: business.phoneId },
      messages: [{ id: randomUUID(), from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } }],
    } }] };
  }
  function webhook(...entry) {
    const body = { object: 'whatsapp_business_account', entry };
    const signature = `sha256=${createHmac('sha256', appSecret).update(JSON.stringify(body)).digest('hex')}`;
    return request('/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': signature } });
  }
  const [a, b] = businesses;
  const phone1 = '12025550201';
  const phone2 = '12025550202';
  const sentTo = (business, phone) => deliveries.filter(item => item.businessId === business.id && item.phone === phone).at(-1)?.text;
  const ask = (business, phone) => inbound(business, phone, 'Quiero una cita mañana');
  await webhook(ask(a, phone1), ask(a, phone2), ask(b, phone1));
  assert.match(sentTo(a, phone1), /^1\. /m);
  assert.match(sentTo(a, phone2), /^1\. /m);
  assert.match(sentTo(b, phone1), /^1\. /m);
  assert.doesNotMatch(sentTo(b, phone1), /^2\. /m);
  assert.doesNotMatch(sentTo(b, phone1), /Dirección:|Google Maps:/);
  assert.equal((await agenda(ownerA)).appointments.length, 0);
  const { data: updatedA } = await saveLocation(ownerA, locationA);
  const { address: _address, googleMapsUrl: _googleMapsUrl, ...legacyGuide } = updatedA.content;
  await request('/knowledge', { cookie: ownerA, method: 'PUT', body: { ...updatedA, content: legacyGuide } });
  const first = inbound(a, phone1, '1');
  await Promise.all([webhook(first), webhook(inbound(a, phone2, 'opción 1'))]);
  await webhook(first);
  const appointmentsA = (await agenda(ownerA)).appointments;
  assert.equal(appointmentsA.length, 1);
  const confirmationsA = deliveries.filter(item => item.businessId === 'a' && item.text.includes('Tu cita está confirmada'));
  assert.equal(confirmationsA.length, 1);
  assert.ok(confirmationsA[0].text.endsWith(`\n\nDirección: ${locationA.address}\n\nGoogle Maps: ${locationA.googleMapsUrl}`));
  assert.ok(deliveries.some(item => item.businessId === 'a' && item.text.includes('Ese horario ya no está disponible')));
  assert.equal((await agenda(ownerB)).appointments.length, 0);
  assert.deepEqual((await calendarDay(ownerA)).occupied, [availableBeforeBooking[0]]);
  assert.deepEqual((await calendarDay(ownerA)).available, availableBeforeBooking.slice(1));
  assert.deepEqual((await calendarDay(ownerB)).occupied, []);
  assert.deepEqual((await calendarDay(ownerB)).available, [availableBeforeBooking[0]]);
  await webhook(inbound(b, phone1, '2'));
  assert.match(sentTo(b, phone1), /Esa opción no aparece en la lista/);
  assert.equal((await agenda(ownerB)).appointments.length, 0);
  await webhook(inbound(b, phone1, 'La opción 1'));
  const [appointmentB] = (await agenda(ownerB)).appointments;
  assert.equal(appointmentB.startsAt, appointmentsA[0].startsAt);
  assert.equal(appointmentB.confirmation, 'accepted');
  assert.doesNotMatch(sentTo(b, phone1), /Dirección:|Google Maps:/);
  await write('closed-date', ownerB, { date: tomorrow, closed: true });
  assert.deepEqual(await calendarDay(ownerB), { date: tomorrow, status: 'blocked', available: [], occupied: [availableBeforeBooking[0]] });
  await write('cancel', ownerA, { id: appointmentB.id }, 404, 'POST');
  await write('cancel', ownerA, { id: appointmentsA[0].id }, 200, 'POST');
  assert.equal((await agenda(ownerA)).appointments.length, 0);
  assert.deepEqual((await calendarDay(ownerA)).available, availableBeforeBooking);

  await write('closed-date', ownerA, { date: tomorrow, closed: true });
  assert.deepEqual(await calendarDay(ownerA), { date: tomorrow, status: 'blocked', available: [], occupied: [] });
  await webhook(ask(a, phone1));
  assert.match(sentTo(a, phone1), /No encuentro horarios/);
  assert.equal((await agenda(ownerB)).appointments.length, 1);
  await write('closed-date', ownerA, { date: tomorrow, closed: false });
  assert.deepEqual((await calendarDay(ownerA)).available, availableBeforeBooking);
});
