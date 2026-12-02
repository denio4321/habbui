// Lógica pura del gestor de módulos de Studio: wrap(), validación del remitente del RPC, política de instalación y guarda.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load.mjs';
import { findForbidden } from '../scripts/guard.mjs';
import { makeBridge, rpcOps } from '../scripts/bridge.mjs';
import { parseKeysFile, loadRegistryConfig, findDevLeaks, PROD_ORIGIN } from '../scripts/registry-keys.mjs';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { wrap } = await loadTs('lib/wrap.ts');
const P = await loadTs('lib/policy.ts');
const W = await loadTs('lib/welcome.ts');

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const W_OPTS = { cap: 'CAPSECRETO', extId: ID };

test('wrap(): empuja { id, factory } a la cola y cierra bien aunque el módulo acabe en un comentario', () => {
  const code = wrap('hola', 'Habbui.modules.register({ id: "hola", setup() {} }) // fin', W_OPTS);
  assert.match(code, /^\(function\(c\)\{\(globalThis\.__habbuiQueue \|\|= \[\]\)\.push\(\{id:"hola", storage:c\.storage, net:c\.net, factory: function\(Habbui, module, exports\)\{"use strict";\n/);
  assert.ok(code.includes('// fin\n}});})('));
  assert.ok(code.endsWith('//# sourceURL=habbui-module-hola.js'));
  // Es JavaScript válido y, ejecutado, deja la fábrica en la cola sin tocar el módulo.
  const g = {};
  new Function('globalThis', code)(g);
  assert.equal(g.__habbuiQueue.length, 1);
  assert.equal(g.__habbuiQueue[0].id, 'hola');
  assert.equal(g.__habbuiQueue[0].fresh, undefined);
  const regs = [];
  g.__habbuiQueue[0].factory({ modules: { register: (d) => regs.push(d) } }, { exports: {} }, {});
  assert.equal(regs[0].id, 'hola');
});

test('wrap(): fresh solo en la inyección en caliente y el id se escapa', () => {
  const g = {};
  new Function('globalThis', wrap('a"b\\c', '', { fresh: true, ...W_OPTS }))(g);
  assert.equal(g.__habbuiQueue[0].id, 'a"b\\c');
  assert.equal(g.__habbuiQueue[0].fresh, true);
  assert.equal(typeof g.__habbuiQueue[0].factory, 'function');
});

test('wrap(): el elemento trae storage y net de un solo uso, y el secreto no escapa', () => {
  const sent = [];
  const g = { chrome: { runtime: { lastError: undefined, sendMessage: (x, m, cb) => { sent.push([x, m]); cb({ ok: true, result: 1 }); } } } };
  new Function('globalThis', wrap('hola', '', W_OPTS))(g);
  const it = g.__habbuiQueue[0];
  assert.deepEqual(Object.keys(it).sort(), ['factory', 'id', 'net', 'storage']);
  for (const fn of [it.factory, it.storage.claim, it.net.claim]) assert.ok(!String(fn).includes('CAPSECRETO'));
  const n = it.net.claim();
  assert.throws(() => it.net.claim(), /net-claimed/);
  assert.deepEqual(Object.keys(n).sort(), ['authorize', 'fetch', 'forget', 'secret']);
  for (const fn of Object.values(n)) assert.ok(!String(fn).includes('CAPSECRETO'));
  assert.ok(Object.isFrozen(n) && Object.isFrozen(it.net));
  it.storage.claim();
  assert.throws(() => it.storage.claim(), /storage-claimed/);
  return Promise.all([n.fetch({ url: 'https://a.example.com' }), n.secret('a.example.com')]).then(() => {
    assert.equal(sent[0][1].type, 'habbui:net');
    assert.equal(sent[0][1].op, 'fetch');
    assert.equal(sent[1][1].op, 'secret');
    assert.equal(sent[0][1].id, 'hola');
    assert.equal(sent[0][1].cap, 'CAPSECRETO');
  });
});

test('wrap(): usa la cola existente en vez de crear otra', () => {
  const q = [];
  const g = { __habbuiQueue: q };
  new Function('globalThis', wrap('x', '', W_OPTS))(g);
  assert.equal(g.__habbuiQueue, q);
  assert.equal(q.length, 1);
});

test('remitente del RPC: solo esta extensión y solo páginas https de Habbo', () => {
  const ok = { id: ID, url: 'https://www.habbo.es/client/abc', tab: { id: 3 } };
  assert.equal(P.isHabboSender(ok, ID), true);
  for (const host of P.HABBO_HOSTS) assert.equal(P.isHabboSender({ id: ID, url: `https://${host}/x` }, ID), true, host);
  assert.equal(P.isHabboSender({ ...ok, id: 'otra' }, ID), false, 'otra extensión');
  assert.equal(P.isHabboSender({ url: ok.url }, ID), false, 'sin id');
  assert.equal(P.isHabboSender({ id: ID, url: 'https://evil.example/' }, ID), false);
  assert.equal(P.isHabboSender({ id: ID, url: 'https://www.habbo.es.evil.example/' }, ID), false);
  assert.equal(P.isHabboSender({ id: ID, url: 'https://evil.example/www.habbo.es/' }, ID), false);
  assert.equal(P.isHabboSender({ id: ID, url: 'http://www.habbo.es/' }, ID), false, 'http');
  assert.equal(P.isHabboSender({ id: ID, url: 'https://habbo.es/' }, ID), false, 'sin www');
  assert.equal(P.isHabboSender({ id: ID, url: 'not a url' }, ID), false);
  assert.equal(P.isHabboSender({ id: ID }, ID), false);
  assert.equal(P.isHabboSender(undefined, ID), false);
  assert.equal(P.isHabboSender({ id: '', url: ok.url }, ''), false, 'id de runtime vacío');
});

test('remitente de install.html: solo la página de la extensión, con o sin token', () => {
  const page = `chrome-extension://${ID}/install.html`;
  assert.equal(P.isInstallPageSender({ id: ID, url: page }, ID, page), true);
  assert.equal(P.isInstallPageSender({ id: ID, url: `${page}#token` }, ID, page), true);
  assert.equal(P.isInstallPageSender({ id: ID, url: `${page}?x=1` }, ID, page), true);
  assert.equal(P.isInstallPageSender({ id: ID, url: `${page}.evil` }, ID, page), false);
  assert.equal(P.isInstallPageSender({ id: ID, url: `chrome-extension://${ID}/other.html` }, ID, page), false);
  assert.equal(P.isInstallPageSender({ id: 'otra', url: page }, ID, page), false);
  assert.equal(P.isInstallPageSender({ id: ID, url: 'https://www.habbo.es/' }, ID, page), false, 'una página de Habbo no es install.html');
});

test('operaciones del RPC: lista cerrada', () => {
  for (const op of ['fetch', 'install', 'uninstall', 'list', 'checkUpdates', 'applyUpdate', 'status', 'openSettings', 'openWelcome']) assert.equal(P.isRpcOp(op), true, op);
  for (const op of ['confirm', 'habbui:install:confirm', '__proto__', 'constructor', '', 5, null]) assert.equal(P.isRpcOp(op), false, String(op));
});

test('habbui:fetch sigue restringido a api.sulek.dev/releases/', () => {
  assert.equal(P.isAllowedFetchUrl('https://api.sulek.dev/releases/PRODUCTION-1/messages.json'), true);
  for (const u of ['https://api.sulek.dev/other', 'https://api.sulek.dev/releases', 'http://api.sulek.dev/releases/x', 'https://api.sulek.dev.evil.example/releases/x',
    'https://evil.example/https://api.sulek.dev/releases/', 'https://user@api.sulek.dev/releases/x', 'https://api.sulek.dev/releases/../admin', 'file:///etc/passwd', '', null, undefined, 3]) {
    assert.equal(P.isAllowedFetchUrl(u), false, String(u));
  }
});

const SRC = `Habbui.modules.register({ id: 'mi-mod', name: 'Mi módulo', version: '1.2.0', setup() {} })`;

test('instalar: la página no puede colar código en un módulo de URL ni saltarse el consentimiento', () => {
  const req = P.parseInstallRequest({ source: 'código falso', origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' });
  assert.equal(req.items[0].source, undefined, 'de una URL el código lo baja el service worker');
  const item = P.buildReviewItem(req.items[0], SRC, true, undefined);
  assert.equal(item.needsConsent, true);
  assert.equal(item.replacesOrigin, undefined);
  assert.deepEqual([item.id, item.name, item.version], ['mi-mod', 'Mi módulo', '1.2.0']);
});

test('instalar: la casilla se omite solo con código bajado del catálogo oficial o de la misma URL ya instalada', () => {
  // 1: nada es «oficial»: una URL del catálogo pide la misma casilla que cualquier otra.
  const official = { origin: 'u', kind: 'catalog', url: 'https://habbui.deniolabs.dev/modules/fluidos.js' };
  assert.equal(P.buildReviewItem(official, SRC, true).needsConsent, true);
  assert.equal('official' in P.buildReviewItem(official, SRC, true), false);
  assert.equal(P.buildReviewItem(official, SRC, true, { url: official.url }).needsConsent, false, 'la misma URL ya instalada sigue igual para todos');
  // Mismo código y URL oficial, pero entregado por la página: consentimiento.
  assert.equal(P.buildReviewItem({ ...official, source: SRC }, SRC, false).needsConsent, true);
  const third = { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' };
  assert.equal(P.buildReviewItem(third, SRC, true, { url: 'https://x.test/m.js', version: '1.0.0' }).needsConsent, false, 'actualización de la misma URL');
  assert.equal(P.buildReviewItem(third, SRC, true, { url: 'https://otro.test/m.js' }).needsConsent, true, 'otra URL');
  assert.equal(P.buildReviewItem(third, SRC, true, { url: 'https://x.test/m.js', version: '1.0.0' }).prevVersion, '1.0.0');
  // Archivo y código pegado: la página puede repetir el origen que quiera.
  for (const kind of ['file', 'paste']) assert.equal(P.buildReviewItem({ origin: 'archivo m.js', kind, source: SRC }, SRC, false, { origin: 'archivo m.js' }).needsConsent, true, kind);
});

test('instalar: id ilegible, no válido o de un módulo integrado se rechaza', () => {
  const it = { origin: 'x', kind: 'paste', source: '' };
  assert.throws(() => P.buildReviewItem(it, 'const id = "x"; Habbui.modules.register({ id, setup() {} })', false), /no se encontró el id/);
  assert.throws(() => P.buildReviewItem(it, `Habbui.modules.register({ id: '../x y', setup() {} })`, false), /no válido/);
  assert.throws(() => P.buildReviewItem(it, `Habbui.modules.register({ id: 'packet-logger', setup() {} })`, false), /integrado/);
  assert.throws(() => P.buildReviewItem(it, `Habbui.modules.register({ id: 'packet-injector', setup() {} })`, false), /integrado/);
  assert.deepEqual(P.RESERVED_IDS, ['packet-logger', 'packet-injector']);
  // El inspector de sala ya no es integrado: se instala desde el catálogo.
  assert.equal(P.buildReviewItem(it, `Habbui.modules.register({ id: 'room-inspector', setup() {} })`, false).id, 'room-inspector');
});

test('instalar: forma de la petición', () => {
  assert.throws(() => P.parseInstallRequest(null), /inválida/);
  assert.throws(() => P.parseInstallRequest({ origin: 'x', kind: 'paste' }), /falta el código/);
  assert.throws(() => P.parseInstallRequest({ origin: 'x', kind: 'url', url: 'http://x.test/a.js' }), /https/);
  assert.throws(() => P.parseInstallRequest({ origin: 'x', kind: 'paste', source: 'x'.repeat(P.MAX_SOURCE + 1) }), /demasiado grande/);
  assert.throws(() => P.parseInstallRequest({ batch: [] }), /no hay módulos/);
  assert.throws(() => P.parseInstallRequest({ batch: Array.from({ length: P.MAX_BATCH + 1 }, () => ({ source: 'x' })) }), /demasiados/);
  const b = P.parseInstallRequest({ batch: [{ source: SRC, origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' }] });
  assert.equal(b.batch, true);
  assert.equal(b.items[0].source, SRC, 'en el lote el código viene de la página y se revisa entero');
  // C1: en el lote la URL que dice la página se descarta y el tipo no puede ser url/catalog.
  assert.equal(b.items[0].url, undefined);
  assert.equal(b.items[0].kind, 'paste');
  // En el lote nada se baja: siempre pide consentimiento, aunque la URL sea la oficial, y no queda URL.
  const r = P.buildReviewItem({ ...b.items[0], url: 'https://habbui.deniolabs.dev/modules/a.js', kind: 'catalog' }, SRC, false);
  assert.equal(r.needsConsent, true);
  assert.equal(r.url, undefined);
  assert.equal(r.kind, 'paste');
});

test('I2: el origen que se enseña es una etiqueta fija; el nombre de archivo se limpia y trunca', () => {
  const paste = P.parseInstallRequest({ source: SRC, origin: 'https://fiable.example/oficial', kind: 'paste', url: 'https://x.test/a.js' }).items[0];
  assert.deepEqual([paste.origin, paste.kind, paste.url], ['Código pegado', 'paste', undefined]);
  const file = P.parseInstallRequest({ source: SRC, origin: 'archivo C:\\temp\\mi\u202emod.js', kind: 'file' }).items[0];
  assert.equal(file.origin, 'Archivo «mimod.js»');
  assert.ok(P.parseInstallRequest({ source: SRC, origin: `archivo ${'a'.repeat(200)}.js`, kind: 'file' }).items[0].origin.length < 80);
});

test('URLs: se normalizan y lo oficial se compara por origen y ruta', () => {
  assert.equal(P.normalizeUrl('https://x.test/a/../m.js#f'), 'https://x.test/m.js');
  assert.equal(P.normalizeUrl('https://u:p@x.test/m.js'), undefined);
  assert.equal(P.versionLt('0.1.9', '0.2.0'), true);
  assert.equal(P.versionLt('0.2.0', '0.2.0'), false);
});

test('guarda del build: detecta new Function, eval( y habbui:hot, y no falsea con palabras parecidas', () => {
  assert.deepEqual(findForbidden('a=new Function("x")'), ['new Function']);
  assert.deepEqual(findForbidden('x;eval("1")'), ['eval(']);
  assert.deepEqual(findForbidden('{type:"habbui:hot"}'), ['habbui:hot']);
  assert.deepEqual(findForbidden('const r = retrieval(1); medieval(2); obj.eval(3); x.evaluate(4)'), []);
  assert.deepEqual(findForbidden('const a = 1;'), []);
  assert.deepEqual(findForbidden('x=Function("return 1")'), ['Function(']);
  assert.deepEqual(findForbidden('(0,eval)("1")'), ['(0,eval)']);
  assert.deepEqual(findForbidden('setTimeout("a()",1)'), ['setTimeout/setInterval con texto']);
  assert.deepEqual(findForbidden('importScripts("x")'), ['importScripts(']);
  assert.deepEqual(findForbidden('await import("x")'), ['import(']);
  assert.deepEqual(findForbidden('setTimeout(()=>1,5); isFunction(1); x.Function(2); reimport(3)'), []);
});

test('bienvenida: estado según lo que ven el worker y la página, y la sospecha de reinicio tras volver', () => {
  const now = 100_000;
  assert.equal(W.welcomeStatus({ swOn: false, pageOn: false, now }), 'waiting');
  assert.equal(W.welcomeStatus({ swOn: true, pageOn: false, now }), 'on');
  assert.equal(W.welcomeStatus({ swOn: true, pageOn: true, now }), 'on');
  assert.equal(W.welcomeStatus({ swOn: false, pageOn: true, now }), 'reload', 'la página ya lo ve y el worker no');
  assert.equal(W.welcomeStatus({ swOn: false, pageOn: false, returnedAt: now - 1000, now }), 'waiting', 'recién vuelto: aún hay margen');
  assert.equal(W.welcomeStatus({ swOn: false, pageOn: false, returnedAt: now - W.RELOAD_GRACE_MS, now }), 'reload');
  assert.equal(W.welcomeStatus({ swOn: true, pageOn: false, returnedAt: now - 60_000, now }), 'on');
});

test('_locales: etiqueta exacta del interruptor y todas las claves de la guía en los tres idiomas', async () => {
  const { readFileSync } = await import('node:fs');
  const { USER_SCRIPTS_LABELS, userScriptsLabel } = await import('habbui/modules/peek');
  const load = (l) => JSON.parse(readFileSync(new URL(`../_locales/${l}/messages.json`, import.meta.url), 'utf8'));
  const en = load('en'), es = load('es'), pt = load('pt_BR');
  assert.equal(en.userScriptsLabel.message, USER_SCRIPTS_LABELS.en);
  assert.equal(es.userScriptsLabel.message, USER_SCRIPTS_LABELS.es);
  assert.equal(pt.userScriptsLabel.message, USER_SCRIPTS_LABELS.pt);
  assert.equal(userScriptsLabel('es-ES'), es.userScriptsLabel.message);
  for (const k of Object.keys(en)) { assert.ok(es[k], `es.${k}`); assert.ok(pt[k], `pt_BR.${k}`); }
  for (const m of [en, es, pt]) assert.ok(m.step2Title.placeholders.label);
  assert.ok(es.appDesc.message.length <= 132);
});

// ---- puente (mundo aislado): se ejecuta el código generado con un window/chrome/navigator simulados
async function runBridge({ activation = true, send, channel = 'canal-a' } = {}) {
  const ops = await rpcOps();
  const src = await makeBridge(channel, ops);
  const posted = [];
  const handlers = [];
  const win = { addEventListener: (t, fn) => { if (t === 'message') handlers.push(fn); }, postMessage: (m) => posted.push(m) };
  const sent = [];
  const chrome = {
    runtime: { id: 'x', sendMessage: (m) => { sent.push(m); return send(m); }, onMessage: { addListener() {} } },
  };
  new Function('window', 'chrome', 'navigator', 'location', src)(win, chrome, { userActivation: { get isActive() { return activation; } } }, { origin: 'https://www.habbo.es' });
  const call = async (data) => {
    for (const h of handlers) h({ source: win, origin: 'https://www.habbo.es', data });
    await new Promise((r) => setTimeout(r, 0));
  };
  return { call, posted, sent, ops };
}
const msg = (op, extra = {}) => ({ type: 'habbui:rpc', id: 'i1', channel: 'canal-a', op, args: [], ...extra });

test('puente: la lista de operaciones sale de RPC_OPS (una sola fuente)', async () => {
  const { ops } = await runBridge({ send: async () => ({ ok: true }) });
  assert.deepEqual(ops, [...P.RPC_OPS]);
  assert.ok(ops.includes('openWelcome'));
});

test('puente: solo atiende su canal y las operaciones conocidas', async () => {
  const b = await runBridge({ send: async () => ({ ok: true, result: 1 }) });
  await b.call(msg('status', { channel: 'otro-canal' }));
  assert.equal(b.sent.length, 0);
  assert.equal(b.posted.length, 0, 'otra copia de Studio: ni se reenvía ni se contesta');
  await b.call(msg('inventada'));
  assert.deepEqual(b.posted.at(-1), { type: 'habbui:rpc:done', id: 'i1', channel: 'canal-a', ok: false, error: 'unknown-op' });
  await b.call(msg('status'));
  assert.equal(b.sent.length, 1);
  assert.deepEqual(b.posted.at(-1), { type: 'habbui:rpc:done', id: 'i1', channel: 'canal-a', ok: true, result: 1 });
});

test('puente: instalar, desinstalar, actualizar y abrir páginas exigen un gesto del usuario', async () => {
  const b = await runBridge({ activation: false, send: async () => ({ ok: true }) });
  for (const op of ['install', 'uninstall', 'applyUpdate', 'openSettings', 'openWelcome']) {
    await b.call(msg(op));
    assert.equal(b.posted.at(-1).error, 'needs-gesture', op);
  }
  assert.equal(b.sent.length, 0, 'sin gesto no llega nada al service worker');
  for (const op of ['status', 'list', 'checkUpdates', 'fetch']) { await b.call(msg(op)); assert.equal(b.posted.at(-1).ok, true, op); }
  const g = await runBridge({ activation: true, send: async () => ({ ok: true }) });
  await g.call(msg('install'));
  assert.equal(g.sent.length, 1);
});

test('puente huérfano: «Extension context invalidated» responde stale al momento (síncrono o asíncrono)', async () => {
  const sync = await runBridge({ send: () => { throw new Error('Extension context invalidated.'); } });
  await sync.call(msg('status'));
  assert.deepEqual(sync.posted.at(-1), { type: 'habbui:rpc:done', id: 'i1', channel: 'canal-a', ok: false, error: 'stale' });
  const asyncp = await runBridge({ send: () => Promise.reject(new Error('Extension context invalidated.')) });
  await asyncp.call(msg('list'));
  assert.equal(asyncp.posted.at(-1).error, 'stale');
  const other = await runBridge({ send: () => Promise.reject(new Error('boom')) });
  await other.call(msg('list'));
  assert.equal(other.posted.at(-1).error, 'boom');
  const none = await runBridge({ send: async () => undefined });
  await none.call(msg('list'));
  assert.equal(none.posted.at(-1).error, 'sin respuesta');
});

test('mensajes de error en español para cada código del puente y del worker', async () => {
  const { friendlyError, HostError } = await loadTs('module-host.ts');
  const cases = [
    ['stale', /se ha actualizado: recarga el juego/], ['needs-gesture', /Pulsa de nuevo/], ['rate-limited', /Demasiado rápido/],
    ['quota', /espacio/], ['QUOTA_BYTES quota exceeded', /espacio/], ['userscripts-off', /Allow User Scripts|secuencias de comandos del usuario|scripts de usuário/], ['needs-review', /revisar/], ['timeout', /no ha contestado a tiempo/],
    ['Failed to fetch', /CORS/], ['HTTP 404', /HTTP 404/], ['sin respuesta', /no ha contestado/], ['remitente no permitido', /no acepta/], ['unknown-op', /chrome:\/\/extensions/],
  ];
  for (const [code, re] of cases) assert.match(friendlyError(code), re, code);
  assert.equal(friendlyError('algo raro'), 'algo raro');
  const e = new HostError('stale');
  assert.equal(e.code, 'stale');
  assert.match(e.message, /recarga el juego/);
});

test('2: sustituir un módulo desde otra fuente no se presenta como actualización', () => {
  const third = { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' };
  const r = P.buildReviewItem(third, SRC, true, { url: 'https://otro.test/m.js', version: '1.0.0' });
  assert.deepEqual([r.updating, r.replacesOrigin, r.needsConsent], [true, 'https://otro.test/m.js', true]);
  assert.equal(P.buildReviewItem(third, SRC, true, { url: 'https://x.test/m.js' }).replacesOrigin, undefined);
  assert.equal(P.buildReviewItem({ origin: 'Código pegado', kind: 'paste', source: SRC }, SRC, false, { origin: 'Archivo «a.js»' }).replacesOrigin, 'Archivo «a.js»');
});

test('8: el nombre que pone el módulo se limpia y se recorta', () => {
  const src = `Habbui.modules.register({ id: 'n', name: '\u202eevil${'x'.repeat(100)}', setup() {} })`;
  const n = P.buildReviewItem({ origin: 'x', kind: 'paste' }, src, false).name;
  assert.ok(n.length <= 60 && !n.includes('\u202e'));
});

test('7: el tope del lote cabe en storage.session', () => {
  assert.ok(P.MAX_BATCH_TOTAL <= 3 * 1024 * 1024);
});

test('normalizeUrl: http solo para los orígenes de desarrollo que se le pasan', () => {
  assert.equal(P.normalizeUrl('http://localhost:5183/registry/modules/a.js'), undefined, 'en producción no hay orígenes http');
  assert.equal(P.normalizeUrl('http://localhost:5183/registry/modules/a.js', ['http://localhost:5183']), 'http://localhost:5183/registry/modules/a.js');
  assert.equal(P.normalizeUrl('http://localhost:5184/a.js', ['http://localhost:5183']), undefined, 'otro puerto');
  assert.equal(P.normalizeUrl('http://evil.test/a.js', ['http://localhost:5183']), undefined);
  assert.equal(P.normalizeUrl('http://u:p@localhost:5183/a.js', ['http://localhost:5183']), undefined, 'sin credenciales');
  assert.equal(P.normalizeUrl('https://x.test/a.js', ['http://localhost:5183']), 'https://x.test/a.js');
});

test('buildReviewItem guarda la huella, la anterior y la versión firmada', () => {
  const signed = { keyId: 'k1', version: '9.9.9', origin: 'https://registry.test' };
  const it = P.buildReviewItem({ origin: 'https://x.test/m.js', kind: 'catalog', url: 'https://x.test/m.js' }, SRC, true, { url: 'https://x.test/m.js', hash: 'ab' }, { sha256: 'cd', signed });
  assert.deepEqual([it.sha256, it.prevSha256, it.version, it.signed], ['cd', 'ab', '9.9.9', signed]);
});

const KEY = 'AAAcD08BRt1xBno04g_v-lH08mLqd-g3Wlju8hnfuJw';
const prodFile = (keys) => JSON.stringify({ origin: PROD_ORIGIN, keys });
const devFile = (keys, origin = 'http://localhost:5183') => JSON.stringify({ origin, keys });

test('parseKeysFile: forma de las claves y origin según sea el archivo de producción o el de desarrollo', () => {
  assert.deepEqual(parseKeysFile(prodFile([{ id: 'k1', publicKey: KEY }]), { dev: false }), { origin: PROD_ORIGIN, keys: [{ id: 'k1', publicKey: KEY }] });
  assert.deepEqual(parseKeysFile(prodFile([]), { dev: false }).keys, []);
  assert.throws(() => parseKeysFile(devFile([], 'http://localhost:5183'), { dev: false }), /origin/, 'origin http en producción');
  assert.throws(() => parseKeysFile(JSON.stringify({ origin: 'https://otro.test', keys: [] }), { dev: false }), /origin/);
  assert.throws(() => parseKeysFile(prodFile([{ id: 'k1', publicKey: 'AAAA' }]), { dev: false }), /32 bytes/, 'clave de otro tamaño');
  assert.throws(() => parseKeysFile(prodFile([{ id: 'k1', publicKey: `${KEY}+` }]), { dev: false }), /32 bytes/);
  assert.throws(() => parseKeysFile(prodFile([{ id: 'mal id', publicKey: KEY }]), { dev: false }), /id de clave/);
  assert.throws(() => parseKeysFile(prodFile([{ id: 'k1', publicKey: KEY }, { id: 'k1', publicKey: KEY }]), { dev: false }), /repetido/);
  assert.throws(() => parseKeysFile('{ no es json', { dev: false }), /no válido/);
  assert.deepEqual(parseKeysFile(devFile([{ id: 'hb-dev', publicKey: KEY }]), { dev: true }).origin, 'http://localhost:5183');
  assert.equal(parseKeysFile(devFile([], 'http://127.0.0.1:5183'), { dev: true }).origin, 'http://127.0.0.1:5183');
  assert.throws(() => parseKeysFile(devFile([], 'http://evil.test:5183'), { dev: true }), /origin/);
  assert.throws(() => parseKeysFile(devFile([], PROD_ORIGIN), { dev: true }), /origin/);
});

test('loadRegistryConfig: sin claves, release falla y sin release avisa; dev suma el archivo local', () => {
  const dir = mkdtempSync(join(tmpdir(), 'habbui-keys-'));
  try {
    const warnings = [];
    const warn = (m) => warnings.push(m);
    writeFileSync(join(dir, 'registry-keys.json'), prodFile([]));
    assert.throws(() => loadRegistryConfig({ dev: false, release: true, dir, warn }), /packages\/studio\/registry-keys\.json no tiene claves: añade la clave pública de producción/);
    assert.deepEqual(loadRegistryConfig({ dev: false, release: false, dir, warn }), []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no tiene claves/);
    // Con claves de producción: sin avisos y release vale.
    writeFileSync(join(dir, 'registry-keys.json'), prodFile([{ id: 'k1', publicKey: KEY }]));
    assert.deepEqual(loadRegistryConfig({ dev: false, release: true, dir, warn }), [{ origin: PROD_ORIGIN, keys: [{ id: 'k1', publicKey: KEY }] }]);
    assert.equal(warnings.length, 1);
    // El archivo de desarrollo solo se lee en dev, y nunca en un build de la tienda.
    writeFileSync(join(dir, 'registry-keys.dev.json'), devFile([{ id: 'hb-dev', publicKey: KEY }]));
    assert.equal(loadRegistryConfig({ dev: false, release: true, dir, warn }).length, 1);
    assert.deepEqual(loadRegistryConfig({ dev: true, release: false, dir, warn }).map((c) => c.origin), [PROD_ORIGIN, 'http://localhost:5183']);
    // Un archivo de producción con origin http no es válido.
    writeFileSync(join(dir, 'registry-keys.json'), devFile([{ id: 'k1', publicKey: KEY }]));
    assert.throws(() => loadRegistryConfig({ dev: false, release: true, dir, warn }), /origin/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('findDevLeaks: localhost, 127.0.0.1 y registry-keys.dev en un bundle', () => {
  assert.deepEqual(findDevLeaks('const a = 1; fetch("https://habbui.deniolabs.dev/registry/")'), []);
  assert.deepEqual(findDevLeaks('x="http://localhost:5183"'), ['/localhost/']);
  assert.deepEqual(findDevLeaks('x="http://127.0.0.1:5183"'), [String(/127\.0\.0\.1/)]);
  assert.deepEqual(findDevLeaks('// registry-keys.dev.json'), [String(/registry-keys\.dev/)]);
  assert.equal(findDevLeaks('localhost 127.0.0.1 registry-keys.dev').length, 3);
});

test('buildReviewItem: hosts declarados, añadidos y quitados; sustitución no hereda', () => {
  const withNet = (...h) => `Habbui.modules.register({ id: 'mi-mod', name: 'M', version: '1.0.0', network: [${h.map((x) => `'${x}'`).join(', ')}], setup() {} })`;
  const it = { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' };
  const fresh = P.buildReviewItem(it, withNet('b.famhabbo.army', 'famhabbo.army'), true);
  assert.deepEqual([fresh.network, fresh.networkAdded, fresh.networkRemoved, fresh.needsNetConsent], [['b.famhabbo.army', 'famhabbo.army'], ['b.famhabbo.army', 'famhabbo.army'], [], true]);
  assert.equal(P.buildReviewItem(it, SRC, true).needsNetConsent, false);
  const same = { url: 'https://x.test/m.js', network: ['famhabbo.army'] };
  const upd = P.buildReviewItem(it, withNet('famhabbo.army', 'api.famhabbo.army'), true, same);
  assert.deepEqual([upd.networkAdded, upd.networkRemoved, upd.needsNetConsent], [['api.famhabbo.army'], [], true]);
  const shrink = P.buildReviewItem(it, withNet('famhabbo.army'), true, { ...same, network: ['famhabbo.army', 'x.famhabbo.army'] });
  assert.deepEqual([shrink.networkAdded, shrink.networkRemoved, shrink.needsNetConsent], [[], ['x.famhabbo.army'], false]);
  assert.equal(P.buildReviewItem(it, withNet('famhabbo.army'), true, { url: 'https://x.test/m.js' }).needsNetConsent, true, 'registro anterior sin network');
  assert.equal(P.buildReviewItem(it, withNet('famhabbo.army'), true, { url: 'https://otro.test/m.js', network: ['famhabbo.army'] }).needsNetConsent, true, 'sustitución');
  assert.throws(() => P.buildReviewItem(it, withNet('localhost'), true), /host no válido/);
});
