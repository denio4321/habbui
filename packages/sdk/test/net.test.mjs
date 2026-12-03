// ctx.net: normalización, respaldo de Studio y alternativa sin host. Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ModuleNet, NetError, normalizeNetRequest } from 'habbui/modules/core';

const def = { network: ['famhabbo.army'] };
const wireRes = (over = {}) => ({ status: 200, statusText: 'OK', url: 'https://famhabbo.army/x', headers: [['Content-Type', 'application/json']], body: '{"a":1}', ...over });

function backend(over = {}) {
  const calls = [];
  return {
    calls,
    fetch: async (r) => { calls.push(['fetch', r]); return wireRes(); },
    authorize: async (o) => { calls.push(['authorize', o]); return { present: true, expiresAt: 123 }; },
    secret: async (h) => { calls.push(['secret', h]); return { present: false, expiresAt: null }; },
    forget: async (h) => { calls.push(['forget', h]); },
    ...over,
  };
}
function setup({ host = true, b = backend(), network = def } = {}) {
  const net = new ModuleNet();
  const cleanups = [];
  if (b) net.claim({ id: 'm', net: { claim: () => b } });
  const api = net.api('m', network, host, (fn) => cleanups.push(fn));
  return { net, api, b, cleanups };
}
const code = async (p) => {
  try { await p; } catch (e) { assert.ok(e instanceof NetError, String(e)); return e.code; }
  return assert.fail('no rechazó');
};

test('normalizeNetRequest: url, host y método', () => {
  const ok = normalizeNetRequest('https://FamHabbo.army/a?b=1#h', { method: 'post', body: { x: 1 }, timeoutMs: 5 }, ['famhabbo.army']);
  assert.equal(ok.url, 'https://famhabbo.army/a?b=1');
  assert.equal(ok.method, 'POST');
  assert.equal(ok.body, '{"x":1}');
  assert.deepEqual(ok.headers, [['content-type', 'application/json']]);
  assert.equal(ok.timeoutMs, 1000);
  assert.equal(normalizeNetRequest('https://famhabbo.army/', { timeoutMs: 1e9 }, ['famhabbo.army']).timeoutMs, 30000);
  assert.equal(normalizeNetRequest('https://famhabbo.army/', undefined, ['famhabbo.army']).timeoutMs, 15000);
  const own = normalizeNetRequest('https://famhabbo.army/', { method: 'PUT', body: [1], headers: { 'Content-Type': 'text/x' } }, ['famhabbo.army']);
  assert.deepEqual(own.headers, [['content-type', 'text/x']]);
  const c = (u, i, n = ['famhabbo.army']) => { try { normalizeNetRequest(u, i, n); } catch (e) { return e.code; } return undefined; };
  assert.equal(c('http://famhabbo.army/'), 'net-url');
  assert.equal(c('https://u:p@famhabbo.army/'), 'net-url');
  assert.equal(c('https://famhabbo.army:8443/'), 'net-url');
  assert.equal(c('nope'), 'net-url');
  assert.equal(c('https://otra.com/'), 'net-host');
  assert.equal(c('https://sub.famhabbo.army/'), 'net-host');
  assert.equal(c('https://famhabbo.army/', undefined, null), 'net-host');
  assert.equal(c('https://famhabbo.army/', { method: 'TRACE' }), 'net-method');
  assert.equal(c('https://famhabbo.army/', { body: 'x' }), 'net-method');
  assert.equal(c('https://famhabbo.army/', { method: 'POST', body: 5 }), 'net-body');
  assert.equal(c('https://famhabbo.army/', { headers: { A: 'x', a: 'y' } }), 'net-header');
});

test('ctx.net.fetch con host: usa el respaldo y un 404 no rechaza', async () => {
  const nf = setup({ b: backend({ fetch: async () => wireRes({ status: 404, statusText: 'Not Found', body: 'no' }) }) });
  const r = await nf.api.fetch('https://famhabbo.army/x', { auth: true });
  assert.equal(r.ok, false);
  assert.equal(r.status, 404);
  assert.equal(await r.text(), 'no');
  assert.equal(r.headers.get('CONTENT-TYPE'), 'application/json');
  const ok = setup();
  const res = await ok.api.fetch('https://famhabbo.army/x', { method: 'POST', body: { a: 1 } });
  assert.equal(res.ok, true);
  assert.deepEqual(await res.json(), { a: 1 });
  const [, wire] = ok.b.calls[0];
  assert.equal(wire.body, '{"a":1}');
  assert.deepEqual(wire.headers, [['content-type', 'application/json']]);
  assert.equal(wire.auth, false);
});

test('ctx.net.fetch: host no declarado no llega al respaldo; errores del respaldo se traducen', async () => {
  const { api, b } = setup();
  assert.equal(await code(api.fetch('https://otra.com/')), 'net-host');
  assert.equal(b.calls.length, 0);
  const rl = setup({ b: backend({ fetch: async () => { throw new Error('rate-limited'); } }) });
  assert.equal(await code(rl.api.fetch('https://famhabbo.army/')), 'rate-limited');
  const un = setup({ b: backend({ fetch: async () => { throw new Error('algo raro'); } }) });
  assert.equal(await code(un.api.fetch('https://famhabbo.army/')), 'net-failed');
});

test('ctx.net con host y sin respaldo: net-unavailable, nunca el fetch de la página', async () => {
  const real = globalThis.fetch;
  let hit = 0;
  globalThis.fetch = async () => { hit++; return new Response('x'); };
  try {
    const { api } = setup({ b: null });
    assert.equal(await code(api.fetch('https://famhabbo.army/')), 'net-unavailable');
    assert.equal(await code(api.secret('famhabbo.army')), 'net-unavailable');
    assert.equal(hit, 0);
  } finally { globalThis.fetch = real; }
});

test('claim: si lanza el módulo se queda sin red; un elemento sin net conserva el respaldo anterior', async () => {
  const net = new ModuleNet();
  net.claim({ id: 'm', net: { claim() { throw new Error('net-claimed'); } } });
  assert.equal(await code(net.api('m', def, true, () => {}).fetch('https://famhabbo.army/')), 'forbidden');
  const b = backend();
  net.claim({ id: 'm', net: { claim: () => b } });
  net.claim({ id: 'm' });
  await net.api('m', def, true, () => {}).fetch('https://famhabbo.army/');
  assert.equal(b.calls.length, 1);
  net.discard('m');
  assert.equal(await code(net.api('m', def, true, () => {}).fetch('https://famhabbo.army/')), 'net-unavailable');
});

test('al desactivar el módulo lo pendiente rechaza net-cancelled y el resultado tardío se ignora', async () => {
  let release;
  const { api, cleanups } = setup({ b: backend({ fetch: () => new Promise((r) => { release = () => r(wireRes()); }) }) });
  const p = api.fetch('https://famhabbo.army/');
  await new Promise((r) => setImmediate(r));
  for (const fn of cleanups) fn();
  assert.equal(await code(p), 'net-cancelled');
  release();
});

test('authorize, secret y forget pasan al respaldo; sin host y con auth rechazan net-unavailable', async () => {
  const { api, b } = setup();
  assert.deepEqual(await api.authorize({ host: 'famhabbo.army', url: 'https://famhabbo.army/conectar-habbui?x=1' }), { present: true, expiresAt: 123 });
  assert.deepEqual(await api.secret('famhabbo.army'), { present: false, expiresAt: null });
  await api.forget('famhabbo.army');
  assert.deepEqual(b.calls.map((c) => c[0]), ['authorize', 'secret', 'forget']);
  assert.equal(await code(api.authorize({ host: 'famhabbo.army', url: 'https://otra.com/' })), 'net-url');
  assert.equal(await code(api.authorize({ host: 'famhabbo.army', url: 'http://famhabbo.army/' })), 'net-url');
  assert.equal(await code(api.secret('otra.com')), 'net-host');
  // el estado nunca arrastra un valor aunque el respaldo lo mande
  const leaky = setup({ b: backend({ secret: async () => ({ present: true, expiresAt: 5, value: 'fam_x' }) }) });
  assert.deepEqual(await leaky.api.secret('famhabbo.army'), { present: true, expiresAt: 5 });
  const solo = setup({ host: false, b: null });
  assert.equal(await code(solo.api.authorize({ host: 'famhabbo.army', url: 'https://famhabbo.army/' })), 'net-unavailable');
  assert.equal(await code(solo.api.secret('famhabbo.army')), 'net-unavailable');
  assert.equal(await code(solo.api.forget('famhabbo.army')), 'net-unavailable');
  assert.equal(await code(solo.api.fetch('https://famhabbo.army/', { auth: true })), 'net-unavailable');
});

test('sin host: fetch de la página con credentials omit y redirect manual', async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => { seen.push([url, init]); return new Response('hola', { status: 201, headers: { 'x-a': 'b' } }); };
  try {
    const { api } = setup({ host: false, b: null });
    const r = await api.fetch('https://famhabbo.army/x', { method: 'POST', body: 'q' });
    assert.equal(r.status, 201);
    assert.equal(await r.text(), 'hola');
    assert.equal(r.headers.get('x-a'), 'b');
    const [url, init] = seen[0];
    assert.equal(url, 'https://famhabbo.army/x');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'manual');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.ok(init.signal);

    globalThis.fetch = async () => ({ type: 'opaqueredirect', status: 0, headers: new Headers() });
    assert.equal(await code(api.fetch('https://famhabbo.army/')), 'net-redirect');
    globalThis.fetch = async () => { throw new TypeError('x'); };
    assert.equal(await code(api.fetch('https://famhabbo.army/')), 'net-failed');
    globalThis.fetch = async () => new Response('x'.repeat(2 * 1024 * 1024 + 1));
    assert.equal(await code(api.fetch('https://famhabbo.army/')), 'net-too-large');
  } finally { globalThis.fetch = real; }
});

test('NetError.detail: pasa del respaldo si es una cadena corta; si no, se descarta', async () => {
  const fail = (detail) => setup({ b: backend({ authorize: async () => { throw Object.assign(new Error('net-auth-failed'), { detail }); } }) }).api;
  const opts = { host: 'famhabbo.army', url: 'https://famhabbo.army/x' };
  const get = async (d) => { try { await fail(d).authorize(opts); } catch (e) { return e; } };
  const e = await get('no-token');
  assert.equal(e.code, 'net-auth-failed');
  assert.equal(e.detail, 'no-token');
  assert.equal((await get(42)).detail, undefined);
  assert.equal((await get('x'.repeat(201))).detail, undefined);
});
