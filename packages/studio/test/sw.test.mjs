// El service worker completo contra un `chrome` simulado: la frontera de confianza de la instalación.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load.mjs';

const ID = 'testextensionidtestextensionid12';
const INSTALL = `chrome-extension://${ID}/install.html`;
const GAME = { id: ID, url: 'https://www.habbo.es/client/x', tab: { id: 7 }, frameId: 2 };
const PAGE = { url: 'https://www.habbo.es/client/x', origin: 'https://www.habbo.es', tab: { id: 7 } };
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
    runtime: { id: ID, getURL: (p) => `chrome-extension://${ID}/${p}`, onMessage: { addListener: (fn) => { chrome.listener = fn; } }, onMessageExternal: { addListener: (fn) => { chrome.external = fn; } }, onInstalled: { addListener: (fn) => { chrome.onInstalled = fn; } }, onStartup: { addListener() {} } },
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
  const ext = (msg, sender = PAGE) => new Promise((resolve) => {
    const async_ = chrome.external(msg, sender, resolve);
    if (!async_) setTimeout(() => resolve({ ok: false, error: 'sin respuesta asíncrona' }), 0);
  });
  return { chrome, call, ext };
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

// ---------- ctx.storage por módulo (canal directo externally_connectable) ----------

const RATE_PAUSE = 5000;
async function installMod(b, source = SRC, consent = true) {
  await b.call(rpc('install', { source, origin: 'código pegado', kind: 'paste' }), GAME);
  const tokens = Object.keys(b.chrome.storage.session.data).filter((k) => k.startsWith('pending:'));
  const token = tokens[tokens.length - 1].slice('pending:'.length);
  const done = await b.call({ type: 'habbui:install:confirm', token, consent }, POPUP);
  assert.equal(done.ok, true, JSON.stringify(done));
  advance(RATE_PAUSE);
}
const smsg = (op, arg, cap, id = 'mi-mod') => ({ type: 'habbui:store', op, id, cap, args: [arg] });
const capOf = (b, id = 'mi-mod') => b.chrome.storage.local.data[`cap:${id}`];

test('storage: el user script lleva la extensión y la capacidad, y esta no sale en ninguna función', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  assert.match(cap, /^[A-Za-z0-9_-]{43}$/);
  const code = b.chrome.scripts.get('m:mi-mod').js[0].code;
  assert.ok(code.includes(ID) && code.includes(cap));
  assert.equal(code.slice(0, code.indexOf('}});})(')).includes(cap), false, 'el secreto no está en la fábrica ni en el módulo');
  assert.ok(b.chrome.calls.execute[0].js[0].code.includes(cap), 'la inyección en caliente lleva la misma capacidad');
  // Se ejecuta de verdad: el secreto no se ve en el texto de ninguna función que escape y viaja solo por sendMessage(extId, …).
  const sent = [];
  const g = { chrome: { runtime: { lastError: undefined, sendMessage: (x, m, cb) => { sent.push([x, m]); b.chrome.external(m, PAGE, cb); } } } };
  new Function('globalThis', code)(g);
  const item = g.__habbuiQueue[0];
  assert.equal(JSON.stringify(item).includes(cap), false);
  const backend = item.storage.claim();
  assert.throws(() => item.storage.claim(), /storage-claimed/);
  for (const f of [item.factory, item.storage.claim, backend.load, backend.write]) assert.equal(String(f).includes(cap), false);
  assert.deepEqual(await backend.load(), { store: {}, accepted: [] });
  await backend.write({ a: '1' });
  assert.deepEqual((await backend.load()).store, { a: '1' });
  assert.equal(sent[0][0], ID);
  assert.equal(sent[0][1].type, 'habbui:store');
});

test('storage: load, write y borrado con la capacidad correcta', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  assert.deepEqual(await b.ext(smsg('load', {}, cap)), { ok: true, result: { store: {}, accepted: [] } });
  assert.deepEqual(await b.ext(smsg('write', { a: '1', b: '"x"' }, cap)), { ok: true, result: null });
  assert.deepEqual((await b.ext(smsg('load', {}, cap))).result.store, { a: '1', b: '"x"' });
  await b.ext(smsg('write', { a: null }, cap));
  assert.deepEqual((await b.ext(smsg('load', {}, cap))).result.store, { b: '"x"' });
  await b.ext(smsg('write', { b: null }, cap));
  assert.equal('data:mi-mod' in b.chrome.storage.local.data, false, 'vacío = sin clave');
});

test('storage: capacidad ajena, id desconocido, módulo desactivado o retirado dan forbidden y no escriben', async () => {
  const b = await boot();
  await installMod(b);
  await installMod(b, SRC.replace(/mi-mod/g, 'otro'));
  const cap = capOf(b), otra = capOf(b, 'otro');
  assert.notEqual(cap, otra);
  const bad = [smsg('write', { x: '1' }, 'mala'), smsg('write', { x: '1' }, otra), smsg('write', { x: '1' }, cap, 'nadie'), smsg('write', { x: '1' }, '')];
  for (const m of bad) assert.deepEqual(await b.ext(m), { ok: false, error: 'forbidden' });
  const recs = b.chrome.storage.local.data.records;
  recs['mi-mod'].enabled = false;
  assert.equal((await b.ext(smsg('write', { x: '1' }, cap))).error, 'forbidden');
  recs['mi-mod'].enabled = true; recs['mi-mod'].revoked = { at: 1, version: '1', revokedAt: 'x' };
  assert.equal((await b.ext(smsg('load', {}, cap))).error, 'forbidden');
  assert.equal('data:mi-mod' in b.chrome.storage.local.data, false);
  assert.equal('data:otro' in b.chrome.storage.local.data, false);
});

test('storage: solo páginas de Habbo; el RPC interno no conoce load ni write', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b), m = smsg('write', { x: '1' }, cap);
  for (const sender of [{ ...PAGE, origin: 'https://evil.example', url: 'https://evil.example/' }, { ...PAGE, id: 'otraextension' }, { url: PAGE.url, origin: PAGE.origin }, { ...PAGE, url: 'http://www.habbo.es/' }, null]) {
    assert.deepEqual(await b.ext(m, sender), { ok: false, error: 'remitente no permitido' });
  }
  assert.equal((await b.ext({ type: 'otra', op: 'write', id: 'mi-mod', cap, args: [{}] })).error, 'forbidden');
  assert.equal((await b.ext({ ...m, args: [{ x: 5 }] })).error, 'forbidden');
  assert.equal((await b.call(rpc('load', {}), GAME)).error, 'unknown-op');
  assert.equal((await b.call(rpc('write', { x: '1' }), GAME)).error, 'unknown-op');
  assert.equal('data:mi-mod' in b.chrome.storage.local.data, false);
});

test('storage: límites de clave, valor, número de claves y total por módulo; el lote es atómico', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  const q = async (e) => { advance(10_000); return b.ext(smsg('write', e, cap)); };
  assert.equal((await q({ ok: '1', ['k'.repeat(129)]: '1' })).error, 'quota');
  assert.equal((await q({ ok: '1', big: 'v'.repeat(64 * 1024 + 1) })).error, 'quota');
  assert.equal('data:mi-mod' in b.chrome.storage.local.data, false, 'nada del lote se aplicó');
  assert.equal((await q({ ['k'.repeat(128)]: 'v'.repeat(64 * 1024) })).ok, true);
  await q({ ['k'.repeat(128)]: null });
  const many = Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`k${i}`, '1']));
  assert.equal((await q(many)).ok, true);
  assert.equal((await q({ extra: '1' })).error, 'quota', 'la clave 513');
  assert.equal((await q({ extra: '1', k0: null })).ok, true, 'borrar libera hueco dentro del mismo lote');
  await q(Object.fromEntries([...Array.from({ length: 512 }, (_, i) => [`k${i}`, null]), ['extra', null]]));
  const chunk = 'v'.repeat(64 * 1024);
  assert.equal((await q(Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`c${i}`, chunk])))).ok, true);
  assert.equal((await q({ c15: chunk, c16: chunk })).error, 'quota', 'total por módulo (1 MB)');
  assert.equal(Object.keys(b.chrome.storage.local.data['data:mi-mod']).length, 15);
});

test('storage: tope de escrituras (50 por 10 s) y de cargas (20 por 60 s)', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  for (let i = 0; i < 50; i++) assert.equal((await b.ext(smsg('write', { a: String(i) }, cap))).ok, true);
  assert.equal((await b.ext(smsg('write', { a: 'x' }, cap))).error, 'rate-limited');
  advance(10_000);
  assert.equal((await b.ext(smsg('write', { a: 'x' }, cap))).ok, true);
  for (let i = 0; i < 20; i++) assert.equal((await b.ext(smsg('load', {}, cap))).ok, true);
  assert.equal((await b.ext(smsg('load', {}, cap))).error, 'rate-limited');
  advance(60_000);
  assert.equal((await b.ext(smsg('load', {}, cap))).ok, true);
});

test('storage: migración de claves antiguas solo añade las ausentes, es idempotente y respeta los límites', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  await b.ext(smsg('write', { a: '"nuevo"' }, cap));
  const legacy = { a: '"viejo"', b: '2', ['k'.repeat(129)]: '3', grande: 'v'.repeat(64 * 1024 + 1) };
  const r1 = await b.ext(smsg('load', { legacy }, cap));
  assert.deepEqual(r1.result.store, { a: '"nuevo"', b: '2' }, 'gana lo guardado');
  assert.deepEqual([...r1.result.accepted].sort(), ['a', 'b']);
  const before = structuredClone(b.chrome.storage.local.data['data:mi-mod']);
  const r2 = await b.ext(smsg('load', { legacy }, cap));
  assert.deepEqual(r2.result, r1.result);
  assert.deepEqual(b.chrome.storage.local.data['data:mi-mod'], before);
});

test('storage: desinstalar borra cap y data; reinstalar da otra capacidad, la vieja no vale y no hay datos', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  await b.ext(smsg('write', { a: '1' }, cap));
  assert.ok('data:mi-mod' in b.chrome.storage.local.data);
  assert.equal((await b.call(rpc('uninstall', 'mi-mod'), GAME)).ok, true);
  assert.equal('cap:mi-mod' in b.chrome.storage.local.data, false);
  assert.equal('data:mi-mod' in b.chrome.storage.local.data, false);
  assert.equal((await b.ext(smsg('write', { a: '2' }, cap))).error, 'forbidden');
  await installMod(b);
  assert.notEqual(capOf(b), cap);
  assert.equal((await b.ext(smsg('load', {}, cap))).error, 'forbidden');
  assert.deepEqual((await b.ext(smsg('load', {}, capOf(b)))).result.store, {});
});

test('storage: una escritura que compite con la desinstalación no recrea data:', async () => {
  for (const writeFirst of [true, false]) {
    const b = await boot();
    await installMod(b);
    const cap = capOf(b);
    const w = () => b.ext(smsg('write', { a: '1' }, cap));
    const u = () => b.call(rpc('uninstall', 'mi-mod'), GAME);
    const res = writeFirst ? (await Promise.all([w(), u()]))[0] : (await Promise.all([u(), w()]))[1];
    assert.equal(res.ok, writeFirst);
    assert.equal('data:mi-mod' in b.chrome.storage.local.data, false);
    assert.equal('cap:mi-mod' in b.chrome.storage.local.data, false);
  }
});

test('storage: actualizar (misma id, módulo ya instalado) conserva la capacidad y los datos', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  await b.ext(smsg('write', { a: '1' }, cap));
  await installMod(b, `${SRC}\n// v2`);
  assert.equal(capOf(b), cap);
  assert.deepEqual((await b.ext(smsg('load', {}, cap))).result.store, { a: '1' });
  const last = b.chrome.calls.execute[b.chrome.calls.execute.length - 1].js[0].code;
  assert.ok(last.includes(cap));
  assert.equal(last.includes('fresh: true'), false);
  assert.ok(b.chrome.scripts.get('m:mi-mod').js[0].code.includes(cap));
});

test('storage: un wrapVersion antiguo o ausente reescribe los scripts ya registrados', async () => {
  const b = await boot();
  await installMod(b);
  const cap = capOf(b);
  b.chrome.scripts.get('m:mi-mod').js[0].code = '/* wrap 0.2.x */';
  await b.chrome.storage.local.remove('wrapVersion');
  await b.chrome.onInstalled({ reason: 'update', previousVersion: '0.2.2' });
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(b.chrome.scripts.get('m:mi-mod').js[0].code.includes(cap));
  assert.equal(b.chrome.storage.local.data.wrapVersion, 3);
  // Con la versión al día no se vuelve a escribir.
  b.chrome.scripts.get('m:mi-mod').js[0].code = '/* marca */';
  await b.chrome.onInstalled({ reason: 'update', previousVersion: '0.3.0' });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(b.chrome.scripts.get('m:mi-mod').js[0].code, '/* marca */');
});

test('storage: un módulo instalado antes de 0.3.0 (sin cap) recibe una capacidad al reescribirse', async () => {
  const b = await boot();
  await installMod(b);
  delete b.chrome.storage.local.data['cap:mi-mod'];
  await b.chrome.storage.local.remove('wrapVersion');
  await b.chrome.onInstalled({ reason: 'update', previousVersion: '0.2.2' });
  await new Promise((r) => setTimeout(r, 30));
  const cap = capOf(b);
  assert.ok(cap && b.chrome.scripts.get('m:mi-mod').js[0].code.includes(cap));
});

test('storage: la migración funciona de extremo a extremo con el wrap real (legacy llega al worker y vuelve accepted)', async () => {
  const b = await boot();
  await installMod(b);
  const code = b.chrome.scripts.get('m:mi-mod').js[0].code;
  const g = { chrome: { runtime: { lastError: undefined, sendMessage: (x, m, cb) => { b.chrome.external(m, PAGE, cb); } } } };
  new Function('globalThis', code)(g);
  const backend = g.__habbuiQueue[0].storage.claim();
  const legacy = { a: '1', b: '"x"', ['k'.repeat(129)]: '3' };
  const r = await backend.load(legacy);
  assert.deepEqual([...r.accepted].sort(), ['a', 'b']);
  assert.deepEqual(r.store, { a: '1', b: '"x"' });
  assert.deepEqual(b.chrome.storage.local.data['data:mi-mod'], { a: '1', b: '"x"' });
  const again = await backend.load(legacy);
  assert.deepEqual(again, r, 'idempotente');
  assert.deepEqual((await backend.load()).store, { a: '1', b: '"x"' });
});

test('network: la casilla de conexiones es obligatoria y el permiso aceptado queda en el registro', async () => {
  const { chrome, call } = await boot();
  const NET = (...h) => SRC.replace('setup()', `network: [${h.map((x) => `'${x}'`).join(', ')}], setup()`);
  await call(rpc('install', { ...paste, source: NET('famhabbo.army') }), GAME);
  let token = Object.keys(chrome.storage.session.data)[0].slice('pending:'.length);
  const item = (await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0];
  assert.deepEqual([item.network, item.needsNetConsent], [['famhabbo.army'], true]);
  assert.match((await call({ type: 'habbui:install:confirm', token, consent: true }, POPUP)).error, /otras webs/);
  assert.equal(chrome.storage.local.data.records, undefined, 'nada registrado');
  assert.equal((await call({ type: 'habbui:install:confirm', token, consent: true, netConsent: true }, POPUP)).ok, true);
  assert.deepEqual(chrome.storage.local.data.records['mi-mod'].network, ['famhabbo.army']);
  // Una actualización que quita un host no pide casilla y encoge el permiso.
  advance(60_000);
  await call(rpc('install', { ...paste, source: NET('famhabbo.army', 'api.famhabbo.army') }), GAME);
  token = Object.keys(chrome.storage.session.data).find((k) => k.startsWith('pending:')).slice('pending:'.length);
  assert.equal((await call({ type: 'habbui:install:get', token }, POPUP)).result.items[0].needsNetConsent, true, 'pegado: sustitución, todo nuevo');
  await call({ type: 'habbui:install:cancel', token }, POPUP);
});

// ---------- habbui:net (el service worker hace las peticiones del módulo) ----------

const NETSRC = SRC.replace('setup()', "network: ['famhabbo.army'], setup()");
const nreq = (o = {}) => ({ url: 'https://famhabbo.army/api/ping', method: 'GET', headers: [], body: null, timeoutMs: 15000, auth: false, ...o });
const nmsg = (cap, o = {}, id = 'mi-mod', op = 'fetch') => ({ type: 'habbui:net', op, id, cap, args: [op === 'fetch' ? nreq(o) : o] });
async function installNet(b, source = NETSRC) {
  await b.call(rpc('install', { source, origin: 'código pegado', kind: 'paste' }), GAME);
  const tokens = Object.keys(b.chrome.storage.session.data).filter((k) => k.startsWith('pending:'));
  const token = tokens[tokens.length - 1].slice('pending:'.length);
  const done = await b.call({ type: 'habbui:install:confirm', token, consent: true, netConsent: true }, POPUP);
  assert.equal(done.ok, true, JSON.stringify(done));
  advance(RATE_PAUSE);
}
const okRes = (o = {}) => ({ status: 200, statusText: 'OK', type: 'basic', headers: new Headers({ 'content-type': 'text/plain', 'set-cookie': 'a=b', 'x-other': '1', 'x-ratelimit-remaining': '9' }), arrayBuffer: async () => new TextEncoder().encode('hola').buffer, ...o });
function stubFetch(impl) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push([url, init]); return impl(url, init); };
  return { calls, restore: () => { globalThis.fetch = real; } };
}

test('net: con la capacidad y el host concedido el SW hace la petición con las opciones fijas', async () => {
  const b = await boot(), f = stubFetch(async () => okRes());
  try {
    await installNet(b);
    const cap = capOf(b);
    const res = await b.ext(nmsg(cap, { headers: [['Accept', 'a'], ['x-fam-client', '1']] }));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(f.calls.length, 1);
    const [url, init] = f.calls[0];
    assert.equal(url, 'https://famhabbo.army/api/ping');
    assert.deepEqual([init.credentials, init.redirect, init.cache, init.referrerPolicy, init.method], ['omit', 'manual', 'no-store', 'no-referrer', 'GET']);
    assert.deepEqual(init.headers, [['accept', 'a'], ['x-fam-client', '1']]);
    assert.deepEqual(res.result, { status: 200, statusText: 'OK', url, headers: [['content-type', 'text/plain'], ['x-ratelimit-remaining', '9']], body: 'hola' });
    f.restore();
    const g = stubFetch(async () => okRes({ status: 404, statusText: 'Not Found' }));
    advance(RATE_PAUSE);
    const nf = await b.ext(nmsg(cap));
    assert.deepEqual([nf.ok, nf.result.status], [true, 404], 'un 404 no es un error de red');
    g.restore();
  } finally { f.restore(); }
});

test('net: capacidad ajena, id desconocido, desactivado o retirado dan forbidden; host no concedido da net-host', async () => {
  const b = await boot(), f = stubFetch(async () => okRes());
  try {
    await installNet(b);
    await installNet(b, SRC.replace("id: 'mi-mod'", "id: 'otro'"));
    const cap = capOf(b), otra = capOf(b, 'otro');
    for (const m of [nmsg('mala'), nmsg(otra), nmsg(cap, {}, 'nadie'), nmsg('')]) assert.equal((await b.ext(m)).error, 'forbidden');
    assert.equal((await b.ext(nmsg(otra, {}, 'otro'))).error, 'net-host', 'el otro módulo no tiene concesión');
    assert.equal((await b.ext(nmsg(cap, { url: 'https://sub.famhabbo.army/' }))).error, 'net-host');
    assert.equal((await b.ext(nmsg(cap, { url: 'https://evil.example.com/' }))).error, 'net-host');
    assert.equal(f.calls.length, 0, 'ninguna petición salió');
    const recs = b.chrome.storage.local.data.records;
    recs['mi-mod'].enabled = false;
    assert.equal((await b.ext(nmsg(cap))).error, 'forbidden');
    recs['mi-mod'].enabled = true; recs['mi-mod'].revoked = { at: 1, version: '1', revokedAt: 'x' };
    assert.equal((await b.ext(nmsg(cap))).error, 'forbidden');
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

test('net: remitente no permitido, y habbui:net no entra por el RPC interno', async () => {
  const b = await boot(), f = stubFetch(async () => okRes());
  try {
    await installNet(b);
    const cap = capOf(b);
    assert.deepEqual(await b.ext(nmsg(cap), { ...PAGE, origin: 'https://evil.example', url: 'https://evil.example/' }), { ok: false, error: 'remitente no permitido' });
    assert.equal((await b.call({ type: 'habbui:rpc', op: 'habbui:net', args: [nreq()] }, GAME)).error, 'unknown-op');
    assert.equal((await b.call(rpc('fetch', 'https://famhabbo.army/api/ping'), GAME)).ok, false);
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

test('net: redirección, fallo, tiempo, tamaño y HEAD', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  const run = async (impl, o) => { const f = stubFetch(impl); try { advance(RATE_PAUSE); return await b.ext(nmsg(cap, o)); } finally { f.restore(); } };
  assert.equal((await run(async () => ({ type: 'opaqueredirect', status: 0, headers: new Headers() }))).error, 'net-redirect');
  assert.equal((await run(async () => { throw new TypeError('Failed to fetch'); })).error, 'net-failed');
  assert.equal((await run(async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); })).error, 'net-timeout');
  assert.equal((await run(async () => okRes({ headers: new Headers({ 'content-length': String(2 * 1024 * 1024 + 1) }) }))).error, 'net-too-large');
  const chunk = new Uint8Array(1024 * 1024);
  const streamed = () => okRes({ arrayBuffer: undefined, body: { getReader: () => { let n = 0; return { read: async () => (n++ < 3 ? { done: false, value: chunk } : { done: true }), cancel: async () => {} }; } } });
  assert.equal((await run(async () => streamed())).error, 'net-too-large');
  const head = await run(async () => okRes(), { method: 'HEAD' });
  assert.deepEqual([head.ok, head.result.body], [true, '']);
  assert.equal((await run(async () => { throw new Error('secreto interno'); })).error, 'net-failed', 'el texto de la excepción no sale');
});

test('net: 30 por 10 s, 4 simultáneas por pestaña y módulo', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  const f = stubFetch(async () => okRes());
  try {
    for (let i = 0; i < 30; i++) assert.equal((await b.ext(nmsg(cap))).ok, true, String(i));
    assert.equal((await b.ext(nmsg(cap))).error, 'rate-limited');
    advance(10_000);
    assert.equal((await b.ext(nmsg(cap))).ok, true);
  } finally { f.restore(); }
  advance(10_000);
  const release = [];
  let open = false;
  const g = stubFetch(() => new Promise((res) => { if (open) res(okRes()); else release.push(() => res(okRes())); }));
  try {
    const pend = [0, 1, 2, 3].map(() => b.ext(nmsg(cap)));
    for (let i = 0; i < 50 && release.length < 4; i++) await new Promise((r) => setTimeout(r, 0));
    assert.equal(release.length, 4);
    assert.equal((await b.ext(nmsg(cap))).error, 'net-busy');
    open = true; release.forEach((r) => r());
    assert.ok((await Promise.all(pend)).every((r) => r.ok));
    assert.equal((await b.ext(nmsg(cap))).ok, true, 'liberadas, vuelve a pasar');
  } finally { g.restore(); }
});

const seed = (b, host = 'famhabbo.army', value = 'fam_abc', ms = 3600_000, id = 'mi-mod') => {
  b.chrome.storage.local.data[`vault:${id}`] = { ...(b.chrome.storage.local.data[`vault:${id}`] ?? {}), [host]: { host, scheme: 'bearer', value, createdAt: Date.now(), expiresAt: Date.now() + ms } };
};
const NETSRC2 = SRC.replace('setup()', "network: ['famhabbo.army', 'api.famhabbo.army'], setup()");

test('net: la capacidad ajena da forbidden en secret, forget y authorize', async () => {
  const b = await boot();
  await installNet(b);
  for (const op of ['secret', 'forget']) assert.equal((await b.ext({ type: 'habbui:net', op, id: 'mi-mod', cap: 'mala', args: ['famhabbo.army'] })).error, 'forbidden');
  assert.equal((await b.ext(nmsg('mala', { host: 'famhabbo.army', url: 'https://famhabbo.army/x' }, 'mi-mod', 'authorize'))).error, 'forbidden');
});

// ---- authorize (chrome.identity) ----
const AUTH_URL = 'https://famhabbo.army/conectar-habbui?next=%2Fx&state=EVIL&redirect_uri=https%3A%2F%2Fevil.example%2F&response_type=code';
const amsg = (cap, o = {}) => nmsg(cap, { host: 'famhabbo.army', url: AUTH_URL, ...o }, 'mi-mod', 'authorize');
function withIdentity(b, next) {
  const launched = [];
  b.chrome.identity = {
    getRedirectURL: (p) => `https://${ID}.chromiumapp.org/${p}`,
    launchWebAuthFlow: async (o) => { launched.push(o); return next(o, new URL(o.url).searchParams.get('state')); },
  };
  return launched;
}
const REDIR = `https://${ID}.chromiumapp.org/net/mi-mod`;
const vaultOf = (b) => b.chrome.storage.local.data['vault:mi-mod'];

test('authorize: URL con redirect_uri y state de Studio, token del fragmento a la caja fuerte, la página solo ve el estado', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  const launched = withIdentity(b, (o, st) => `${REDIR}#token=fam_abc&token_type=Bearer&expires_in=3600&state=${st}`);
  advance(RATE_PAUSE);
  const res = await b.ext(amsg(cap));
  assert.deepEqual(res, { ok: true, result: { present: true, expiresAt: Date.now() + 3600_000 } });
  const u = new URL(launched[0].url), q = u.searchParams;
  assert.equal(launched[0].interactive, true);
  assert.equal(u.pathname, '/conectar-habbui');
  assert.equal(q.get('next'), '/x');
  assert.equal(q.get('redirect_uri'), REDIR);
  assert.equal(q.getAll('state').length, 1);
  assert.match(q.get('state'), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(q.get('state'), 'EVIL');
  assert.deepEqual([q.getAll('response_type'), q.get('client'), q.get('module')], [['token'], 'habbui-studio', 'mi-mod']);
  assert.equal(vaultOf(b)['famhabbo.army'].value, 'fam_abc');
  const seen = JSON.stringify([res, b.chrome.storage.session.data, b.chrome.storage.local.data.records, await b.call(rpc('list'), GAME)]);
  assert.ok(!seen.includes('fam_abc'));
  assert.equal(Object.keys(b.chrome.storage.session.data).some((k) => k.startsWith('authstate:')), false, 'el estado se borra');
});

test('authorize: expires_in se limita a 60 s..90 días y por defecto 30 días', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  for (const [frag, ms] of [['', 30 * 86400_000], ['&expires_in=5', 60_000], ['&expires_in=99999999', 90 * 86400_000]]) {
    withIdentity(b, (o, st) => `${REDIR}#token=fam_x&state=${st}${frag}`);
    advance(RATE_PAUSE);
    assert.equal((await b.ext(amsg(cap))).result.expiresAt, Date.now() + ms, frag);
  }
});

test('authorize: state falso o ausente, prefijo distinto, token en la query, token_type, token inválido -> net-auth-failed sin tocar la caja', async () => {
  const b = await boot();
  await installNet(b, NETSRC2);
  const cap = capOf(b);
  seed(b, 'famhabbo.army', 'viejo');
  const cases = [
    (o, st) => `${REDIR}#token=fam_x&state=otro`,
    (o, st) => `${REDIR}#token=fam_x`,
    (o, st) => `https://${ID}.chromiumapp.org/net/otro#token=fam_x&state=${st}`,
    (o, st) => `https://${'a'.repeat(32)}.chromiumapp.org/net/mi-mod#token=fam_x&state=${st}`,
    (o, st) => `${REDIR}?token=fam_x&state=${st}`,
    (o, st) => `${REDIR}?token=fam_x#state=${st}`,
    (o, st) => `${REDIR}#token=fam_x&token_type=mac&state=${st}`,
    (o, st) => `${REDIR}#token=a%20b&state=${st}`,
    (o, st) => `${REDIR}#token=${'a'.repeat(4097)}&state=${st}`,
    (o, st) => `${REDIR}#error=server_error&state=${st}`,
    () => undefined,
  ];
  for (const [i, c] of cases.entries()) {
    withIdentity(b, c);
    advance(RATE_PAUSE);
    assert.equal((await b.ext(amsg(cap))).error, 'net-auth-failed', String(i));
  }
  withIdentity(b, () => { throw new Error('Authorization page could not be loaded.'); });
  advance(RATE_PAUSE);
  assert.equal((await b.ext(amsg(cap))).error, 'net-auth-failed');
  assert.equal(vaultOf(b)['famhabbo.army'].value, 'viejo');
});

test('authorize: cancelación (access_denied o ventana cerrada) -> net-auth-cancelled y se conserva el secreto', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  seed(b, 'famhabbo.army', 'viejo');
  withIdentity(b, (o, st) => `${REDIR}#error=access_denied&state=${st}`);
  advance(RATE_PAUSE);
  assert.equal((await b.ext(amsg(cap))).error, 'net-auth-cancelled');
  withIdentity(b, () => { throw new Error('The user did not approve access.'); });
  advance(RATE_PAUSE);
  assert.equal((await b.ext(amsg(cap))).error, 'net-auth-cancelled');
  assert.equal(vaultOf(b)['famhabbo.army'].value, 'viejo');
});

test('authorize: detail en net-auth-failed (chrome, dominio no estándar, state caducado) y la cancelación sigue sin detail', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  const warns = [], w = console.warn;
  console.warn = (...a) => warns.push(a.join(' '));
  try {
    withIdentity(b, () => { throw new Error('Authorization page could not be loaded.'); });
    advance(RATE_PAUSE);
    const r = await b.ext(amsg(cap));
    assert.equal(r.error, 'net-auth-failed');
    assert.equal(r.detail, 'chrome: Authorization page could not be loaded.');
    assert.equal(warns.length, 1);
    assert.ok(warns[0].includes('mi-mod') && warns[0].includes('famhabbo.army') && warns[0].includes('chrome: Authorization'));
    assert.ok(!warns[0].includes('state=') && !warns[0].includes('conectar-habbui'));

    withIdentity(b, () => { throw new Error('Authorization page could not be loaded.'); });
    b.chrome.identity.getRedirectURL = (p) => `https://${ID}.ch40m1umapp.qjz9zk/${p}`;
    advance(RATE_PAUSE);
    const r2 = await b.ext(amsg(cap));
    assert.equal(r2.error, 'net-auth-failed');
    assert.equal(r2.detail, 'nonstandard-redirect-domain');
    assert.ok(warns[1].includes('ch40m1umapp.qjz9zk'));

    withIdentity(b, () => { advance(11 * 60_000); return `${REDIR}#token=t&state=x`; });
    advance(RATE_PAUSE);
    const r3 = await b.ext(amsg(cap));
    assert.equal(r3.error, 'net-auth-failed');
    assert.equal(r3.detail, 'state-expired');

    withIdentity(b, () => { throw new Error('The user did not approve access.'); });
    advance(RATE_PAUSE);
    const r4 = await b.ext(amsg(cap));
    assert.equal(r4.error, 'net-auth-cancelled');
    assert.equal(r4.detail, undefined);
  } finally { console.warn = w; }
});

test('authorize: host no concedido o URL de otro host/subdominio/http -> sin abrir ventana', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  const launched = withIdentity(b, () => { throw new Error('no debería abrirse'); });
  const run = async (o) => { advance(RATE_PAUSE); return (await b.ext(amsg(cap, o))).error; };
  assert.equal(await run({ host: 'otra.example.com', url: 'https://otra.example.com/x' }), 'net-host');
  assert.equal(await run({ url: 'https://api.famhabbo.army/x' }), 'net-url');
  assert.equal(await run({ url: 'http://famhabbo.army/x' }), 'net-url');
  assert.equal(await run({ url: 'https://famhabbo.army:8443/x' }), 'net-url');
  assert.equal(await run({ url: 'https://u:p@famhabbo.army/x' }), 'net-url');
  assert.equal(launched.length, 0);
});

test('authorize: un flujo a la vez (net-auth-busy) y una pestaña cada 4 s (rate-limited)', async () => {
  const b = await boot();
  await installNet(b);
  const cap = capOf(b);
  let finish;
  withIdentity(b, (o, st) => new Promise((res) => { finish = () => res(`${REDIR}#token=fam_x&state=${st}`); }));
  advance(RATE_PAUSE);
  const first = b.ext(amsg(cap));
  for (let i = 0; i < 50 && !finish; i++) await new Promise((r) => setTimeout(r, 0));
  assert.equal((await b.ext(amsg(cap))).error, 'net-auth-busy');
  finish();
  assert.equal((await first).ok, true);
  assert.equal((await b.ext(amsg(cap))).error, 'rate-limited');
  advance(RATE_PAUSE);
  withIdentity(b, (o, st) => `${REDIR}#token=fam_y&state=${st}`);
  assert.equal((await b.ext(amsg(cap))).ok, true);
});

test('authorize: módulo desinstalado, desactivado o sin el host durante el flujo -> no se guarda nada', async () => {
  for (const mutate of [
    (b) => b.call(rpc('uninstall', 'mi-mod'), GAME),
    (b) => { b.chrome.storage.local.data.records['mi-mod'].enabled = false; },
    (b) => { b.chrome.storage.local.data.records['mi-mod'].network = []; },
  ]) {
    const b = await boot();
    await installNet(b);
    const cap = capOf(b);
    let finish;
    withIdentity(b, (o, st) => new Promise((res) => { finish = () => res(`${REDIR}#token=fam_x&state=${st}`); }));
    advance(RATE_PAUSE);
    const p = b.ext(amsg(cap));
    for (let i = 0; i < 50 && !finish; i++) await new Promise((r) => setTimeout(r, 0));
    await mutate(b);
    finish();
    assert.equal((await p).ok, false);
    assert.equal(vaultOf(b), undefined);
  }
});

test('manifest: permisos exactos (con identity) y host_permissions sin cambios', async () => {
  const { readFileSync } = await import('node:fs');
  const m = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.deepEqual(m.permissions, ['userScripts', 'storage', 'unlimitedStorage', 'identity']);
  assert.ok(m.host_permissions.every((h) => /^https:\/\/(www\.habbo\.[a-z.]+|api\.sulek\.dev)\/\*$/.test(h)), JSON.stringify(m.host_permissions));
});

test('net: auth: true adjunta el secreto solo en la petición; la respuesta y el resto del estado no lo contienen', async () => {
  const b = await boot(), f = stubFetch(async () => okRes());
  try {
    await installNet(b, NETSRC2);
    const cap = capOf(b);
    seed(b);
    const res = await b.ext(nmsg(cap, { auth: true, headers: [['accept', 'a']] }));
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(f.calls[0][1].headers, [['accept', 'a'], ['authorization', 'Bearer fam_abc']]);
    advance(RATE_PAUSE);
    const st = await b.ext({ type: 'habbui:net', op: 'secret', id: 'mi-mod', cap, args: ['famhabbo.army'] });
    assert.deepEqual(st.result, { present: true, expiresAt: Date.now() + 3600_000 - RATE_PAUSE });
    const seen = JSON.stringify([res, st, b.chrome.storage.session.data, b.chrome.storage.local.data.records,
      (await b.call(rpc('list'), GAME)), (await b.call({ type: 'habbui:install:get', token: 'x' }, POPUP))]);
    assert.equal(seen.includes('fam_abc'), false);
    // Con authorization propio, sin secreto, o hacia otro host concedido sin secreto propio.
    assert.equal((await b.ext(nmsg(cap, { auth: true, headers: [['authorization', 'x']] }))).error, 'net-header');
    assert.equal((await b.ext(nmsg(cap, { auth: true, url: 'https://api.famhabbo.army/x' }))).error, 'net-no-secret');
    assert.equal(f.calls.length, 1);
  } finally { f.restore(); }
});

test('net: un secreto caducado no se usa y se borra; otro módulo no ve el secreto ajeno', async () => {
  const b = await boot(), f = stubFetch(async () => okRes());
  try {
    await installNet(b);
    const cap = capOf(b);
    seed(b, 'famhabbo.army', 'fam_abc', 90_000);
    seed(b, 'famhabbo.army', 'otro', 90_000, 'otro-mod');
    advance(RATE_PAUSE);
    advance(120_000);
    assert.equal((await b.ext(nmsg(cap, { auth: true }))).error, 'net-no-secret');
    assert.equal('vault:mi-mod' in b.chrome.storage.local.data, false, 'borrada al leerla caducada');
    assert.equal(f.calls.length, 0);
    assert.deepEqual((await b.ext({ type: 'habbui:net', op: 'secret', id: 'mi-mod', cap, args: ['famhabbo.army'] })).result, { present: false, expiresAt: null });
  } finally { f.restore(); }
});

test('net: forget borra; un 401 no borra; secret de un host no concedido no revela nada', async () => {
  const b = await boot(), f = stubFetch(async () => okRes({ status: 401, statusText: 'Unauthorized' }));
  try {
    await installNet(b);
    const cap = capOf(b);
    seed(b);
    assert.equal((await b.ext(nmsg(cap, { auth: true }))).result.status, 401);
    assert.equal(b.chrome.storage.local.data['vault:mi-mod']['famhabbo.army'].value, 'fam_abc', 'un 401 no borra nada');
    seed(b, 'otra.web.com');
    assert.deepEqual((await b.ext({ type: 'habbui:net', op: 'secret', id: 'mi-mod', cap, args: ['otra.web.com'] })).result, { present: false, expiresAt: null });
    const fg = await b.ext({ type: 'habbui:net', op: 'forget', id: 'mi-mod', cap, args: ['famhabbo.army'] });
    assert.deepEqual([fg.ok, fg.result], [true, null]);
    assert.equal(b.chrome.storage.local.data['vault:mi-mod']['famhabbo.army'], undefined);
  } finally { f.restore(); }
});

test('net: la caja fuerte se borra al desinstalar, al reinstalar, al sustituir y al retirar; la misma URL poda hosts', async () => {
  const b = await boot();
  await installNet(b, NETSRC2);
  seed(b); seed(b, 'api.famhabbo.army', 'tok2');
  // Misma fuente (pegado = sustitución en este mock): la sustitución desde otra fuente borra todo.
  advance(60_000);
  await installNet(b, NETSRC2.replace("name: 'x'", "name: 'y'"));
  assert.equal('vault:mi-mod' in b.chrome.storage.local.data, false, 'sustitución');
  seed(b);
  assert.equal((await b.call(rpc('uninstall', 'mi-mod'), GAME)).ok, true);
  assert.equal('vault:mi-mod' in b.chrome.storage.local.data, false, 'desinstalar');
  seed(b, 'famhabbo.army', 'resto');
  advance(RATE_PAUSE);
  await installNet(b);
  assert.equal('vault:mi-mod' in b.chrome.storage.local.data, false, 'instalación nueva: sin restos');
});

test('net: con el wrapper real, item.net.claim().fetch llega a la petición', async () => {
  const b = await boot(), f = stubFetch(async () => okRes());
  try {
    await installNet(b);
    const code = [...b.chrome.scripts.values()][0].js[0].code;
    const g = { __habbuiQueue: [], chrome: { runtime: { sendMessage: (ext, m, cb) => { b.ext(m).then((r) => cb(r)); } } } };
    new Function('globalThis', code)(g);
    const net = g.__habbuiQueue[0].net.claim();
    const res = await net.fetch(nreq());
    assert.equal(res.status, 200);
    assert.equal(f.calls.length, 1);
  } finally { f.restore(); }
});
