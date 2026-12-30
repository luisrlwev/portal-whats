import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TOTP } from 'otpauth';
import { loadConfig } from '../src/server/config.ts';
import { createPortal } from '../src/server/portal.ts';
import { blankKnowledge, openStore } from '../src/server/store.ts';

test('la bandeja busca por negocio y comparte el seguimiento con permisos de equipo', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'portal-team-inbox-'));
  const config = loadConfig({ demo: true, env: { PORTAL_ADMIN_MFA_KEY: randomBytes(32).toString('base64') } });
  config.database = process.env.PORTAL_TEAM_TEST_DATABASE_URL
    ? { kind: 'postgres', url: process.env.PORTAL_TEAM_TEST_DATABASE_URL }
    : { kind: 'sqlite', path: join(directory, 'portal.sqlite') };
  const store = await openStore(config);
  let portal, server;
  t.after(async () => {
    if (server) { server.close(); await once(server, 'close'); }
    await portal?.close();
    await store.close();
    await Promise.all(['', '-wal', '-shm'].map(suffix => rm(join(directory, 'portal.sqlite' + suffix), { force: true })));
    await rmdir(directory);
  });

  const password = 'equipo-contrasena-de-prueba';
  const helper = await store.accounts.inviteMember('a', 'equipo-a@example.com');
  const another = await store.accounts.inviteMember('a', 'otra-persona@example.com');
  await store.accounts.inviteMember('a', 'sin-activar@example.com');
  const otherTenant = await store.accounts.inviteMember('b', 'equipo-b@example.com');
  const admin = await store.accounts.bootstrapAdmin('admin@example.com');
  for (const account of [helper, another, otherTenant, admin]) assert.equal(await store.accounts.activate(account.token, password), true);
  const authenticator = new TOTP({ secret: await store.accounts.configureAdminMfa('admin@example.com') });
  await store.seedDemo('a', blankKnowledge(), [
    { contact: '12025550101', name: 'José Niño', texts: ['Cotización 20% especial', 'Gracias por escribir', 'Seguimos al pendiente.'], pending: true },
    { contact: '12025550102', name: 'Contacto adicional', texts: ['Otro mensaje'], pending: true },
  ]);
  await store.seedDemo('b', blankKnowledge(), [
    { contact: '12025550101', name: 'José del negocio B', texts: ['Cotización privada del negocio B'] },
  ]);

  portal = await createPortal(config);
  server = createServer(portal.handle);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api`;

  async function request(route, { cookie, method = 'GET', body, status = 200 } = {}) {
    const response = await fetch(base + route, {
      method, headers: { origin: config.origin, ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }

  const login = async (email, secret = password) => (await request('/login', { method: 'POST', body: { email, password: secret } })).cookie;
  const owner = await login(config.businesses[0].email, config.businesses[0].password);
  const collaborator = await login('equipo-a@example.com');
  const forbiddenCollaborator = await login('otra-persona@example.com');
  const outsider = await login('equipo-b@example.com');
  const { cookie: superadmin } = await request('/login', { method: 'POST', body: { email: 'admin@example.com', password, code: authenticator.generate() } });
  const list = async (params = {}, cookie = owner) => (await request(`/conversations?${new URLSearchParams(params)}`, { cookie })).data.conversations;

  const [found] = await list({ q: 'jose NINO' });
  assert.equal(found.contact_name, 'José Niño');
  assert.deepEqual(found.work, { status: 'open', assignee: null, statusChangedAt: null, version: 0, manualControl: false });
  const chat = `/conversations/${found.id}`;
  const work = (body, cookie = owner, status = 200) => request(`${chat}/work`, { cookie, method: 'PUT', body, status });
  for (const query of ['+1 (202) 555-0101', 'COTIZACION', '20%']) assert.deepEqual((await list({ q: query })).map(row => row.id), [found.id]);
  assert.equal((await list({ q: '%' })).length, 1);
  assert.equal((await list({ q: '_' })).length, 0);
  assert.equal((await list({ q: 'privada' })).length, 0);
  assert.equal((await list({ q: 'NINO' }, outsider)).length, 0);
  assert.equal((await list({ q: 'NINO', pending: '1' })).length, 1);
  const { data: team } = await request('/conversations/team', { cookie: owner });
  assert.equal(team.owner, true);
  assert.deepEqual(team.members.map(member => member.id).sort(), ['legacy:a', helper.accountId, another.accountId].sort());

  const assign = { status: 'in_progress', assigneeId: helper.accountId, version: 0 };
  await work(assign, outsider, 404);
  await work({ ...assign, assigneeId: otherTenant.accountId }, owner, 422);
  await work(assign, forbiddenCollaborator, 403);
  const { data: assigned } = await work(assign);
  assert.equal(assigned.version, 1);
  assert.equal(assigned.assignee.email, 'equipo-a@example.com');
  assert.deepEqual((await work(assign)).data, assigned);
  assert.deepEqual((await list({ status: 'in_progress', assignment: 'mine' }, collaborator)).map(row => row.id), [found.id]);
  assert.equal((await list({ status: 'in_progress', assignment: 'unassigned' })).length, 0);
  await work({ ...assign, version: 1, manualControl: true }, forbiddenCollaborator, 403);
  await work({ ...assign, status: 'resolved', version: 1 }, forbiddenCollaborator, 403);
  await work({ ...assign, status: 'resolved', version: 0 }, collaborator, 409);
  const { data: resolved } = await work({ ...assign, status: 'resolved', version: 1 }, collaborator);
  assert.equal(resolved.status, 'resolved');
  assert.ok(resolved.statusChangedAt);
  assert.equal((await list({ q: 'NINO', pending: '1' })).length, 0);

  const { data: access } = await request('/admin/support', { cookie: superadmin, method: 'POST', body: { businessId: 'a' }, status: 201 });
  const supportPath = `/admin/support/${access.id}`;
  const { data: support } = await request(`${supportPath}/conversations?q=Nino&status=resolved`, { cookie: superadmin });
  assert.equal(support.conversations[0].work.assignee.id, helper.accountId);
  await request(`${supportPath}${chat}/work`, { cookie: superadmin, method: 'PUT', body: assign, status: 405 });
  await request(`${chat}/simulate`, { cookie: owner, method: 'POST', body: { body: 'Tengo otra pregunta después del cierre.' } });
  const { data: reopened } = await request(chat, { cookie: owner });
  assert.equal(reopened.conversation.work.status, 'open');
  assert.equal(reopened.conversation.work.assignee.id, helper.accountId);
  assert.equal(reopened.conversation.human_requested_at, null);
  assert.equal(reopened.messages.length, 4);

  await store.accounts.changeMemberAccess(helper.accountId, 'suspend');
  const { data: released } = await request(chat, { cookie: owner });
  assert.equal(released.conversation.work.assignee, null);
  await work({ ...assign, version: released.conversation.work.version }, owner, 422);
  const { data: claimed } = await work({ status: 'in_progress', assigneeId: another.accountId, version: released.conversation.work.version }, forbiddenCollaborator);
  assert.equal(claimed.assignee.id, another.accountId);
  assert.equal((await list({ q: 'Cotización' }, outsider)).length, 1);
});
