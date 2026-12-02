// El service worker contra un Market simulado: firmas, retiradas y bajadas de versión. Sin red real: `fetch` es un doble.
// Va aparte de sw.test.mjs porque `__HABBUI_REGISTRY__` es global del proceso y allí tiene que estar vacío.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { loadTs } from './load.mjs';

const ORIGIN = 'https://registry.test';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
globalThis.__HABBUI_REGISTRY__ = [{ origin: ORIGIN, keys: [{ id: 'k1', publicKey: publicKey.export({ format: 'jwk' }).x }] }];

const ID = 'testextensionidtestextensionid12';
const INSTALL = `chrome-extension://${ID}/install.html`;
const GAME = { id: ID, url: 'https://www.habbo.es/client/x', tab: { id: 7 }, frameId: 2 };
const POPUP = { id: ID, url: `${INSTALL}#tok` };

function makeChrome() {
  const area = () => {
    const data = {};
    return {
      data,
      get: async (k) => (k == null ? { ...data } : Object.fromEntries([].concat(k).filter((x) => x in data).map((x) => [x, structuredClone(data[x])]))),
      set: async (o) => { for (const [k, v] of Object.entries(o)) data[k] = structuredClone(v); },
      remove: async (k) => { for (const x of [].concat(k)) delete data[x]; },
    };
  };
  const scripts = new Map();
  const calls = { execute: [], windows: [], events: [] };
  const chrome = {
    runtime: { id: ID, getURL: (p) => `chrome-extension://${ID}/${p}`, onMessage: { addListener: (fn) => { chrome.listener = fn; } }, onInstalled: { addListener: (fn) => { chrome.onInstalled = fn; } }, onStartup: { addListener() {} } },
    storage: { local: area(), session: area() },
    windows: { create: async (o) => { calls.windows.push(o); return { id: 99 }; }, get: async () => ({}), update: async () => {}, onRemoved: { addListener() {} } },
    tabs: { create: async () => {}, query: async () => [{ id: 7 }, { id: 8 }], sendMessage: async (tab, msg) => { calls.events.push([tab, msg]); } },
    userScripts: {
      getScripts: async (f) => [...scripts.values()].filter((s) => !f?.ids || f.ids.includes(s.id)),
      register: async (l) => { for (const s of l) scripts.set(s.id, s); },
      update: async (l) => { for (const s of l) scripts.set(s.id, s); },
      unregister: async (f) => { for (const id of f.ids) scripts.delete(id); },
      execute: async (o) => { calls.execute.push(o); },
    },
    calls, scripts,
  };
  return chrome;
}

// ---------- Market simulado ----------
const enc = (s) => new TextEncoder().encode(s);
const sha = (b) => createHash('sha256').update(b).digest('hex');
const sig = (data) => sign(null, Buffer.from(data), privateKey).toString('base64url');
const SLUG = 'mi-mod';
const code = (version, extra = '') => `Habbui.modules.register({ id: '${SLUG}', name: 'Mi módulo', version: '${version}', setup() {} })\n${extra}`;

const market = {
  files: new Map(), // url -> Response factory
  rev: { serial: 1, revoked: [] },
  revFails: false,
  requests: [],
  moduleResponse(version, { tamper = false } = {}) {
    const bytes = enc(code(version));
    const hex = sha(bytes);
    const headers = new Headers({
      'x-habbui-sha256': hex, 'x-habbui-key-id': 'k1', 'x-habbui-module': SLUG, 'x-habbui-version': version,
      'x-habbui-signature': sig(`habbui-module-v1\n${SLUG}\n${version}\n${hex}\n`),
    });
    return { sha: hex, make: () => new Response(tamper ? enc(code(version, '// manipulado\n')) : bytes, { headers }) };
  },
  revocationsResponse() {
    const bytes = enc(JSON.stringify({ schema: 1, serial: this.rev.serial, generatedAt: '2026-06-01T00:00:00Z', keyId: 'k1', revoked: this.rev.revoked }));
    return new Response(bytes, { headers: { 'x-habbui-signature': sig(bytes), 'x-habbui-key-id': 'k1', 'x-habbui-serial': String(this.rev.serial) } });
  },
};
globalThis.fetch = async (url) => {
  market.requests.push(String(url));
  if (String(url) === `${ORIGIN}/registry/revocations.json`) {
    if (market.revFails) throw new TypeError('fallo de red');
    return market.revocationsResponse();
  }
  const f = market.files.get(String(url));
  if (!f) return new Response('no', { status: 404 });
  return f();
};
const URL_MOD = `${ORIGIN}/registry/modules/${SLUG}.js`;
const publish = (version, opts) => { const m = market.moduleResponse(version, opts); market.files.set(URL_MOD, m.make); return m.sha; };

let clock = Date.now();
Date.now = () => clock;
const advance = (ms) => { clock += ms; };
const tick = () => new Promise((r) => setImmediate(r));
const until = async (cond) => { for (let i = 0; i < 200 && !cond(); i++) await tick(); };

async function boot() {
  market.rev = { serial: 1, revoked: [] }; market.revFails = false; market.requests = []; market.files.clear();
  const chrome = makeChrome();
  globalThis.chrome = chrome;
  await loadTs('sw.ts');
  const call = (msg, sender) => new Promise((resolve) => {
    const a = chrome.listener(msg, sender, resolve);
    if (!a) setTimeout(() => resolve({ ok: false, error: 'sin respuesta asíncrona' }), 0);
  });
  await until(() => chrome.storage.local.data.revocations?.[ORIGIN]); // el arranque ya bajó la lista
  advance(60_000);
  return { chrome, call };
}
const rpc = (op, ...args) => ({ type: 'habbui:rpc', op, args });
const reg = { origin: URL_MOD, kind: 'catalog', url: URL_MOD };
const tokenOf = (chrome) => Object.keys(chrome.storage.session.data).find((k) => k.startsWith('pending:')).slice('pending:'.length);

async function installSigned(chrome, call, version = '1.0.0') {
  publish(version);
  advance(60_000);
  const res = await call(rpc('install', reg), GAME);
  assert.deepEqual(res, { ok: true, result: { status: 'review' } });
  const token = tokenOf(chrome);
  const done = await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.equal(done.ok, true, done.error);
  return done;
}
/** Fuerza una nueva lectura de la lista de retiradas (como al instalarse o actualizarse la extensión) y espera a que acabe. */
async function refresh(chrome, serial) {
  await chrome.onInstalled({ reason: 'update', previousVersion: '9.9.9' });
  await until(() => chrome.storage.local.data.revocations?.[ORIGIN]?.serial === serial);
  await tick(); await tick();
}
const silenced = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test('instalar del Market: la revisión trae la firma y la huella, y al aceptar queda guardada', async () => {
  const { chrome, call } = await boot();
  const hex = publish('1.0.0');
  assert.deepEqual(await call(rpc('install', reg), GAME), { ok: true, result: { status: 'review' } });
  const token = tokenOf(chrome);
  const it = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.deepEqual(it.signed, { keyId: 'k1', version: '1.0.0', origin: ORIGIN });
  assert.equal(it.sha256, hex);
  assert.equal(it.revocationsStale, undefined);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  const rec = chrome.storage.local.data.records[SLUG];
  assert.equal(rec.hash, hex);
  assert.deepEqual(rec.signed, { origin: ORIGIN, keyId: 'k1', version: '1.0.0' });
  assert.equal(rec.enabled, true);
  assert.equal(chrome.scripts.size, 1);
});

test('descarga manipulada: error en la página y no se abre install.html', async () => {
  const { chrome, call } = await boot();
  publish('1.0.0', { tamper: true });
  const res = await call(rpc('install', reg), GAME);
  assert.equal(res.ok, false);
  assert.match(res.error, /huella SHA-256 del módulo no coincide/);
  assert.equal(chrome.calls.windows.length, 0);
  assert.equal(chrome.scripts.size, 0);
});

test('una ruta del Market que no encaja no se descarga ni se instala', async () => {
  const { chrome, call } = await boot();
  const before = market.requests.length;
  const res = await call(rpc('install', { origin: `${ORIGIN}/registry/otra`, kind: 'url', url: `${ORIGIN}/registry/otra` }), GAME);
  assert.equal(res.ok, false);
  assert.match(res.error, /Dirección del Market no válida/);
  assert.equal(market.requests.length, before, 'no se pidió nada');
  assert.equal(chrome.calls.windows.length, 0);
});

test('retirada: marca el registro, da de baja el script, guarda el serial y avisa a las pestañas', async () => {
  const { chrome, call } = await boot();
  const hex = (await installSigned(chrome, call), chrome.storage.local.data.records[SLUG].hash);
  chrome.calls.events.length = 0;
  chrome.storage.local.data[`vault:${SLUG}`] = { 'famhabbo.army': { host: 'famhabbo.army', scheme: 'bearer', value: 'tok', createdAt: 0, expiresAt: Date.now() + 1e6 } };
  market.rev = { serial: 2, revoked: [{ id: SLUG, version: '1.0.0', sha256: hex, revokedAt: '2026-06-01T00:00:00Z' }] };
  advance(11 * 60_000);
  await refresh(chrome, 2);
  const rec = chrome.storage.local.data.records[SLUG];
  assert.equal(rec.enabled, false);
  assert.equal(`vault:${SLUG}` in chrome.storage.local.data, false, 'la retirada borra la caja fuerte');
  assert.equal(rec.revoked.version, '1.0.0');
  assert.equal(rec.revoked.revokedAt, '2026-06-01T00:00:00Z');
  assert.equal(chrome.scripts.size, 0, 'el script ya no está registrado');
  assert.equal(chrome.storage.local.data.revocations[ORIGIN].serial, 2);
  assert.ok(chrome.calls.events.some(([, m]) => m.name === 'changed'), 'se avisa a las pestañas');
  // list devuelve el registro retirado (el SDK lo marca) y syncRegistrations no lo vuelve a registrar.
  const list = await call(rpc('list'), GAME);
  assert.equal(list.result[0].revoked.version, '1.0.0');
  await tick(); await tick();
  assert.equal(chrome.scripts.size, 0);
  // Aunque algo lo dejara registrado, la sincronización lo da de baja.
  chrome.scripts.set(`m:${SLUG}`, { id: `m:${SLUG}` });
  await call(rpc('list'), GAME);
  await until(() => chrome.scripts.size === 0);
  assert.equal(chrome.scripts.size, 0);
});

test('un serial menor se ignora y un fallo de red no cambia nada', async () => {
  const { chrome, call } = await boot();
  const hex = (await installSigned(chrome, call), chrome.storage.local.data.records[SLUG].hash);
  market.rev = { serial: 3, revoked: [] };
  advance(11 * 60_000);
  await refresh(chrome, 3);
  // Serial anterior que además retiraría el módulo: se rechaza entero.
  market.rev = { serial: 2, revoked: [{ id: SLUG, version: '1.0.0', sha256: hex, revokedAt: 'x' }] };
  advance(11 * 60_000);
  const asked = market.requests.length;
  await silenced(async () => { await chrome.onInstalled({ reason: 'update', previousVersion: '9.9.9' }); await until(() => market.requests.length > asked); await tick(); await tick(); await tick(); });
  assert.ok(market.requests.length > asked, 'la lista se pidió de nuevo');
  assert.equal(chrome.storage.local.data.revocations[ORIGIN].serial, 3);
  assert.equal(chrome.storage.local.data.records[SLUG].enabled, true);
  // Fallo de red.
  market.revFails = true;
  advance(11 * 60_000);
  const n = market.requests.length;
  await silenced(async () => { await chrome.onInstalled({ reason: 'update', previousVersion: '9.9.9' }); await until(() => market.requests.length > n); await tick(); await tick(); });
  assert.equal(chrome.storage.local.data.revocations[ORIGIN].serial, 3);
  assert.equal(chrome.storage.local.data.records[SLUG].enabled, true);
  assert.equal(chrome.scripts.size, 1);
});

test('instalar una huella retirada se rechaza, venga firmada o pegada', async () => {
  const { chrome, call } = await boot();
  const hex = publish('1.0.0');
  market.rev = { serial: 2, revoked: [{ id: SLUG, version: '1.0.0', sha256: hex, revokedAt: '2026-06-01T00:00:00Z' }] };
  advance(11 * 60_000);
  await refresh(chrome, 2);
  advance(60_000);
  const signed = await call(rpc('install', reg), GAME);
  assert.equal(signed.ok, false);
  assert.match(signed.error, /Esta versión de «mi-mod» \(v1\.0\.0\) está retirada por el Market: no se puede instalar\./);
  advance(60_000);
  const pasted = await call(rpc('install', { source: code('1.0.0'), origin: 'código pegado', kind: 'paste' }), GAME);
  assert.equal(pasted.ok, false);
  assert.match(pasted.error, /retirada por el Market/);
  assert.equal(chrome.calls.windows.length, 0);
});

test('una retirada que llega entre la revisión y el clic también frena la instalación', async () => {
  const { chrome, call } = await boot();
  const hex = publish('1.0.0');
  await call(rpc('install', reg), GAME);
  const token = tokenOf(chrome);
  market.rev = { serial: 2, revoked: [{ id: SLUG, version: '1.0.0', sha256: hex, revokedAt: 'x' }] };
  advance(11 * 60_000);
  await refresh(chrome, 2);
  const done = await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.equal(done.ok, false);
  assert.match(done.error, /retirada por el Market/);
  assert.equal(chrome.scripts.size, 0);
  assert.equal(chrome.storage.local.data.records, undefined);
});

test('bajar de versión un módulo firmado se rechaza', async () => {
  const { chrome, call } = await boot();
  await installSigned(chrome, call, '1.1.0');
  publish('1.0.0');
  advance(60_000);
  const res = await call(rpc('install', reg), GAME);
  assert.equal(res.ok, false);
  assert.match(res.error, /La versión del Market \(v1\.0\.0\) es anterior a la instalada \(v1\.1\.0\): no se instala\./);
});

test('un módulo retirado ve la versión nueva no retirada y aceptarla lo reactiva', async () => {
  const { chrome, call } = await boot();
  const hex = (await installSigned(chrome, call, '1.0.0'), chrome.storage.local.data.records[SLUG].hash);
  market.rev = { serial: 2, revoked: [{ id: SLUG, version: '1.0.0', sha256: hex, revokedAt: 'x' }] };
  advance(11 * 60_000);
  await refresh(chrome, 2);
  assert.equal(chrome.storage.local.data.records[SLUG].enabled, false);
  // La URL sigue sirviendo la versión retirada: no se ofrece nada.
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, []);
  // Sale la 1.0.1.
  publish('1.0.1');
  advance(11 * 60_000);
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, [{ id: SLUG, version: '1.0.1' }]);
  advance(60_000);
  assert.equal((await call(rpc('applyUpdate', SLUG), GAME)).error, 'needs-review');
  const token = tokenOf(chrome);
  const it = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.equal(it.prevSha256, hex);
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: false }, POPUP)).ok, true);
  const rec = chrome.storage.local.data.records[SLUG];
  assert.equal(rec.enabled, true);
  assert.equal(rec.revoked, undefined);
  assert.equal(rec.signed.version, '1.0.1');
  assert.equal(chrome.scripts.size, 1);
});

test('una actualización con la firma rota no se ofrece', async () => {
  const { chrome, call } = await boot();
  await installSigned(chrome, call, '1.0.0');
  publish('1.0.1', { tamper: true });
  advance(11 * 60_000);
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, []);
});
