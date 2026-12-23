import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPortal } from '../src/server/portal.ts';
import { openStore } from '../src/server/store.ts';

test('el dueño edita su perfil y el cambio de contraseña revoca solo sus sesiones', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'portal-owner-account-'));
  const origin = 'https://portal.example';
  const password = 'contrasena-inicial-de-prueba';
  const newPassword = ' otra-clave-de-prueba-2026 ';
  const owner = { id: 'a', name: 'Negocio A', email: 'dueno@example.com', password, displayPhone: '', wabaId: '', phoneId: '' };
  const other = { ...owner, id: 'b', name: 'Negocio B', email: 'otro@example.com' };
  const config = { origin, demo: false, database: { kind: 'sqlite', path: join(folder, 'portal.sqlite') }, businesses: [owner, other] };
  const portal = await createPortal(config);
  const server = createServer(portal.handle);
  t.after(async () => {
    const closed = once(server, 'close');
    server.close();
    await closed;
    await portal.close();
    await rm(folder, { recursive: true, force: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  async function request(path, { cookie, method = 'GET', body, status = 200, from = origin } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { origin: from, ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return { data, cookie: response.headers.get('set-cookie') };
  }

  const login = (email, password, status = 200) => request('/login', { method: 'POST', body: { email, password }, status });
  const session = async (email, password) => (await login(email, password)).cookie.split(';')[0];
  const primary = await session(owner.email, password);
  const secondary = await session(owner.email, password);
  const unrelated = await session(other.email, password);
  const profile = '/account/profile';
  const change = '/account/password';

  await request(profile, { status: 401 });
  assert.deepEqual((await request(profile, { cookie: primary })).data, { name: '', email: owner.email });
  const update = { cookie: primary, method: 'PUT', body: { name: '  Ana Gómez  ', email: other.email } };
  await request(profile, { ...update, from: 'https://otro.example', status: 403 });
  assert.deepEqual((await request(profile, update)).data, { name: 'Ana Gómez', email: owner.email });
  assert.equal((await request('/session', { cookie: primary })).data.name, owner.name);
  assert.equal((await request(profile, { cookie: unrelated })).data.name, '');

  const invite = await request('/team/invitations', { cookie: primary, method: 'POST', body: { email: 'equipo@example.com' }, status: 201 });
  const token = new URL(invite.data.url).hash.slice(1);
  await request('/invitations/accept', { method: 'POST', body: { token, password } });
  const collaborator = await session('equipo@example.com', password);
  await request(profile, { cookie: collaborator, status: 403 });

  const changeRequest = { cookie: primary, method: 'POST', body: { currentPassword: password, newPassword } };
  await request(change, { ...changeRequest, cookie: collaborator, status: 403 });
  await request(change, { ...changeRequest, body: { currentPassword: 'incorrecta', newPassword }, status: 400 });
  await request('/session', { cookie: secondary });
  const changed = await request(change, changeRequest);
  assert.match(changed.cookie, /Max-Age=0/);
  for (const cookie of [primary, secondary]) await request('/session', { cookie, status: 401 });
  for (const cookie of [unrelated, collaborator]) await request('/session', { cookie });
  await login(owner.email, password, 401);

  // Opening the store again must not restore the original seeded password.
  const reopened = await openStore(config);
  await reopened.close();
  const renewed = await session(owner.email, newPassword);
  assert.deepEqual((await request(profile, { cookie: renewed })).data, { name: 'Ana Gómez', email: owner.email });
});
