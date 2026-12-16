import assert from 'node:assert/strict';
import test from 'node:test';
import { loadFacebook } from '../src/client/facebook-sdk.ts';

test('espera la señal de Meta antes de inicializar el SDK y permite reintentar si no llega', async t => {
  const scripts = [];
  let expire;
  const page = {
    FB: { init: t.mock.fn(), login: t.mock.fn() },
    setTimeout(callback) { expire = callback; return 1; },
    clearTimeout() {},
  };
  globalThis.window = page;
  globalThis.document = {
    createElement() { return { remove: t.mock.fn() }; },
    head: { append(script) { assert.equal(typeof page.fbAsyncInit, 'function'); scripts.push(script); } },
  };
  t.after(() => { delete globalThis.window; delete globalThis.document; });
  const config = { appId: '123', graphVersion: 'v27.0', configurationId: '456' };

  const expired = loadFacebook(config);
  assert.equal(scripts.length, 1);
  assert.equal(page.FB.init.mock.callCount(), 0);
  expire();
  await assert.rejects(expired, /Meta no terminó de cargar/);
  assert.equal(scripts[0].remove.mock.callCount(), 1);

  const loading = loadFacebook(config);
  assert.equal(loadFacebook(config), loading);
  assert.equal(scripts.length, 2);
  assert.equal(scripts[1].crossOrigin, 'anonymous');
  let ready = false;
  void loading.then(() => { ready = true; });
  await Promise.resolve();
  assert.equal(ready, false);
  assert.equal(page.FB.init.mock.callCount(), 0);

  const activeSdk = { init: t.mock.fn(), login: t.mock.fn() };
  page.FB = activeSdk;
  page.fbAsyncInit();
  assert.equal(await loading, activeSdk);
  assert.deepEqual(activeSdk.init.mock.calls[0].arguments, [{
    appId: config.appId, version: config.graphVersion, autoLogAppEvents: false, xfbml: false,
  }]);
  assert.equal(page.fbAsyncInit, undefined);
});
