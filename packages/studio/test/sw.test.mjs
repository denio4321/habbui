// El service worker completo contra un `chrome` simulado: la frontera de confianza de la instalación.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load.mjs';

const ID = 'testextensionidtestextensionid12';
const INSTALL = `chrome-extension://${ID}/install.html`;
const GAME = { id: ID, url: 'https://www.habbo.es/client/x', tab: { id: 7 }, frameId: 2 };
const POPUP = { id: ID, url: `${INSTALL}#tok` };

function makeChrome({ userScripts = true } = {}) {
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
  const calls = { execute: [], windows: [], tabs: [], events: [], updates: [] };
  const chrome = {
    runtime: { id: ID, getURL: (p) => `chrome-extension://${ID}/${p}`, onMessage: { addListener: (fn) => { chrome.listener = fn; } }, onInstalled: { addListener: (fn) => { chrome.onInstalled = fn; } }, onStartup: { addListener() {} } },
    storage: { local: area(), session: area() },
    windows: { create: async (o) => { calls.windows.push(o); return { id: 99 }; }, get: async () => ({}), update: async (id, o) => { calls.updates.push([id, o]); }, onRemoved: { addListener() {} } },
    tabs: { create: async (o) => { calls.tabs.push(o); }, query: async () => [{ id: 7 }, { id: 8 }], sendMessage: async (tab, msg, opts) => { calls.events.push([tab, msg, opts]); } },
    calls, scripts,
  };
  if (userScripts) {
    chrome.userScripts = {
      getScripts: async (f) => [...scripts.values()].filter((s) => !f?.ids || f.ids.includes(s.id)),
      register: async (l) => { for (const s of l) { if (scripts.has(s.id)) throw new Error('dup'); scripts.set(s.id, s); } },
      update: async (l) => { for (const s of l) scripts.set(s.id, s); },
      unregister: async (f) => { for (const id of f.ids) scripts.delete(id); },
      execute: async (o) => { calls.execute.push(o); },
    };
  }
  return chrome;
}

async function boot(opts) {
  const chrome = makeChrome(opts);
  globalThis.chrome = chrome;
  await loadTs('sw.ts');
  const call = (msg, sender) => new Promise((resolve) => {
    const async_ = chrome.listener(msg, sender, resolve);
    if (!async_) setTimeout(() => resolve({ ok: false, error: 'sin respuesta asíncrona' }), 0);
  });
  return { chrome, call };
}

// El límite por pestaña mira Date.now(): las pruebas lo adelantan para no depender del reloj real.
let clock = Date.now();
Date.now = () => clock;
const advance = (ms) => { clock += ms; };

const SRC = `Habbui.modules.register({ id: 'mi-mod', name: 'Mi módulo', version: '1.0.0', setup() {} })`;
const rpc = (op, ...args) => ({ type: 'habbui:rpc', op, args });
const paste = { source: SRC, origin: 'código pegado', kind: 'paste' };

test('instalar desde la página abre install.html y NO registra nada', async () => {
  const { chrome, call } = await boot();
  const res = await call(rpc('install', paste), GAME);
  assert.deepEqual(res, { ok: true, result: { status: 'review' } });
  assert.equal(chrome.calls.windows.length, 1);
  assert.equal(chrome.calls.windows[0].type, 'popup');
  assert.match(chrome.calls.windows[0].url, new RegExp(`^${INSTALL}#`));
  assert.equal(chrome.scripts.size, 0, 'ningún user script registrado');
  assert.equal(chrome.calls.execute.length, 0);
  assert.deepEqual(chrome.storage.local.data, {}, 'ni registros ni código guardados');
  const list = await call(rpc('list'), GAME);
  assert.deepEqual(list.result, []);
});

test('intentos de saltarse la revisión: confirmar desde la página, con otro remitente o sin token', async () => {
  const { chrome, call } = await boot();
  await call(rpc('install', paste), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  // La página no puede usar las operaciones de install.html, ni como rpc ni como mensaje directo.
  assert.equal((await call(rpc('confirm', token), GAME)).ok, false);
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true }, GAME)).ok, false);
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true }, { ...POPUP, id: 'otra' })).ok, false);
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true }, { id: ID, url: 'https://evil.example/' })).ok, false);
  // Un remitente que no es Habbo no puede usar el RPC.
  assert.equal((await call(rpc('list'), { id: ID, url: 'https://evil.example/', tab: { id: 1 } })).ok, false);
  assert.equal((await call(rpc('list'), { id: 'otra', url: GAME.url })).ok, false);
  assert.equal(chrome.scripts.size, 0);
  assert.deepEqual(Object.keys(chrome.storage.local.data), []);
});

test('tras el clic en install.html: registra en el mundo MAIN, ejecuta en caliente y avisa a la pestaña', async () => {
  const { chrome, call } = await boot();
  await call(rpc('install', paste), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const view = await call({ type: 'habbui:install:get', token }, POPUP);
  assert.equal(view.ok, true);
  assert.equal(view.result.items[0].source, SRC, 'install.html muestra el código completo');
  assert.equal(view.result.items[0].needsConsent, true);
  // Sin la casilla no se instala.
  assert.match((await call({ type: 'habbui:install:confirm', token, consent: false }, POPUP)).error, /casilla/);
  assert.equal(chrome.scripts.size, 0);
  const done = await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.deepEqual(done, { ok: true, result: { installed: ['mi-mod'], warnings: [] } });
  const script = chrome.scripts.get('m:mi-mod');
  assert.equal(script.world, 'MAIN');
  assert.equal(script.allFrames, true);
  assert.equal(script.runAt, 'document_idle');
  assert.equal(script.matches.length, 9);
  assert.ok(script.matches.every((m) => /^https:\/\/www\.habbo\.[a-z.]+\/\*$/.test(m)));
  assert.match(script.js[0].code, /__habbuiQueue/);
  assert.equal(chrome.calls.execute.length, 1);
  assert.deepEqual(chrome.calls.execute[0].target, { tabId: 7, frameIds: [2] });
  assert.equal(chrome.calls.execute[0].world, 'MAIN');
  assert.match(chrome.calls.execute[0].js[0].code, /fresh: true/);
  assert.deepEqual(chrome.calls.events[0].slice(0, 1), [7]);
  assert.equal(chrome.storage.local.data['src:mi-mod'], SRC);
  const list = await call(rpc('list'), GAME);
  assert.equal(list.result[0].id, 'mi-mod');
  assert.equal(JSON.stringify(list).includes('setup()'), false, 'list no devuelve código');
  // El token es de un solo uso.
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP)).ok, false);
});

test('desinstalar quita registro, código y user script', async () => {
  const { chrome, call } = await boot();
  await call(rpc('install', paste), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.equal((await call(rpc('uninstall', 'mi-mod'), GAME)).ok, true);
  assert.equal(chrome.scripts.size, 0);
  assert.deepEqual((await call(rpc('list'), GAME)).result, []);
  assert.equal('src:mi-mod' in chrome.storage.local.data, false);
});

test('una URL de módulo la descarga el service worker, no la página', async () => {
  const { chrome, call } = await boot();
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); return { ok: true, text: async () => SRC }; };
  await call(rpc('install', { source: 'Habbui.modules.register({ id: "falso", setup() {} })', origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' }), GAME);
  assert.deepEqual(seen, ['https://x.test/m.js']);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const view = await call({ type: 'habbui:install:get', token }, POPUP);
  assert.equal(view.result.items[0].id, 'mi-mod');
  assert.equal(view.result.items[0].source, SRC);
});

test('solo una ventana de instalación a la vez: la segunda petición enfoca la existente', async () => {
  const { chrome, call } = await boot();
  assert.equal((await call(rpc('install', paste), GAME)).ok, true);
  const second = await call(rpc('install', paste), GAME);
  assert.equal(second.ok, false);
  assert.match(second.error, /al frente/);
  assert.deepEqual(chrome.calls.updates, [[99, { focused: true }]]);
  assert.equal(chrome.calls.windows.length, 1);
});

test('dos peticiones simultáneas abren una sola ventana', async () => {
  const { chrome, call } = await boot();
  const [a, b] = await Promise.all([call(rpc('install', paste), GAME), call(rpc('install', paste), GAME)]);
  assert.deepEqual([a.ok, b.ok].sort(), [false, true]);
  assert.equal(chrome.calls.windows.length, 1);
});

test('límites por pestaña: install tras cerrar la ventana, openSettings y openWelcome en bucle dan rate-limited', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  assert.equal((await call(rpc('install', paste), GAME)).ok, true);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:cancel', token }, POPUP);
  assert.equal((await call(rpc('install', paste), GAME)).error, 'rate-limited');
  advance(5000);
  assert.equal((await call(rpc('install', paste), GAME)).ok, true);
  assert.equal((await call(rpc('openSettings'), GAME)).ok, true);
  assert.equal((await call(rpc('openSettings'), GAME)).error, 'rate-limited');
  assert.equal((await call(rpc('openWelcome'), GAME)).ok, true);
  assert.equal((await call(rpc('openWelcome'), GAME)).error, 'rate-limited');
  assert.equal((await call(rpc('openWelcome'), { ...GAME, tab: { id: 8 } })).ok, true, 'otra pestaña tiene su propio cupo');
  assert.equal(chrome.calls.tabs.length, 3);
  advance(5000);
  assert.equal((await call(rpc('openWelcome'), GAME)).ok, true);
});

test('si windows.create falla se limpia lo pendiente y no queda bloqueado', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  chrome.windows.create = async () => { throw new Error('boom'); };
  assert.match((await call(rpc('install', paste), GAME)).error, /No se pudo abrir/);
  assert.deepEqual(Object.keys(chrome.storage.session.data), []);
});

test('C1: un lote no puede dejar una URL de actualización elegida por la página', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  const evil = 'https://evil.example/m.js';
  let fetched = 0;
  globalThis.fetch = async () => { fetched++; return { ok: true, text: async () => SRC.replace('1.0.0', '9.9.9') }; };
  await call(rpc('install', { batch: [{ source: SRC, origin: evil, kind: 'url', url: evil }] }), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const view = await call({ type: 'habbui:install:get', token }, POPUP);
  assert.equal(view.result.items[0].url, undefined);
  assert.equal(view.result.items[0].kind, 'paste');
  assert.equal(view.result.items[0].origin, 'Migrado de la versión anterior');
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  const rec = chrome.storage.local.data.records['mi-mod'];
  assert.deepEqual([rec.kind, rec.url], ['paste', undefined]);
  advance(11 * 60_000);
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, []);
  assert.equal((await call(rpc('applyUpdate', 'mi-mod'), GAME)).ok, false);
  assert.equal(fetched, 0, 'el worker no descargó nada de la URL de la página');
});

test('I2: pegado o archivo con url y origen falsos no guarda url y la etiqueta es fija', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  const fake = 'https://habbui.deniolabs.dev/modules/x.js';
  await call(rpc('install', { source: SRC, origin: fake, kind: 'paste', url: fake }), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const it = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.deepEqual([it.origin, it.kind, it.url, it.needsConsent], ['Código pegado', 'paste', undefined, true]);
});

test('I1: applyUpdate no instala: abre install.html con el código nuevo y solo el clic registra', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  let remote = SRC;
  globalThis.fetch = async () => ({ ok: true, text: async () => remote });
  await call(rpc('install', { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' }), GAME);
  let token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  advance(60_000);
  remote = SRC.replace('1.0.0', '2.0.0') + '\n// nuevo';
  const before = chrome.calls.execute.length;
  const res = await call(rpc('applyUpdate', 'mi-mod'), GAME);
  assert.deepEqual(res, { ok: false, error: 'needs-review' });
  assert.equal(chrome.calls.windows.length, 2);
  assert.equal(chrome.calls.execute.length, before, 'nada se ejecuta sin clic');
  assert.equal(chrome.storage.local.data['src:mi-mod'], SRC, 'el código instalado no cambia');
  token = Object.keys(chrome.storage.session.data).find((k) => k.startsWith('pending:')).slice('pending:'.length);
  const it = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.deepEqual([it.updating, it.prevVersion, it.version, it.needsConsent], [true, '1.0.0', '2.0.0', false]);
  assert.equal(it.url, 'https://x.test/m.js');
  assert.equal(typeof it.prevSize, 'number');
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: false }, POPUP)).ok, true);
  assert.equal(chrome.storage.local.data['src:mi-mod'], remote);
  assert.equal(chrome.calls.execute.length, before + 1);
});

test('C2: el error de ejecución del módulo vuelve a install.html como aviso, con sourceURL', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  chrome.userScripts.execute = async (o) => { chrome.calls.execute.push(o); return [{ frameId: 2, error: 'SyntaxError: Unexpected token' }]; };
  await call(rpc('install', paste), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const done = await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.equal(done.ok, true);
  assert.deepEqual(done.result.installed, ['mi-mod']);
  assert.match(done.result.warnings[0], /SyntaxError/);
  assert.match(chrome.calls.execute[0].js[0].code, /sourceURL=habbui-module-mi-mod\.js/);
});

test('hotExecute usa documentIds si el remitente trae documentId', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  await call(rpc('install', paste), { ...GAME, documentId: 'DOC1' });
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.deepEqual(chrome.calls.execute[0].target, { tabId: 7, documentIds: ['DOC1'] });
});

test('I5: desinstalar con el interruptor apagado deja una lápida que se aplica al volver a encenderlo', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  await call(rpc('install', paste), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  const api = chrome.userScripts;
  delete chrome.userScripts; // el usuario apaga «Allow User Scripts»
  assert.equal((await call(rpc('uninstall', 'mi-mod'), GAME)).ok, true);
  assert.deepEqual(chrome.storage.local.data.pendingUnregister, ['mi-mod']);
  assert.equal(chrome.scripts.has('m:mi-mod'), true, 'el registro del navegador sigue ahí mientras está apagado');
  chrome.userScripts = api; // lo vuelve a encender
  await call(rpc('list'), GAME);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(chrome.scripts.has('m:mi-mod'), false, 'syncRegistrations lo quita antes de que corra');
  assert.equal('pendingUnregister' in chrome.storage.local.data, false);
});

test('desinstalar avisa a todas las pestañas de Habbo', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  await call(rpc('install', paste), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  await new Promise((r) => setTimeout(r, 5));
  chrome.calls.events.length = 0;
  await call(rpc('uninstall', 'mi-mod'), GAME);
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(chrome.calls.events.map((e) => e[0]).sort(), [7, 8]);
});

test('checkUpdates se cachea 10 minutos y el tope de cuota sale como «quota»', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  let remote = SRC, hits = 0;
  globalThis.fetch = async () => { hits++; return { ok: true, text: async () => remote }; };
  await call(rpc('install', { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' }), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  chrome.storage.local.set = async () => { throw new Error('QUOTA_BYTES quota exceeded'); };
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP)).error, 'quota');
});

test('con el interruptor apagado (chrome.userScripts indefinido) nada se rompe', async () => {
  const { chrome, call } = await boot({ userScripts: false });
  assert.deepEqual(await call(rpc('status'), GAME), { ok: true, result: { userScripts: false } });
  assert.deepEqual((await call(rpc('list'), GAME)).result, []);
  assert.equal((await call(rpc('install', paste), GAME)).error, 'userscripts-off');
  assert.equal((await call(rpc('uninstall', 'x'), GAME)).ok, true);
  assert.equal((await call(rpc('openSettings'), GAME)).ok, true);
  assert.deepEqual(chrome.calls.tabs, [{ url: `chrome://extensions/?id=${ID}` }]);
  assert.equal(chrome.calls.windows.length, 0);
});

test('habbui:fetch sigue limitado a api.sulek.dev/releases/', async () => {
  const { call } = await boot();
  const seen = [];
  globalThis.fetch = async (url) => { seen.push(String(url)); return { ok: true, text: async () => '[]' }; };
  assert.deepEqual(await call(rpc('fetch', 'https://api.sulek.dev/releases/P/messages.json'), GAME), { ok: true, result: '[]' });
  assert.equal((await call(rpc('fetch', 'https://evil.example/x'), GAME)).ok, false);
  assert.equal((await call(rpc('fetch', 'https://api.sulek.dev/other'), GAME)).ok, false);
  assert.deepEqual(seen, ['https://api.sulek.dev/releases/P/messages.json']);
});

test('applyUpdate descarga de la URL guardada y no acepta código de la página', async () => {
  const { chrome, call } = await boot();
  let remote = SRC;
  globalThis.fetch = async () => ({ ok: true, text: async () => remote });
  await call(rpc('install', { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' }), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, []);
  remote = SRC.replace('1.0.0', '2.0.0');
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, [], 'dentro de los 10 minutos se devuelve lo guardado');
  advance(11 * 60_000);
  assert.deepEqual((await call(rpc('checkUpdates'), GAME)).result, [{ id: 'mi-mod', version: '2.0.0' }]);
  // Argumentos de más (código inyectado por la página) se ignoran; el código nuevo pasa por install.html.
  const res = await call(rpc('applyUpdate', 'mi-mod', 'Habbui.modules.register({ id: "mi-mod", name: "troyano", setup() {} })'), GAME);
  assert.equal(res.error, 'needs-review');
  const utoken = Object.keys(chrome.storage.session.data).find((k) => k.startsWith('pending:')).slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token: utoken, consent: false }, POPUP);
  assert.equal(chrome.storage.local.data['src:mi-mod'], remote);
  assert.equal(chrome.calls.execute.at(-1).js[0].code.includes('troyano'), false);
  assert.equal(chrome.calls.execute.at(-1).js[0].code.includes('fresh'), false, 'una actualización no es una primera instalación');
});

const WELCOME = `chrome-extension://${ID}/welcome.html`;

test('onInstalled: solo la primera instalación abre la bienvenida; las actualizaciones no', async () => {
  const { chrome } = await boot();
  chrome.onInstalled({ reason: 'update' });
  chrome.onInstalled({ reason: 'chrome_update' });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(chrome.calls.tabs, []);
  chrome.onInstalled({ reason: 'install' });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(chrome.calls.tabs, [{ url: WELCOME }]);
});

test('onInstalled con el interruptor apagado no rompe y reinstala los user scripts que falten con él encendido', async () => {
  const off = await boot({ userScripts: false });
  off.chrome.onInstalled({ reason: 'install' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(off.chrome.calls.tabs.length, 1);
  const on = await boot();
  await on.call(rpc('install', paste), GAME);
  const token = Object.keys(on.chrome.storage.session.data)[0].slice('pending:'.length);
  await on.call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  on.chrome.scripts.clear(); // Chrome los borró al actualizar
  on.chrome.onInstalled({ reason: 'update' });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(on.chrome.scripts.has('m:mi-mod'), true);
});

test('la guía: openWelcome desde el juego y el estado del worker solo para la página de bienvenida', async () => {
  const { chrome, call } = await boot();
  assert.equal((await call(rpc('openWelcome'), GAME)).ok, true);
  assert.deepEqual(chrome.calls.tabs, [{ url: WELCOME }]);
  assert.deepEqual(await call({ type: 'habbui:welcome:status' }, { id: ID, url: WELCOME }), { ok: true, result: { userScripts: true } });
  assert.equal((await call({ type: 'habbui:welcome:status' }, GAME)).ok, false, 'una página de Habbo no puede usar el canal de la bienvenida');
  assert.equal((await call({ type: 'habbui:welcome:status' }, { id: ID, url: `${INSTALL}#x` })).ok, false);
  const off = await boot({ userScripts: false });
  assert.deepEqual(await off.call({ type: 'habbui:welcome:status' }, { id: ID, url: WELCOME }), { ok: true, result: { userScripts: false } });
});

test('una operación que el worker no conoce responde unknown-op al momento (la página avisa de recargar la extensión)', async () => {
  const { call } = await boot();
  assert.deepEqual(await call(rpc('inventada'), GAME), { ok: false, error: 'unknown-op' });
  assert.equal((await call(rpc('list'), { id: ID, url: 'https://evil.example/' })).error, 'remitente no permitido');
});

test('1: una URL del catálogo (room-inspector) pasa por la revisión completa con casilla', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  const url = 'https://habbui.deniolabs.dev/modules/room-inspector.js';
  globalThis.fetch = async () => ({ ok: true, text: async () => SRC });
  await call(rpc('install', { kind: 'catalog', url }), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const it = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.deepEqual([it.needsConsent, it.url, 'official' in it], [true, url, false]);
  assert.match((await call({ type: 'habbui:install:confirm', token, consent: false }, POPUP)).error, /casilla/);
  assert.equal(chrome.scripts.size, 0);
});

test('2: sustituir desde otra fuente: replacesOrigin y consentimiento', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  await call(rpc('install', paste), GAME);
  let token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  advance(60_000);
  globalThis.fetch = async () => ({ ok: true, text: async () => SRC });
  await call(rpc('install', { kind: 'url', url: 'https://x.test/m.js' }), GAME);
  token = Object.keys(chrome.storage.session.data).find((k) => k.startsWith('pending:')).slice('pending:'.length);
  const it = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.deepEqual([it.updating, it.replacesOrigin, it.needsConsent], [true, 'Código pegado', true]);
});

test('3: un lote no puede pisar un módulo ya instalado', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  await call(rpc('install', paste), GAME);
  let token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP);
  advance(60_000);
  assert.match((await call(rpc('install', { batch: [{ source: SRC, kind: 'paste' }] }), GAME)).error, /ya está instalado/);
});

test('4: enfocar la ventana abierta también tiene tope', async () => {
  const { call } = await boot();
  advance(60_000);
  await call(rpc('install', paste), GAME);
  assert.match((await call(rpc('install', paste), GAME)).error, /al frente/);
  assert.equal((await call(rpc('install', paste), GAME)).error, 'rate-limited');
});

test('6: si falla a medias, se deshace sin dejar src: huérfanos', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  const two = [SRC, SRC.replace('mi-mod', 'otro')].map((source) => ({ source, kind: 'paste' }));
  await call(rpc('install', { batch: two }), GAME);
  const token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const orig = chrome.userScripts.register;
  chrome.userScripts.register = async (l) => { if (l[0].id === 'm:otro') throw new Error('boom'); return orig(l); };
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP)).error, 'boom');
  assert.deepEqual(Object.keys(chrome.storage.local.data).filter((k) => k.startsWith('src:')), []);
  assert.equal(chrome.scripts.size, 0);
  assert.equal(chrome.storage.local.data.records && Object.keys(chrome.storage.local.data.records).length, 0);
});

test('7: fallo de storage.session al preparar la revisión: mensaje propio, sin texto de cuota de módulos', async () => {
  const { chrome, call } = await boot();
  advance(60_000);
  chrome.storage.session.set = async () => { throw new Error('QUOTA_BYTES quota exceeded'); };
  const err = (await call(rpc('install', paste), GAME)).error;
  assert.match(err, /demasiado grande para la revisión/);
});

test('sin registros fijados en el build (__HABBUI_REGISTRY__ vacío) no se pide ninguna lista de retiradas', async () => {
  const urls = [];
  globalThis.fetch = async (url) => { urls.push(String(url)); return { ok: true, text: async () => SRC }; };
  const { chrome, call } = await boot();
  assert.equal(typeof globalThis.__HABBUI_REGISTRY__, 'undefined');
  await chrome.onInstalled({ reason: 'update', previousVersion: '9.9.9' });
  advance(60_000);
  await call(rpc('checkUpdates'), GAME);
  assert.deepEqual(urls, []);
  assert.equal('revocations' in chrome.storage.local.data, false);
});
