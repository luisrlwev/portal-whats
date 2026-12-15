import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { passwordHash, tokenHash } from '../src/server/accounts.ts';
import { openDatabase } from '../src/server/database.ts';
import { createPortal } from '../src/server/portal.ts';
import { blankKnowledge, openStore } from '../src/server/store.ts';

test('migra las dos cuentas y permite al superadministrador invitar sin mezclar negocios', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'portal-admin-test-'));
  const path = join(folder, 'portal.sqlite');
  const database = process.env.PORTAL_ADMIN_TEST_DATABASE_URL ? { kind: 'postgres', url: process.env.PORTAL_ADMIN_TEST_DATABASE_URL } : { kind: 'sqlite', path };
  const origin = 'https://portal.example';
  const config = { origin, port: 8787, demo: false, database, businesses: [
    { id: 'a', name: 'Negocio original A', email: 'a@example.com', password: 'fixture-original-A', displayPhone: '', wabaId: '', phoneId: '' },
    { id: 'b', name: 'Negocio original B', email: 'b@example.com', password: 'fixture-original-B', displayPhone: '', wabaId: '', phoneId: '' },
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
  portal = await createPortal({ ...config, businesses: database.kind === 'postgres' ? config.businesses : [] });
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
  await request('/login', { method: 'POST', body: { email: adminEmail, password: movedBusiness.password }, status: 401 });
  for (const business of config.businesses) {
    const email = business === movedBusiness ? newBusinessEmail : business.email;
    const { cookie } = await request('/login', { method: 'POST', body: { email, password: business.password } });
    assert.equal((await request('/knowledge', { cookie })).data.content.services, `Guía ${business.id}`);
    assert.equal((await request('/conversations', { cookie })).data.conversations.length, business === movedBusiness ? 1 : 0);
    await request('/admin/businesses', { cookie, status: 403 });
    await request('/admin/businesses', { cookie, method: 'POST', body: { name: 'Negocio ajeno', email: 'ajeno@example.com' }, status: 403 });
  }

  const password = 'fixture-administracion-segura';
  await request('/invitations/accept', { method: 'POST', body: { token: adminInvite.token, password } });
  await request('/invitations/accept', { method: 'POST', body: { token: adminInvite.token, password }, status: 404 });
  const { cookie: admin } = await request('/login', { method: 'POST', body: { email: adminEmail, password } });
  assert.equal((await request('/session', { cookie: admin })).data.role, 'superadmin');
  await request('/knowledge', { cookie: admin, status: 403 });

  const firstEmail = 'cliente@example.com';
  const { data: invitation } = await request('/admin/businesses', {
    cookie: admin, method: 'POST', body: { name: 'Consultorio Costa', email: firstEmail }, status: 201,
  });
  const firstToken = new URL(invitation.url).hash.slice(1);
  await request('/invitations/accept', { method: 'POST', body: { token: firstToken, password } });
  const { cookie: customer } = await request('/login', { method: 'POST', body: { email: firstEmail, password } });
  assert.equal((await request('/session', { cookie: customer })).data.name, 'Consultorio Costa');
  assert.equal((await request('/conversations', { cookie: customer })).data.conversations.length, 0);
  const { data: guide } = await request('/knowledge', { cookie: customer });
  assert.equal(guide.content.businessName, 'Consultorio Costa');
  await request('/knowledge', { cookie: customer, method: 'PUT', body: { ...guide, content: { ...guide.content, services: 'Consulta privada' } } });

  const directory = (await request('/admin/businesses', { cookie: admin })).data;
  assert.equal(directory.length, 3);
  const business = directory.find(item => item.name === 'Consultorio Costa');
  assert.equal(business.members[0].active, true);
  const second = { businessId: business.id, email: 'equipo@example.com' };
  const { data: old } = await request('/admin/invitations', { cookie: admin, method: 'POST', body: second, status: 201 });
  const { data: current } = await request('/admin/invitations', { cookie: admin, method: 'POST', body: second, status: 201 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(old.url).hash.slice(1), password }, status: 404 });
  await request('/invitations/accept', { method: 'POST', body: { token: new URL(current.url).hash.slice(1), password } });
  const { cookie: teammate } = await request('/login', { method: 'POST', body: { email: second.email, password } });
  assert.equal((await request('/knowledge', { cookie: teammate })).data.content.services, 'Consulta privada');
  assert.equal((await request('/knowledge', { cookie: `portal_whats_session=${legacyToken}` })).data.content.services, 'Guía a');
});
