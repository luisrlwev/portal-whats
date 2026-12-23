import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { defaultAgenda, defaultAgendaDigest, demoClinic } from '../src/agenda.ts';
import { agendaToday } from '../src/server/agenda.ts';
import { loadConfig } from '../src/server/config.ts';
import { createPortal } from '../src/server/portal.ts';
import { blankKnowledge, openStore } from '../src/server/store.ts';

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
  assert.equal(await lastReply(), `Tu reserva está confirmada para el ${secondTime} (hora local del negocio).`);
});

test('la agenda confirma por WhatsApp, aísla negocios y conserva el historial del cliente', async t => {
  const origin = 'https://portal.example';
  const password = 'contrasena-clinica-prueba';
  const appSecret = 'fixture-meta-agenda';
  const today = agendaToday(defaultAgenda.timeZone);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const businesses = ['a', 'b'].map((id, i) => ({ id, name: ['Restaurante Demo', 'Estudio de Manicure Demo'][i], email: id + '@ejemplo.example', password,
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
      contacts: [{ wa_id: from, profile: { name: `Cliente de ${business.name}` } }],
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
  const ask = (business, phone) => inbound(business, phone, business.id === 'a' ? 'Quiero reservar una mesa mañana' : 'Quiero agendar un turno de manicure mañana');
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
  const [appointmentA] = appointmentsA;
  const confirmationsA = deliveries.filter(item => item.businessId === 'a' && item.text.includes('Tu reserva está confirmada'));
  assert.equal(confirmationsA.length, 1);
  assert.ok(confirmationsA[0].text.endsWith(`\n\nDirección: ${locationA.address}\n\nGoogle Maps: ${locationA.googleMapsUrl}`));
  const customerPhone = confirmationsA[0].phone;
  const customerPath = id => `/agenda/appointments/${id}/customer`;
  const profile = async (id, cookie = ownerA) => (await request(customerPath(id), { cookie })).data;
  assert.deepEqual(await profile(appointmentA.id, member), {
    name: `Cliente de ${a.name}`, phone: customerPhone, next: null,
    appointments: [{ id: appointmentA.id, ...availableBeforeBooking[0], timeZone: settings.timeZone, status: 'scheduled' }],
  });
  await request(customerPath(appointmentA.id), { cookie: ownerB, expected: 404 });
  assert.ok(deliveries.some(item => item.businessId === 'a' && item.text.includes('Ese horario ya no está disponible')));
  assert.equal((await agenda(ownerB)).appointments.length, 0);
  assert.deepEqual((await calendarDay(ownerA)).occupied, [{ id: appointmentA.id, ...availableBeforeBooking[0] }]);
  assert.deepEqual((await calendarDay(ownerA)).available, availableBeforeBooking.slice(1));
  assert.deepEqual((await calendarDay(ownerB)).occupied, []);
  assert.deepEqual((await calendarDay(ownerB)).available, [availableBeforeBooking[0]]);
  await webhook(inbound(b, phone1, '2'));
  assert.match(sentTo(b, phone1), /Esa opción no aparece en la lista/);
  assert.equal((await agenda(ownerB)).appointments.length, 0);
  await webhook(inbound(b, phone1, 'La opción 1'));
  const [appointmentB] = (await agenda(ownerB)).appointments;
  assert.equal(appointmentB.startsAt, appointmentA.startsAt);
  assert.equal(appointmentB.confirmation, 'accepted');
  assert.doesNotMatch(sentTo(b, phone1), /Dirección:|Google Maps:/);
  assert.equal((await profile(appointmentB.id, ownerB)).name, `Cliente de ${b.name}`);
  await request(customerPath(appointmentB.id), { cookie: ownerA, expected: 404 });
  await request(`${customerPath(appointmentA.id)}?before=${appointmentB.id}`, { cookie: ownerA, expected: 404 });
  await write('closed-date', ownerB, { date: tomorrow, closed: true });
  assert.deepEqual(await calendarDay(ownerB), { date: tomorrow, status: 'blocked', available: [],
    occupied: [{ id: appointmentB.id, ...availableBeforeBooking[0] }], cancelled: [] });
  await write('cancel', ownerA, { id: appointmentB.id }, 404, 'POST');
  await write('cancel', ownerA, { id: appointmentA.id }, 200, 'POST');
  assert.equal((await agenda(ownerA)).appointments.length, 0);
  assert.deepEqual((await calendarDay(ownerA)).available, availableBeforeBooking);
  const cancelled = [{ id: appointmentA.id, ...availableBeforeBooking[0] }];
  assert.deepEqual((await calendarDay(ownerA)).cancelled, cancelled);
  assert.equal((await profile(appointmentA.id)).appointments[0].status, 'cancelled');

  await write('closed-date', ownerA, { date: tomorrow, closed: true });
  assert.deepEqual(await calendarDay(ownerA), { date: tomorrow, status: 'blocked', available: [], occupied: [], cancelled });
  await webhook(ask(a, phone1));
  assert.match(sentTo(a, phone1), /No encuentro horarios/);
  assert.equal((await agenda(ownerB)).appointments.length, 1);
  await write('closed-date', ownerA, { date: tomorrow, closed: false });
  assert.deepEqual((await calendarDay(ownerA)).available, availableBeforeBooking);
  await webhook(ask(a, customerPhone));
  await webhook(inbound(a, customerPhone, '2'));
  const [newAppointment] = (await agenda(ownerA)).appointments;
  assert.deepEqual((await profile(newAppointment.id)).appointments.map(({ id, status }) => ({ id, status })), [
    { id: newAppointment.id, status: 'scheduled' }, { id: appointmentA.id, status: 'cancelled' },
  ]);
  const { data: previousPage } = await request(`${customerPath(newAppointment.id)}?before=${newAppointment.id}`, { cookie: ownerA });
  assert.deepEqual(previousPage.appointments.map(row => row.id), [appointmentA.id]);
});

test('la ficha conserva citas pasadas y pagina el historial de un contacto sin número visible', async t => {
  const config = loadConfig({ demo: true, env: {} });
  config.database = { kind: 'sqlite', path: ':memory:' };
  const store = await openStore(config);
  t.after(() => store.close());
  await store.seedDemo(demoClinic.id, blankKnowledge(), [{ contact: '12025550175', name: 'Lucía Demo', texts: ['Hola'] }]);
  const { id: conversationId } = await store.get('SELECT id FROM @conversations WHERE business_id = ?', demoClinic.id);
  const ids = Array.from({ length: 21 }, () => randomUUID());
  const now = Date.now();
  await store.transaction(async tx => {
    await tx.run('UPDATE @conversations SET contact_phone = NULL WHERE business_id = ? AND id = ?', demoClinic.id, conversationId);
    for (const [index, id] of ids.entries()) {
      const start = now - (index + 1) * 86_400_000;
      await tx.run(`INSERT INTO @agenda_appointments (business_id, id, conversation_id, request_id, starts_at, ends_at, time_zone)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, demoClinic.id, id, conversationId, randomUUID(), start, start + 1_800_000, 'America/Cancun');
    }
  });
  const first = await store.agenda.customer(demoClinic.id, ids[0], null);
  assert.equal(first.name, 'Lucía Demo');
  assert.equal(first.phone, null);
  assert.equal(first.next, ids[19]);
  assert.deepEqual(first.appointments.map(appointment => appointment.id), ids.slice(0, 20));
  assert.ok(first.appointments.every(appointment => appointment.status === 'past'));
  const last = await store.agenda.customer(demoClinic.id, ids[0], first.next);
  assert.deepEqual(last.appointments.map(appointment => appointment.id), [ids[20]]);
  assert.equal(last.next, null);
});

test('el resumen por plantilla respeta la hora local, el destinatario y el aislamiento de cada negocio', async t => {
  let now = Date.parse('2026-12-17T12:45:00Z');
  t.mock.method(Date, 'now', () => now);
  const password = 'contrasena-agenda-resumen';
  const businesses = ['a', 'b'].map((id, index) => ({ id: `digest-${id}`, name: `Negocio ${id}`, email: `digest-${id}@ejemplo.example`, password,
    displayPhone: `+1202555010${index}`, phoneId: `42${index}`, wabaId: `52${index}`, token: `token-fixture-${id}` }));
  const database = process.env.PORTAL_AGENDA_TEST_DATABASE_URL
    ? { kind: 'postgres', url: process.env.PORTAL_AGENDA_TEST_DATABASE_URL } : { kind: 'sqlite', path: ':memory:' };
  const config = { demo: false, port: 8787, origin: 'https://portal.example', businesses,
    database, ai: { apiKey: 'fixture-ai', model: 'fixture' },
    cronSecret: 'clave-del-programador-simulada', meta: { graphVersion: 'v27.0', appSecret: 'fixture-meta', verifyToken: 'fixture-verify' } };
  const summaries = [];
  let rejectOnce = true;
  const request = await serve(t, config, { async fetcher(url, options) {
    const body = JSON.parse(options.body);
    if (String(url).endsWith('/responses')) return Response.json({ status: 'completed', output: [{
      type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ reply: '', handoff: false,
        attachmentKey: null, bookingAction: 'offer', bookingDate: '2026-12-17' }) }],
    }] });
    const from = businesses.find(business => String(url).includes(`/${business.phoneId}/messages`));
    assert.ok(from);
    assert.equal(options.headers.authorization, `Bearer ${from.token}`);
    const id = randomUUID();
    if (body.type === 'template') {
      summaries.push({ from: from.id, body, id });
      if (from.id === 'digest-b' && rejectOnce) {
        rejectOnce = false;
        return Response.json({ error: { code: 130429 } }, { status: 429 });
      }
    }
    return Response.json({ messages: [{ id }] });
  } });
  const [a, b] = businesses;
  const login = async email => (await request('/login', { method: 'POST', body: { email, password } })).cookie;
  const ownerA = await login(a.email);
  const ownerB = await login(b.email);
  const settings = { ...defaultAgenda, enabled: true, weekdays: [0, 1, 2, 3, 4, 5, 6] };
  for (const cookie of [ownerA, ownerB]) await request('/agenda/settings', { cookie, method: 'PUT', body: settings });
  const digest = async cookie => (await request('/agenda/digest', { cookie })).data;
  const save = (cookie, body, expected = 200) => request('/agenda/digest', { cookie, method: 'PUT', body, expected });
  const run = (authorization = `Bearer ${config.cronSecret}`, expected = 200) =>
    request('/jobs/agenda-digest', { headers: { authorization }, expected });
  assert.deepEqual((await digest(ownerA)).settings, defaultAgendaDigest);
  const enrollment = { ...defaultAgendaDigest, enabled: true, recipient: '+52 998 123 4567' };
  await save(ownerA, { ...enrollment, time: '08:03' }, 400);
  await save(ownerA, { ...enrollment, recipient: a.displayPhone }, 400);
  await save(ownerA, enrollment);
  const collaborator = 'colaborador@ejemplo.example';
  const { data: invite } = await request('/team/invitations', { cookie: ownerA, method: 'POST', body: { email: collaborator }, expected: 201 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(invite.url).hash.slice(1), password } });
  const member = await login(collaborator);
  await request('/agenda/digest', { cookie: member, expected: 403 });
  await save(member, enrollment, 403);

  function webhook(business, events) {
    const body = { object: 'whatsapp_business_account', entry: [{ id: business.wabaId, changes: [{ field: 'messages',
      value: { metadata: { phone_number_id: business.phoneId }, ...events } }] }] };
    return request('/whatsapp/webhook', { method: 'POST', body,
      headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', config.meta.appSecret).update(JSON.stringify(body)).digest('hex')}` } });
  }
  async function book(business, from, name, selection) {
    for (const body of ['Quiero una cita hoy', selection]) await webhook(business, {
      contacts: [{ wa_id: from, profile: { name } }], messages: [{ id: randomUUID(), from,
        timestamp: String(Math.floor(now / 1000)), type: 'text', text: { body } }],
    });
  }
  await book(a, '12025550201', 'Ana Demo', '1');
  await book(a, '12025550202', 'Cita Cancelada', '1');
  await book(b, '12025550201', 'Otro Negocio', '1');
  const { data: calendarA } = await request('/agenda', { cookie: ownerA });
  const cancelled = calendarA.appointments.find(appointment => appointment.contactName === 'Cita Cancelada');
  await request('/agenda/cancel', { cookie: ownerA, method: 'POST', body: { id: cancelled.id } });
  await run('Bearer clave-equivocada', 401);
  await run();
  assert.equal(summaries.length, 0);

  now += 15 * 60_000;
  await Promise.all([run(), run()]);
  assert.equal(summaries.length, 1);
  const [{ body, id }] = summaries;
  assert.equal(body.to, '529981234567');
  assert.equal(body.template.name, 'resumen_diario_citas');
  assert.equal(body.template.language.code, 'es_MX');
  assert.deepEqual(body.template.components[0].parameters.map(part => part.text),
    ['17 de diciembre de 2026', '1', '09:00 Ana Demo', `${config.origin}/dashboard`]);
  await webhook(b, { statuses: [{ id, status: 'delivered', biz_opaque_callback_data: body.biz_opaque_callback_data }] });
  assert.equal((await digest(ownerA)).last.status, 'accepted');
  await webhook(a, { statuses: [{ id, status: 'delivered', biz_opaque_callback_data: body.biz_opaque_callback_data }] });
  assert.equal((await digest(ownerA)).last.status, 'delivered');
  assert.equal((await digest(ownerB)).last, null);

  const later = { ...enrollment, time: '08:15', recipient: '529981112222', templateName: 'resumen_estudio', language: 'es' };
  await save(ownerB, later);
  now += 15 * 60_000;
  await run();
  assert.equal((await digest(ownerB)).last.status, 'retry');
  await run();
  assert.equal(summaries.length, 2);
  now += 15 * 60_000;
  await run();
  assert.equal(summaries.length, 3);
  const last = summaries.at(-1);
  assert.equal(last.from, b.id);
  assert.equal(last.body.to, '529981112222');
  assert.equal(last.body.template.name, 'resumen_estudio');
  assert.equal(last.body.template.components[0].parameters[2].text, '09:00 Otro Negocio');
  assert.equal((await digest(ownerB)).last.status, 'accepted');
});
