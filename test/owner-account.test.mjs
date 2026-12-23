import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { URI } from 'otpauth';
import { tokenHash } from '../src/server/accounts.ts';
import { createPortal } from '../src/server/portal.ts';
import { openStore } from '../src/server/store.ts';

async function ownerPortal(t) {
  const folder = await mkdtemp(join(tmpdir(), 'portal-owner-account-'));
  const origin = 'https://portal.example';
  const password = 'contrasena-inicial-de-prueba';
  const newPassword = ' otra-clave-de-prueba-2026 ';
  const owner = { id: 'a', name: 'Negocio A', email: 'dueno@example.com', password, displayPhone: '', wabaId: '', phoneId: '' };
  const other = { ...owner, id: 'b', name: 'Negocio B', email: 'otro@example.com' };
  const config = { origin, demo: false, adminMfaKey: randomBytes(32), database: { kind: 'sqlite', path: join(folder, 'portal.sqlite') }, businesses: [owner, other] };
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

  const login = (email, password, status = 200, code) => request('/login', { method: 'POST', body: { email, password, code }, status });
  const session = async (email, password) => (await login(email, password)).cookie.split(';')[0];
  return { request, login, session, owner, other, password, newPassword, config };
}

test('el dueño edita su perfil y el cambio de contraseña revoca solo sus sesiones', async t => {
  const { request, login, session, owner, other, password, newPassword, config } = await ownerPortal(t);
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

test('el segundo factor del dueño se activa con su app, usa códigos de un solo uso y permite recuperarse', async t => {
  const { request, login, session, owner, other, password, newPassword, config } = await ownerPortal(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const initial = await session(owner.email, password);
  const secondSession = await session(owner.email, password);
  const otherOwner = await session(other.email, password);
  let loginPassword = password;
  const twoStep = '/account/two-step';
  const state = async cookie => (await request(twoStep, { cookie })).data;
  const updateTwoStep = (cookie, body, status = 200) => request(twoStep, { cookie, method: 'POST', body, status });
  const prepare = () => updateTwoStep(initial, { action: 'prepare', password });
  const enable = (cookie, uri, status) => updateTwoStep(cookie, { action: 'enable', code: URI.parse(uri).generate({ timestamp: now }) }, status);
  const ownLogin = (code, status) => login(owner.email, loginPassword, status, code);
  const cookieFrom = result => result.cookie.split(';')[0];

  assert.equal((await state(initial)).enabled, false);
  const first = await prepare();
  assert.equal(URI.parse(first.data.uri).secret.base32, first.data.secret);
  await enable(secondSession, first.data.uri, 409);
  await updateTwoStep(otherOwner, { action: 'enable', code: '123456' }, 409);
  await updateTwoStep(initial, { action: 'cancel' });
  await enable(initial, first.data.uri, 409);
  const expired = await prepare();
  now += 10 * 60_000 + 1;
  await enable(initial, expired.data.uri, 409);

  const { data: setup } = await prepare();
  const authenticator = URI.parse(setup.uri);
  const otp = () => authenticator.generate({ timestamp: now });
  const activated = await enable(initial, setup.uri);
  const active = cookieFrom(activated);
  const codes = activated.data.recoveryCodes;
  assert.equal(codes.length, 8);
  assert.equal(new Set(codes).size, codes.length);
  assert.deepEqual(await state(active), { available: true, enabled: true, remainingCodes: 8, recentRecovery: false });
  await request('/session', { cookie: initial, status: 401 });
  await request('/session', { cookie: secondSession, status: 401 });
  await request('/session', { cookie: otherOwner });

  const store = await openStore(config);
  try {
    const rows = await store.all('SELECT code_hash FROM @owner_recovery_codes');
    assert.deepEqual(new Set(rows.map(row => row.code_hash)), new Set(codes.map(code => tokenHash(code.replaceAll('-', '')))));
    const storedFactor = await store.get('SELECT secret_encrypted FROM @owner_mfa');
    assert.equal(storedFactor.secret_encrypted.includes(setup.secret), false);
  } finally { await store.close(); }

  const challenge = await ownLogin(undefined);
  assert.deepEqual(challenge.data, { requiresSecondFactor: true, allowsRecovery: true });
  assert.equal(challenge.cookie, null);
  await ownLogin(otp(), 401);
  now += 30_000;
  const appSession = cookieFrom(await ownLogin(otp()));
  await request('/session', { cookie: appSession });
  await ownLogin(otp(), 401);
  const recovered = cookieFrom(await ownLogin(codes[0].toLowerCase()));
  await ownLogin(codes[0], 401);
  assert.equal((await state(recovered)).remainingCodes, 7);
  assert.equal((await state(recovered)).recentRecovery, true);
  await request('/account/password', { cookie: appSession, method: 'POST', body: { currentPassword: password, newPassword }, status: 400 });
  await updateTwoStep(appSession, { action: 'disable', password }, 400);

  now += 30_000;
  const replaced = await updateTwoStep(appSession, { action: 'replace-codes', password, code: otp() });
  const renewed = cookieFrom(replaced);
  await ownLogin(codes[1], 401);
  await request('/session', { cookie: recovered, status: 401 });
  await request('/account/password', { cookie: renewed, method: 'POST', body: {
    currentPassword: password, newPassword, code: replaced.data.recoveryCodes[1],
  } });
  await request('/session', { cookie: renewed, status: 401 });
  await ownLogin(undefined, 401);
  loginPassword = newPassword;
  await ownLogin(replaced.data.recoveryCodes[1], 401);
  const lastRecoverySession = cookieFrom(await ownLogin(replaced.data.recoveryCodes[0]));
  const disabled = await updateTwoStep(lastRecoverySession, { action: 'disable', password: newPassword });
  assert.equal((await state(cookieFrom(disabled))).enabled, false);
  assert.equal((await state(cookieFrom(disabled))).remainingCodes, 0);
  await request('/session', { cookie: lastRecoverySession, status: 401 });
  await request('/session', { cookie: await session(owner.email, newPassword) });
});
