import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TOTP } from 'otpauth';
import sharp from 'sharp';
import { loginAttemptWindow, passwordHash, tokenHash } from '../src/server/accounts.ts';
import { loadConfig } from '../src/server/config.ts';
import { openDatabase } from '../src/server/database.ts';
import { createPortal } from '../src/server/portal.ts';
import { blankKnowledge, openStore } from '../src/server/store.ts';
import { createWhatsApp } from '../src/server/whatsapp.ts';

test('migra las dos cuentas y permite al superadministrador invitar sin mezclar negocios', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'portal-admin-test-'));
  const path = join(folder, 'portal.sqlite');
  const database = process.env.PORTAL_ADMIN_TEST_DATABASE_URL ? { kind: 'postgres', url: process.env.PORTAL_ADMIN_TEST_DATABASE_URL } : { kind: 'sqlite', path };
  const origin = 'https://portal.example';
  const config = { origin, port: 8787, demo: false, database, adminMfaKey: randomBytes(32), businesses: [
    { id: 'a', name: 'Negocio original A', email: 'a@example.com', password: 'fixture-original-A', displayPhone: '+1 202 555 0101', wabaId: '', phoneId: '' },
    { id: 'b', name: 'Negocio original B', email: 'b@example.com', password: 'fixture-original-B', displayPhone: '+1 202 555 0102', wabaId: '', phoneId: '' },
  ] };
  let portal;
  let server;
  t.after(async () => {
    if (server) { server.close(); await once(server, 'close'); }
    await portal?.close();
    await Promise.all(['', '-wal', '-shm'].map(suffix => rm(path + suffix, { force: true })));
    await rmdir(folder);
  });

  const legacyToken = 'a'.repeat(64);
  const legacy = await openDatabase(config.database);
  try {
    await legacy.transaction(async tx => {
      if (database.kind === 'postgres') await tx.exec('CREATE SCHEMA portal_whats');
      await tx.exec(`
        CREATE TABLE @businesses (id TEXT PRIMARY KEY, waba_id TEXT NOT NULL, phone_id TEXT UNIQUE NOT NULL);
        CREATE TABLE @users (business_id TEXT PRIMARY KEY REFERENCES @businesses(id), email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL);
        CREATE TABLE @sessions (token_hash TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES @users(business_id), expires_at BIGINT NOT NULL);
        CREATE TABLE @knowledge (business_id TEXT PRIMARY KEY REFERENCES @businesses(id), content TEXT NOT NULL, version INTEGER NOT NULL);
      `);
      for (const business of config.businesses) {
        await tx.run('INSERT INTO @businesses VALUES (?, ?, ?)', business.id, `pending:${business.id}`, `pending:${business.id}`);
        await tx.run('INSERT INTO @users VALUES (?, ?, ?)', business.id, business.email, passwordHash(business.password));
        await tx.run('INSERT INTO @knowledge VALUES (?, ?, 2)', business.id, JSON.stringify({ ...blankKnowledge(), services: `Guía ${business.id}` }));
      }
      await tx.run('INSERT INTO @sessions VALUES (?, ?, ?)', tokenHash(legacyToken), 'a', Date.now() + 600_000);
    });
  } finally { await legacy.close(); }

  const [unchangedBusiness, movedBusiness] = config.businesses;
  const adminEmail = movedBusiness.email;
  const newBusinessEmail = 'nuevo-negocio@example.com';
  const setup = await openStore(config);
  let adminInvite;
  try {
    await assert.rejects(setup.accounts.bootstrapAdmin(adminEmail), /Ese correo ya pertenece/);
    await assert.rejects(setup.accounts.bootstrapAdmin(adminEmail, unchangedBusiness.email), /El nuevo correo del negocio ya pertenece/);
    assert.equal((await setup.accounts.authenticate(adminEmail, movedBusiness.password)).business_id, 'b');
    await setup.seedDemo('b', blankKnowledge(), [{ contact: '+12025550100', name: 'Contacto B', texts: ['Mensaje del negocio B'] }]);
    adminInvite = await setup.accounts.bootstrapAdmin(adminEmail, newBusinessEmail);
    await assert.rejects(setup.accounts.bootstrapAdmin(adminEmail, newBusinessEmail), /Repite el comando sin/);
  }
  finally { await setup.close(); }
  const runtimeConfig = loadConfig({ env: {
    PORTAL_ORIGIN: origin, PORTAL_ADMIN_MFA_KEY: config.adminMfaKey.toString('base64'),
    ...(database.kind === 'postgres' ? { DATABASE_URL: database.url } : { PORTAL_DB_PATH: database.path }),
  } });
  portal = await createPortal({ ...runtimeConfig, ai: { apiKey: 'fixture', model: 'gpt-6.1-terra' } }, { async fetcher(url) {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    return Response.json({ status: 'completed', usage: { input_tokens: 1000, output_tokens: 200 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: '{"action":"missing_information","sourceKeys":[]}' }] }] });
  } });
  server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(route, { cookie, method = 'GET', body, status = 200 } = {}) {
    const response = await fetch(`${base}/api${route}`, {
      method, headers: { origin, ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  const legacySession = await request('/session', { cookie: `portal_whats_session=${legacyToken}` });
  assert.equal(legacySession.data.name, config.businesses[0].name);
  assert.equal(legacySession.data.businessRole, 'owner');
  await request('/login', { method: 'POST', body: { email: adminEmail, password: movedBusiness.password }, status: 401 });
  for (const business of config.businesses) {
    const email = business === movedBusiness ? newBusinessEmail : business.email;
    const { cookie } = await request('/login', { method: 'POST', body: { email, password: business.password } });
    const { data: session } = await request('/session', { cookie });
    assert.equal(session.name, business.name);
    assert.equal(session.displayPhone, business.displayPhone);
    assert.equal((await request('/knowledge', { cookie })).data.content.services, `Guía ${business.id}`);
    assert.equal((await request('/conversations', { cookie })).data.conversations.length, business === movedBusiness ? 1 : 0);
    await request('/admin/businesses', { cookie, status: 403 });
    await request('/admin/businesses', { cookie, method: 'POST', body: { name: 'Negocio ajeno', email: 'ajeno@example.com' }, status: 403 });
  }

  const password = 'fixture-administracion-segura';
  await request('/invitations/accept', { method: 'POST', body: { token: adminInvite.token, password } });
  await request('/invitations/accept', { method: 'POST', body: { token: adminInvite.token, password }, status: 404 });
  const credential = { email: adminEmail, password };
  const loginAdmin = (body, status = 200) => request('/login', { method: 'POST', body: { ...credential, ...body }, status });
  assert.equal((await loginAdmin({}, 503)).cookie, undefined);

  const adminSetup = await openStore(runtimeConfig);
  let authenticator;
  try {
    const oldAdminToken = 'b'.repeat(64);
    await adminSetup.run('INSERT INTO @account_sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)',
      tokenHash(oldAdminToken), adminInvite.accountId, Date.now() + 600_000);
    await request('/admin/businesses', { cookie: `portal_whats_session=${oldAdminToken}`, status: 401 });
    const secret = await adminSetup.accounts.configureAdminMfa(adminEmail);
    authenticator = new TOTP({ secret });
    const row = await adminSetup.get('SELECT secret_encrypted FROM @admin_mfa WHERE account_id = ?', adminInvite.accountId);
    assert.ok(row.secret_encrypted);
    assert.equal(row.secret_encrypted.includes(secret), false);
    await assert.rejects(adminSetup.accounts.configureAdminMfa(adminEmail), /Ya hay una clave configurada/);
  } finally { await adminSetup.close(); }

  const challenge = await loginAdmin({});
  assert.deepEqual(challenge.data, { requiresSecondFactor: true });
  assert.equal(challenge.cookie, undefined);
  await request('/admin/businesses', { status: 401 });
  const timestamp = Date.now();
  const clock = t.mock.method(Date, 'now', () => timestamp);
  const acceptedCodes = [-30_000, 0, 30_000].map(offset => authenticator.generate({ timestamp: timestamp + offset }));
  const wrongCode = ['000000', '000001', '000002', '000003'].find(candidate => !acceptedCodes.includes(candidate));
  assert.equal((await loginAdmin({ code: wrongCode }, 401)).cookie, undefined);
  const code = authenticator.generate();
  const { cookie: admin } = await loginAdmin({ code });
  assert.ok(admin);
  assert.equal((await loginAdmin({ code }, 401)).cookie, undefined);
  assert.equal((await request('/session', { cookie: admin })).data.role, 'superadmin');
  await request('/knowledge', { cookie: admin, status: 403 });

  const firstEmail = 'cliente@example.com';
  const { data: invitation } = await request('/admin/businesses', {
    cookie: admin, method: 'POST', body: { name: 'Consultorio Costa', email: firstEmail }, status: 201,
  });
  const firstToken = new URL(invitation.url).hash.slice(1);
  await request('/invitations/accept', { method: 'POST', body: { token: firstToken, password } });
  const { cookie: customer } = await request('/login', { method: 'POST', body: { email: firstEmail, password } });
  const { data: customerSession } = await request('/session', { cookie: customer });
  assert.equal(customerSession.name, 'Consultorio Costa');
  assert.equal(customerSession.businessRole, 'owner');
  assert.equal((await request('/conversations', { cookie: customer })).data.conversations.length, 0);
  const { data: guide } = await request('/knowledge', { cookie: customer });
  assert.equal(guide.content.businessName, 'Consultorio Costa');
  await request('/knowledge', { cookie: customer, method: 'PUT', body: { ...guide, content: { ...guide.content, services: 'Consulta privada' } } });
  await request('/knowledge/assistant/preview', { cookie: customer, method: 'POST', body: { question: '¿Qué ofrecen?' } });
  const { data: usage } = await request('/admin/assistant-usage', { cookie: admin });
  assert.equal(usage.length, 3);
  assert.equal(usage.find(row => row.name === 'Consultorio Costa').estimatedNanoUsd, 2_000_000);
  assert.equal(usage.find(row => row.businessId === 'a').previewRequests, 0);

  const directory = (await request('/admin/businesses', { cookie: admin })).data;
  assert.equal(directory.length, 3);
  const business = directory.find(item => item.name === 'Consultorio Costa');
  assert.equal(business.members[0].active, true);
  const second = { businessId: business.id, email: 'equipo@example.com' };
  const { data: old } = await request('/admin/invitations', { cookie: admin, method: 'POST', body: second, status: 201 });
  const { data: current } = await request('/admin/invitations', { cookie: admin, method: 'POST', body: second, status: 201 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(old.url).hash.slice(1), password }, status: 404 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(current.url).hash.slice(1), password } });
  let { cookie: teammate } = await request('/login', { method: 'POST', body: { email: second.email, password } });
  assert.equal((await request('/knowledge', { cookie: teammate })).data.content.services, 'Consulta privada');
  assert.equal((await request('/knowledge', { cookie: `portal_whats_session=${legacyToken}` })).data.content.services, 'Guía a');

  const originalBranding = { color: null, hasLogo: false, version: 0 };
  assert.deepEqual((await request('/branding', { cookie: customer })).data, originalBranding);
  await request('/branding', { status: 401 });
  await request('/branding', { cookie: teammate, method: 'PUT', body: { color: '#00ff00', version: 0 }, status: 403 });
  await request('/branding', { cookie: admin, method: 'PUT', body: { color: '#00ff00', version: 0 }, status: 403 });
  await request('/branding', { cookie: customer, method: 'PUT', body: { color: 'hotpink', version: 0 }, status: 400 });
  const vector = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64');
  await request('/branding', { cookie: customer, method: 'PUT', body: { color: null, logo: vector, version: 0 }, status: 400 });
  const originalLogo = await sharp({ create: { width: 640, height: 384, channels: 4, background: '#0781d880' } }).webp().toBuffer();
  const { data: branding } = await request('/branding', {
    cookie: customer, method: 'PUT', body: { businessId: 'a', color: '#0781D8', logo: originalLogo.toString('base64'), version: 0 },
  });
  assert.deepEqual(branding, { color: '#0781d8', hasLogo: true, version: 1 });
  assert.deepEqual((await request('/branding', { cookie: teammate })).data, branding);
  assert.deepEqual((await request('/branding', { cookie: `portal_whats_session=${legacyToken}` })).data, originalBranding);
  await request('/branding/logo', { cookie: `portal_whats_session=${legacyToken}`, status: 404 });
  const imageResponse = await fetch(`${base}/api/branding/logo`, { headers: { cookie: teammate } });
  assert.equal(imageResponse.headers.get('content-type'), 'image/png');
  assert.equal(imageResponse.headers.get('cache-control'), 'no-store');
  const metadata = await sharp(Buffer.from(await imageResponse.arrayBuffer())).metadata();
  assert.equal(metadata.width, 320);
  assert.equal(metadata.height, 192);
  assert.equal(metadata.format, 'png');

  const { data: colorChanged } = await request('/branding', { cookie: customer, method: 'PUT', body: { color: '#b91c1c', version: branding.version } });
  assert.deepEqual(colorChanged, { color: '#b91c1c', hasLogo: true, version: 2 });
  await request('/branding', { cookie: customer, method: 'PUT', body: { color: null, logo: null, version: branding.version }, status: 409 });
  const { data: clearedBranding } = await request('/branding', { cookie: customer, method: 'PUT', body: { color: null, logo: null, version: colorChanged.version } });
  assert.deepEqual(clearedBranding, { color: null, hasLogo: false, version: 3 });
  await request('/branding/logo', { cookie: teammate, status: 404 });

  const customerAccount = business.members[0];
  async function changeAccess(accountId, action, cookie = admin, status = 200) {
    return request('/admin/member-access', { cookie, method: 'POST', body: { accountId, action }, status });
  }
  await changeAccess(customerAccount.id, 'suspend', teammate, 403);
  await changeAccess(customerAccount.id, 'suspend');
  await request('/session', { cookie: customer, status: 401 });
  await request('/login', { method: 'POST', body: { email: firstEmail, password }, status: 401 });
  const afterSuspension = (await request('/admin/businesses', { cookie: admin })).data.find(item => item.id === business.id);
  assert.equal(afterSuspension.members.find(member => member.id === customerAccount.id).suspended, true);
  assert.equal((await request('/knowledge', { cookie: teammate })).data.content.services, 'Consulta privada');
  await changeAccess(customerAccount.id, 'reactivate');
  await request('/session', { cookie: customer, status: 401 });
  await request('/login', { method: 'POST', body: { email: firstEmail, password } });

  const pendingEmail = { businessId: business.id, email: 'pendiente@example.com' };
  const pending = (await request('/admin/invitations', { cookie: admin, method: 'POST', body: pendingEmail, status: 201 })).data;
  const afterInvite = (await request('/admin/businesses', { cookie: admin })).data.find(item => item.id === business.id);
  const pendingId = afterInvite.members.find(member => member.email === pendingEmail.email).id;
  await changeAccess(pendingId, 'suspend');
  await request('/admin/invitations', { cookie: admin, method: 'POST', body: pendingEmail, status: 409 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(pending.url).hash.slice(1), password }, status: 404 });
  await changeAccess(pendingId, 'reactivate');
  const renewed = (await request('/admin/invitations', { cookie: admin, method: 'POST', body: pendingEmail, status: 201 })).data;
  await changeAccess(pendingId, 'delete');
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(renewed.url).hash.slice(1), password }, status: 404 });

  const legacyB = directory.find(item => item.id === 'b');
  const { cookie: memberB } = await request('/login', { method: 'POST', body: { email: newBusinessEmail, password: movedBusiness.password } });
  await changeAccess(legacyB.members[0].id, 'delete');
  await request('/session', { cookie: memberB, status: 401 });
  const restarted = await openStore(config);
  try {
    assert.equal(await restarted.accounts.authenticate(newBusinessEmail, movedBusiness.password), null);
    assert.equal(await restarted.accounts.authenticate(adminEmail, movedBusiness.password), null);
    assert.equal((await restarted.accounts.listBusinesses()).find(item => item.id === 'b').members.length, 0);
  } finally { await restarted.close(); }

  const startSupport = (businessId, cookie = admin, status = 201) => request('/admin/support', { cookie, method: 'POST', body: { businessId }, status });
  await startSupport('b', teammate, 403);
  const { data: support } = await startSupport('b');
  const supportPath = `/admin/support/${support.id}`;
  assert.equal(support.name, movedBusiness.name);
  assert.equal((await request(`${supportPath}/knowledge`, { cookie: admin })).data.content.services, 'Guía b');
  const { data: { conversations: [conversation] } } = await request(`${supportPath}/conversations`, { cookie: admin });
  const { data: thread } = await request(`${supportPath}/conversations/${conversation.id}`, { cookie: admin });
  assert.equal(thread.messages[0].body, 'Mensaje del negocio B');
  assert.equal(thread.canReply, false);
  await request(`${supportPath}/knowledge`, { cookie: admin, method: 'PUT', body: guide, status: 405 });
  await request(`${supportPath}/conversations/${conversation.id}/messages`, { cookie: admin, method: 'POST', body: { body: 'Prueba' }, status: 404 });
  await request(`${supportPath}/knowledge`, { cookie: teammate, status: 403 });
  // Move to a fresh login rate window after the additional verification attempts.
  clock.mock.mockImplementation(() => timestamp + loginAttemptWindow);
  const { cookie: otherAdminSession } = await loginAdmin({ code: authenticator.generate() });
  await request(`${supportPath}/knowledge`, { cookie: otherAdminSession, status: 410 });
  const { data: supportA } = await startSupport('a');
  await request(`/admin/support/${supportA.id}/conversations/${conversation.id}`, { cookie: admin, status: 404 });
  await request(`${supportPath}/close`, { cookie: admin, method: 'POST', body: {} });
  await request(`${supportPath}/knowledge`, { cookie: admin, status: 410 });
  const audit = await openDatabase(database);
  try {
    assert.ok((await audit.get('SELECT closed_at FROM @support_access WHERE id = ?', support.id)).closed_at);
    await audit.run('UPDATE @support_access SET expires_at = ? WHERE id = ?', Date.now() - 1, supportA.id);
  } finally { await audit.close(); }
  await request(`/admin/support/${supportA.id}/knowledge`, { cookie: admin, status: 410 });

  let { cookie: owner } = await request('/login', { method: 'POST', body: { email: firstEmail, password } });
  const { data: team } = await request('/team/businesses', { cookie: owner });
  assert.deepEqual(team.map(item => item.id), [business.id]);
  const collaboratorId = team[0].members.find(member => member.email === second.email).id;
  const { data: otherTeam } = await request('/team/businesses', { cookie: `portal_whats_session=${legacyToken}` });
  assert.deepEqual(otherTeam.map(item => item.id), ['a']);

  const duringPause = { businessId: business.id, email: 'invitacion-vigente@example.com' };
  const { data: invitationBeforePause } = await request('/admin/invitations', { cookie: admin, method: 'POST', body: duringPause, status: 201 });
  const individuallySuspended = { businessId: business.id, email: 'usuario-suspendido@example.com' };
  await request('/admin/invitations', { cookie: admin, method: 'POST', body: individuallySuspended, status: 201 });
  const { data: beforePause } = await request('/team/businesses', { cookie: owner });
  const suspendedMember = beforePause[0].members.find(member => member.email === individuallySuspended.email);
  await changeAccess(suspendedMember.id, 'suspend');
  const activation = { token: new URL(invitationBeforePause.url).hash.slice(1), password };
  const access = (suspended, cookie = admin, status = 200) => request('/admin/business-access', { cookie, method: 'POST', body: { businessId: business.id, suspended }, status });

  const messagingStore = await openStore(runtimeConfig);
  try {
    const connection = { ...movedBusiness, id: business.id, wabaId: '101', phoneId: '201', token: 'fixture-whatsapp' };
    const whatsapp = createWhatsApp(messagingStore, { ...runtimeConfig, businesses: [connection] });
    function incoming(body) {
      return { object: 'whatsapp_business_account', entry: [{ id: connection.wabaId, changes: [{ field: 'messages', value: {
        metadata: { phone_number_id: connection.phoneId }, messages: [{ id: randomUUID(), from: '12025550100', type: 'text',
          text: { body }, timestamp: Math.floor(Date.now() / 1000).toString() }],
      } }] }] };
    }
    await whatsapp.ingest(incoming('Antes de la suspensión'));
    const { conversations: [existingChat] } = await whatsapp.inbox(business.id, null, false);

    await access(true, owner, 403);
    await access(true);
    await access(true);
    const { data: pausedDirectory } = await request('/admin/businesses', { cookie: admin });
    assert.equal(pausedDirectory.find(item => item.id === business.id).suspended, true);
    assert.equal(pausedDirectory.find(item => item.id === 'a').suspended, false);
    await request('/knowledge', { cookie: owner, status: 401 });
    await request('/conversations', { cookie: teammate, status: 401 });
    const { data: disabled } = await request('/login', { method: 'POST', body: { email: firstEmail, password }, status: 403 });
    assert.match(disabled.error, /negocio está suspendido/);
    await request('/invitations/accept', { method: 'POST', body: activation, status: 403 });
    await request('/knowledge', { cookie: `portal_whats_session=${legacyToken}` });
    await whatsapp.ingest(incoming('Durante la suspensión'));
    await assert.rejects(whatsapp.send(connection, existingChat.id, { requestId: randomUUID(), body: 'Respuesta en pausa' }), /negocio está suspendido/);
    const { data: suspendedSupport } = await startSupport(business.id);
    assert.equal((await request(`/admin/support/${suspendedSupport.id}/knowledge`, { cookie: admin })).data.content.services, 'Consulta privada');

    await access(false);
    const { data: afterPause } = await request('/admin/businesses', { cookie: admin });
    const resumed = afterPause.find(item => item.id === business.id);
    assert.equal(resumed.suspended, false);
    assert.equal(resumed.members.find(member => member.id === suspendedMember.id).suspended, true);
    await request('/knowledge', { cookie: owner, status: 401 });
    await request('/conversations', { cookie: teammate, status: 401 });
    await request('/invitations/accept', { method: 'POST', body: activation });
    await whatsapp.ingest(incoming('Después de reactivar'));
    const { messages } = await whatsapp.thread(business.id, existingChat.id, null);
    assert.deepEqual(messages.map(message => message.body).sort(), ['Antes de la suspensión', 'Después de reactivar']);
  } finally { await messagingStore.close(); }

  ({ cookie: owner } = await request('/login', { method: 'POST', body: { email: firstEmail, password } }));
  ({ cookie: teammate } = await request('/login', { method: 'POST', body: { email: second.email, password } }));
  assert.equal((await request('/knowledge', { cookie: owner })).data.content.services, 'Consulta privada');
  const replacementEmail = 'equipo-nuevo@example.com';
  const edit = { accountId: collaboratorId, email: replacementEmail };
  await request('/team/member-edit', { cookie: `portal_whats_session=${legacyToken}`, method: 'POST', body: edit, status: 404 });
  await request('/team/member-access', { cookie: teammate, method: 'POST', body: { accountId: collaboratorId, action: 'delete' }, status: 403 });
  await request('/team/member-access', { cookie: owner, method: 'POST', body: { accountId: customerAccount.id, action: 'delete' }, status: 404 });
  const { data: edited } = await request('/team/member-edit', { cookie: owner, method: 'POST', body: edit });
  await request('/knowledge', { cookie: teammate, status: 401 });
  await request('/login', { method: 'POST', body: { email: replacementEmail, password }, status: 401 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(edited.invitation.url).hash.slice(1), password } });
  const { cookie: newCollaborator } = await request('/login', { method: 'POST', body: { email: replacementEmail, password } });
  assert.equal((await request('/session', { cookie: newCollaborator })).data.businessRole, 'collaborator');
  await request('/admin/member-owner', { cookie: admin, method: 'POST', body: { accountId: collaboratorId }, status: 409 });
  await request('/team/member-access', { cookie: owner, method: 'POST', body: { accountId: collaboratorId, action: 'delete' } });
  await request('/knowledge', { cookie: newCollaborator, status: 401 });
  assert.equal((await request('/knowledge', { cookie: owner })).data.content.services, 'Consulta privada');

  const { data: candidateInvite } = await request('/admin/invitations', { cookie: admin, method: 'POST', body: { businessId: 'b', email: 'reemplazo@example.com' }, status: 201 });
  const { data: candidates } = await request('/admin/businesses', { cookie: admin });
  const candidateId = candidates.find(item => item.id === 'b').members[0].id;
  const { data: candidateEdit } = await request('/admin/member-edit', { cookie: admin, method: 'POST', body: { accountId: candidateId, email: 'dueno-nuevo@example.com' } });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(candidateInvite.url).hash.slice(1), password }, status: 404 });
  await request('/admin/member-owner', { cookie: admin, method: 'POST', body: { accountId: candidateId } });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(candidateEdit.invitation.url).hash.slice(1), password } });
  const { cookie: replacementOwner } = await request('/login', { method: 'POST', body: { email: 'dueno-nuevo@example.com', password } });
  assert.equal((await request('/session', { cookie: replacementOwner })).data.businessRole, 'owner');

  const recovery = await openStore(runtimeConfig);
  let replacementFactor;
  try {
    replacementFactor = new TOTP({ secret: await recovery.accounts.configureAdminMfa(adminEmail, true) });
  } finally { await recovery.close(); }
  for (const cookie of [admin, otherAdminSession]) await request('/admin/businesses', { cookie, status: 401 });
  const { cookie: recoveredAdmin } = await loginAdmin({ code: replacementFactor.generate() });
  assert.equal((await request('/session', { cookie: recoveredAdmin })).data.role, 'superadmin');
  assert.equal((await request('/session', { cookie: replacementOwner })).data.businessRole, 'owner');

  const remove = (cookie, status) => request('/admin/business-delete', {
    cookie, method: 'POST', body: { businessId: business.id }, status,
  });
  await remove(undefined, 401);
  await remove(owner, 403);
  await remove(recoveredAdmin, 409);
  const { data: pendingInvite } = await request('/admin/invitations', {
    cookie: recoveredAdmin, method: 'POST', body: { businessId: business.id, email: 'pendiente@example.com' }, status: 201,
  });

  const deletionStore = await openStore(runtimeConfig);
  try {
    const chat = await deletionStore.get('SELECT id FROM @conversations WHERE business_id = ?', business.id);
    await deletionStore.run(`INSERT INTO @agenda_appointments
      (business_id, id, conversation_id, request_id, starts_at, ends_at, time_zone) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    business.id, randomUUID(), chat.id, randomUUID(), Date.now() + 600_000, Date.now() + 2_400_000, 'America/Cancun');
    const file = await deletionStore.faqFiles.stage(business.id, 'informacion.pdf', 'application/pdf', Buffer.from('%PDF-fixture'));
    await deletionStore.run('UPDATE @faq_files SET expires_at = NULL WHERE id = ?', file.id);
    await deletionStore.run(`INSERT INTO @whatsapp_connections (business_id, encrypted_token, connected_at, subscribed)
      VALUES (?, ?, ?, 1)`, business.id, 'fixture-encrypted-connection', Date.now());
    const { data: beforeDelete } = await startSupport(business.id, recoveredAdmin);

    await access(true, recoveredAdmin);
    await remove(replacementOwner, 403);
    await access(false, recoveredAdmin);
    await remove(recoveredAdmin, 409);
    assert.ok(await deletionStore.faqFiles.shared(file.id, false));

    await access(true, recoveredAdmin);
    await remove(recoveredAdmin, 200);
    await remove(recoveredAdmin, 404);
    const { data: remaining } = await request('/admin/businesses', { cookie: recoveredAdmin });
    assert.deepEqual(remaining.map(item => item.id).sort(), ['a', 'b']);
    await request(`/admin/support/${beforeDelete.id}/knowledge`, { cookie: recoveredAdmin, status: 410 });
    await request('/session', { cookie: owner, status: 401 });
    await request('/invitations/accept', {
      method: 'POST', body: { token: new URL(pendingInvite.url).hash.slice(1), password }, status: 404,
    });
    assert.equal(await deletionStore.faqFiles.shared(file.id, false), undefined);
    for (const table of ['accounts', 'messages', 'conversations', 'agenda_appointments', 'whatsapp_connections', 'assistant_usage']) {
      assert.equal(await deletionStore.get(`SELECT 1 FROM @${table} WHERE business_id = ?`, business.id), undefined, table);
    }
    assert.equal((await request('/knowledge', { cookie: `portal_whats_session=${legacyToken}` })).data.content.services, 'Guía a');
    assert.equal((await request('/session', { cookie: replacementOwner })).data.businessRole, 'owner');
    await request('/admin/businesses', {
      cookie: recoveredAdmin, method: 'POST', body: { name: 'Nuevo consultorio', email: firstEmail }, status: 201,
    });
  } finally { await deletionStore.close(); }
});
