// Cola de módulos, host y migración. Se importan desde el paquete compilado: `npm run build` antes.
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ModuleStorage, burnQueue, StatsCollector, createViewGate, clampPos, fmtBytes, fmtDuration, ModuleManager, bindQueue, runModuleFactory, selectMigratable, UserScriptsOffError, normalizeModuleUrl, isUnderBase, isOfficialSource } from 'habbui/modules/core';
import { peekModule, peekNetwork, isNetworkHost, NETWORK_MAX, createToggleWatcher, userScriptsLabel, USER_SCRIPTS_LABELS, scanInvisibles } from 'habbui/modules/peek';

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => void store.set(k, String(v)),
  removeItem: (k) => void store.delete(k),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; },
};
beforeEach(() => { store.clear(); delete globalThis.__habbuiQueue; });

const factoryFor = (id) => (Habbui) => Habbui.modules.register({ id, name: id, setup() {} });
const tick = () => new Promise((r) => setImmediate(r));

function fakeHost(over = {}) {
  const calls = [];
  return {
    calls,
    install: async (req) => { calls.push(['install', req]); return { status: 'review' }; },
    uninstall: async (id) => { calls.push(['uninstall', id]); },
    list: async () => over.records ?? [],
    checkUpdates: async () => over.updates ?? [],
    applyUpdate: async (id) => { calls.push(['applyUpdate', id]); },
    status: async () => ({ userScripts: over.userScripts ?? true }),
  };
}

test('la cola procesa lo anterior al arranque y cada push posterior', () => {
  const seen = [];
  const g = { __habbuiQueue: [{ id: 'a' }, { id: 'b' }] };
  bindQueue(g, (it) => seen.push(it.id));
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(g.__habbuiQueue.length, 0);
  g.__habbuiQueue.push({ id: 'c' }, { id: 'd' });
  assert.deepEqual(seen, ['a', 'b', 'c', 'd']);
});

test('la cola se crea si no existe y un error no rompe el resto', () => {
  const seen = [];
  const g = {};
  const origError = console.error; console.error = () => {};
  try {
    bindQueue(g, (it) => { if (it.id === 'x') throw new Error('mal'); seen.push(it.id); });
    g.__habbuiQueue.push({ id: 'x' }, { id: 'y' });
  } finally { console.error = origError; }
  assert.deepEqual(seen, ['y']);
});

const recs = (...ids) => ids.map((id) => ({ id, name: id, origin: 'o', installedAt: 1 }));

test('módulo que llega antes de attach() y módulo que llega después (con host se espera a la lista del host)', async () => {
  globalThis.__habbuiQueue = [{ id: 'early', factory: factoryFor('early') }];
  const m = new ModuleManager();
  m.attach({ host: fakeHost({ records: recs('early', 'late') }) });
  assert.deepEqual(m.list().map((s) => s.definition.id), [], 'aún no se conoce la lista del host: se espera');
  await tick(); await tick();
  assert.deepEqual(m.list().map((s) => s.definition.id), ['early']);
  globalThis.__habbuiQueue.push({ id: 'late', factory: factoryFor('late') });
  assert.deepEqual(m.list().map((s) => s.definition.id), ['early', 'late']);
});

test('con host, un id que el host no tiene no se carga (ni antes ni después de la primera lectura)', async () => {
  globalThis.__habbuiQueue = [{ id: 'intruso', factory: factoryFor('intruso') }];
  const m = new ModuleManager();
  const origWarn = console.warn; console.warn = () => {};
  try {
    m.attach({ host: fakeHost({ records: recs('ok') }) });
    await tick(); await tick();
    globalThis.__habbuiQueue.push({ id: 'otro', factory: factoryFor('otro') }, { id: 'ok', factory: factoryFor('ok') });
    await tick(); await tick();
  } finally { console.warn = origWarn; }
  assert.deepEqual(m.list().map((s) => s.definition.id), ['ok']);
});

test('con host, un módulo instalado cuyo código nunca llega a la cola sale con su error y se puede quitar', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const old = Date.now() - 60_000;
  const host = fakeHost({ records: [{ id: 'roto', name: 'Roto', origin: 'o', installedAt: old }, { id: 'sano', name: 'Sano', origin: 'o', installedAt: old }] });
  const m = new ModuleManager();
  m.attach({ host });
  await tick(); await tick();
  globalThis.__habbuiQueue.push({ id: 'sano', factory: factoryFor('sano') });
  t.mock.timers.tick(3000);
  const roto = m.list().find((s) => s.definition.id === 'roto');
  assert.ok(roto, 'aparece aunque su script no llegara');
  assert.match(roto.definition.description, /No se pudo cargar: error en el código/);
  assert.throws(() => roto.definition.setup(), /no llegó a ejecutarse/);
  assert.equal(m.installed().some((r) => r.id === 'roto'), true, 'se puede desinstalar');
  m.uninstall('roto');
  assert.deepEqual(host.calls.at(-1), ['uninstall', 'roto']);
  assert.equal(m.list().some((s) => s.definition.id === 'roto'), false);
});

test('un error stale del host no se toma por interruptor apagado', async () => {
  const stale = Object.assign(new Error('Habbui Studio se ha actualizado: recarga el juego'), { code: 'stale' });
  const host = { ...fakeHost(), status: async () => { throw stale; }, list: async () => { throw stale; } };
  const m = new ModuleManager();
  const origWarn = console.warn; console.warn = () => {};
  try { m.attach({ host }); await tick(); await tick(); } finally { console.warn = origWarn; }
  await assert.rejects(m.install('x', 'pegado', { kind: 'paste' }), /se ha actualizado/);
});

test('fresh activa el módulo solo si el usuario no había elegido antes (salvo un módulo que dejó de ser integrado)', async () => {
  store.set('habbui:modules', JSON.stringify({ chosen: false, 'room-inspector': false }));
  const m = new ModuleManager();
  m.attach({ host: fakeHost({ records: recs('new', 'chosen', 'plain', 'room-inspector') }), movedModules: [{ id: 'room-inspector', name: 'Inspector', url: 'u' }] });
  await tick(); await tick();
  globalThis.__habbuiQueue.push({ id: 'room-inspector', factory: factoryFor('room-inspector'), fresh: true });
  assert.equal(m.isEnabled('room-inspector'), true, 'reinstalado a propósito: arranca activado');
  globalThis.__habbuiQueue.push(
    { id: 'new', factory: factoryFor('new'), fresh: true },
    { id: 'chosen', factory: factoryFor('chosen'), fresh: true },
    { id: 'plain', factory: factoryFor('plain') },
  );
  assert.equal(m.isEnabled('new'), true);
  assert.equal(m.isEnabled('chosen'), false);
  assert.equal(m.isEnabled('plain'), false);
});

test('un módulo cuyo id no coincide con el registrado queda en error y no se hace pasar por otro', async () => {
  const m = new ModuleManager();
  m.attach({ host: fakeHost({ records: recs('good') }) });
  await tick(); await tick();
  const origError = console.error; console.error = () => {};
  try { globalThis.__habbuiQueue.push({ id: 'good', factory: factoryFor('other') }); } finally { console.error = origError; }
  assert.deepEqual(m.list().map((s) => s.definition.id), ['good']);
  assert.throws(() => m.list()[0].definition.setup(), /declara el id/);
});

test('runFactory usa el shim con las exportaciones del SDK y registra', () => {
  const m = new ModuleManager();
  let sawHDirection = false;
  const def = m.runFactory((Habbui, module) => {
    sawHDirection = typeof Habbui.HDirection === 'object';
    module.exports = { id: 'viaexports', setup() {} };
  });
  assert.equal(sawHDirection, true);
  assert.equal(def.id, 'viaexports');
  assert.equal(def.name, 'viaexports');
  assert.equal(m.list().length, 1);
  assert.throws(() => runModuleFactory(() => {}), /no define un módulo/);
});

test('con host no se evalúa texto: install delega y evaluate rechaza', async () => {
  const m = new ModuleManager();
  let evaluated = 0;
  m.useEvaluator(() => { evaluated++; return { id: 'x', name: 'x', setup() {} }; });
  const host = fakeHost();
  m.attach({ host });
  const src = 'Habbui.modules.register({ id: "x", setup() {} })';
  const out = await m.install(src, 'código pegado', { kind: 'paste' });
  assert.equal(out, undefined);
  assert.deepEqual(host.calls.at(-1), ['install', { source: src, origin: 'código pegado', kind: 'paste' }]);
  assert.throws(() => m.evaluate('1'), /no se evalúan/);
  assert.equal(evaluated, 0);
  assert.equal(m.list().length, 0, 'nada se registra hasta que llega por la cola');
});

test('con host, una URL se manda sin código: descarga el host', async () => {
  const m = new ModuleManager();
  const host = fakeHost();
  m.attach({ host });
  await m.install('texto que la página no debería poder colar', 'https://x.test/m.js', { kind: 'url', url: 'https://x.test/m.js' });
  assert.deepEqual(host.calls.at(-1), ['install', { origin: 'https://x.test/m.js', kind: 'url', url: 'https://x.test/m.js' }]);
});

test('con host y el interruptor apagado, install falla sin llamar al host', async () => {
  const m = new ModuleManager();
  const host = fakeHost({ userScripts: false });
  m.attach({ host });
  await assert.rejects(m.install('x', 'pegado', { kind: 'paste' }), /UserScriptsOffError|«.+»/);
  assert.equal(host.calls.some((c) => c[0] === 'install'), false);
});

test('con host: lista, desinstalación y actualizaciones se delegan', async () => {
  const records = [{ id: 'r1', name: 'R1', origin: 'https://x.test/r1.js', kind: 'url', url: 'https://x.test/r1.js' }];
  const host = fakeHost({ records, updates: [{ id: 'r1', version: '2.0.0' }] });
  const m = new ModuleManager();
  m.attach({ host });
  await tick(); await tick();
  assert.deepEqual(m.installed().map((r) => r.id), ['r1']);
  assert.equal(m.installed()[0].source, '', 'el código no sale del host');
  await m.checkUpdates(true);
  assert.equal(m.hasUpdate('r1'), true);
  await m.applyUpdate('r1');
  assert.deepEqual(host.calls.at(-1), ['applyUpdate', 'r1']);
  assert.equal(m.hasUpdate('r1'), false);
  m.uninstall('r1');
  assert.deepEqual(host.calls.at(-1), ['uninstall', 'r1']);
  assert.equal(m.installed().length, 0);
});

test('con host no se vigilan archivos', async () => {
  const m = new ModuleManager();
  m.attach({ host: fakeHost() });
  await assert.rejects(m.watchFile('x'), /no está disponible/);
});

test('sin host, evaluate usa el evaluador configurado y sin él avisa', () => {
  const m = new ModuleManager();
  assert.throws(() => m.evaluate('1'), /habbui\/modules\/eval/);
  m.useEvaluator((src) => ({ id: src, name: src, setup() {} }));
  assert.equal(m.evaluate('abc').id, 'abc');
});

test('selectMigratable: descarta registros inválidos, los que el host ya tiene y duplicados', () => {
  const legacy = [
    { id: 'a', name: 'A', origin: 'https://x/a.js', source: 'code a', kind: 'url', installedAt: 1 },
    { id: 'b', source: 'code b' },
    { id: 'have', source: 'code' },
    { id: 'nosrc', source: '   ' },
    { source: 'sin id' },
    null,
    { id: 'a', name: 'A2', source: 'code a2' },
  ];
  const out = selectMigratable(legacy, ['have']);
  assert.deepEqual(out.map((r) => [r.id, r.name, r.source]), [['a', 'A2', 'code a2'], ['b', 'b', 'code b']]);
  assert.equal(out.find((r) => r.id === 'b').origin, 'migrado');
  assert.deepEqual(selectMigratable('basura', []), []);
});

test('migración: la clave antigua NO se borra; una marca con su huella dice que el host ya lo tiene todo', async () => {
  store.set('habbui:installed', JSON.stringify([{ id: 'a', source: 'x' }, { id: 'b', source: 'y' }]));
  const records = [{ id: 'a', name: 'a', origin: 'o' }];
  const host = fakeHost({ records });
  const m = new ModuleManager();
  m.attach({ host });
  await tick(); await tick();
  const marks = () => [...store.keys()].filter((k) => k.startsWith('habbui:migrated:'));
  assert.ok(store.has('habbui:installed'));
  assert.deepEqual(marks(), [], 'falta b: aún se ofrece migrar');
  records.push({ id: 'b', name: 'b', origin: 'o' });
  m.attach({ host }); // vuelve a leer la lista del host
  await tick(); await tick();
  assert.ok(store.has('habbui:installed'), 'la clave sigue ahí: la usa también el SDK suelto');
  assert.equal(marks().length, 1, 'migrados todos: queda una marca con la huella del contenido');
});

test('peekModule lee id, nombre y versión sin ejecutar', () => {
  assert.deepEqual(peekModule(`Habbui.modules.register({ id: 'x-1', name: "Mi X", version: '1.2.3', setup() {} })`), { id: 'x-1', name: 'Mi X', version: '1.2.3' });
  assert.deepEqual(peekModule('const a = 1'), { id: undefined, name: undefined, version: undefined });
});

test('etiqueta exacta del interruptor de Chrome por idioma', () => {
  assert.equal(userScriptsLabel('en-US'), 'Allow User Scripts');
  assert.equal(userScriptsLabel('es'), 'Permitir secuencias de comandos del usuario');
  assert.equal(userScriptsLabel('es-419'), USER_SCRIPTS_LABELS.es);
  assert.equal(userScriptsLabel('pt-BR'), 'Permitir scripts de usuário');
  assert.equal(userScriptsLabel('pt_PT'), 'Permitir scripts do utilizador');
  assert.equal(userScriptsLabel('tr'), 'Allow User Scripts');
  assert.equal(userScriptsLabel(undefined), 'Allow User Scripts');
  assert.match(new UserScriptsOffError('X').message, /«X»/);
});

// Temporizadores falsos: una cola de (retardo, función) que se avanza a mano.
function fakeTimers() {
  const q = []; let id = 0;
  return {
    q,
    setTimer: (fn, ms) => { q.push({ id: ++id, fn, ms }); return id; },
    clearTimer: (i) => { const k = q.findIndex((t) => t.id === i); if (k >= 0) q.splice(k, 1); },
    async next() { const t = q.shift(); if (!t) return undefined; t.fn(); await tick(); await tick(); return t.ms; },
  };
}

test('vigilante del interruptor: backoff 1,5 s -> 8 s, aviso solo en cambios y se detiene al activarse', async () => {
  const T = fakeTimers();
  let on = false; const changes = []; let checks = 0;
  const w = createToggleWatcher({ check: async () => { checks++; return on; }, onChange: (v) => changes.push(v), setTimer: T.setTimer, clearTimer: T.clearTimer });
  w.start(); await tick(); await tick();
  assert.deepEqual(changes, [false], 'primera respuesta');
  const waits = [T.q[0].ms];
  for (let i = 0; i < 6; i++) { await T.next(); waits.push(T.q[0].ms); }
  assert.deepEqual(waits, [1500, 2250, 3375, 5063, 7595, 8000, 8000]);
  assert.deepEqual(changes, [false], 'sin cambios no hay avisos');
  on = true;
  await T.next();
  assert.deepEqual(changes, [false, true]);
  assert.equal(T.q.length, 0, 'al activarse deja de preguntar');
  const before = checks;
  w.poke(); await tick(); await tick();
  assert.equal(checks, before + 1, 'poke() vuelve a comprobar una vez');
});

test('vigilante del interruptor: pausado con la pestaña oculta y poke() reanuda con el intervalo base', async () => {
  const T = fakeTimers();
  let visible = false, checks = 0;
  const w = createToggleWatcher({ check: async () => { checks++; return false; }, onChange() {}, visible: () => visible, setTimer: T.setTimer, clearTimer: T.clearTimer });
  w.start(); await tick();
  assert.equal(checks, 0, 'oculta: no pregunta');
  assert.equal(T.q.length, 0, 'ni programa nada');
  visible = true;
  w.poke(); await tick(); await tick();
  assert.equal(checks, 1);
  assert.equal(T.q[0].ms, 1500);
  await T.next(); await T.next();
  assert.equal(T.q[0].ms, 3375);
  w.poke(); await tick(); await tick();
  assert.equal(T.q.length, 1);
  assert.equal(T.q[0].ms, 1500, 'poke() reinicia el backoff');
  w.stop();
  assert.equal(T.q.length, 0);
});

test('vigilante del interruptor: un fallo de check() no rompe el bucle', async () => {
  const T = fakeTimers();
  let n = 0; const changes = []; const ticks = [];
  const w = createToggleWatcher({ check: async () => { if (++n === 1) throw new Error('sw dormido'); return true; }, onChange: (v) => changes.push(v), onTick: (v) => ticks.push(v), setTimer: T.setTimer, clearTimer: T.clearTimer });
  w.start(); await tick(); await tick();
  assert.deepEqual(changes, []);
  await T.next();
  assert.deepEqual(changes, [true]);
  assert.deepEqual(ticks, [undefined, true]);
});

test('puerta de redibujado: una ráfaga de eventos change con el mismo estado no recrea nada', () => {
  const gate = createViewGate();
  let draws = 0;
  const redraw = (key) => { if (gate.changed(key)) draws++; };
  redraw('waiting');
  for (let i = 0; i < 500; i++) redraw('waiting'); // 500 eventos `change` mientras fluyen paquetes
  assert.equal(draws, 1, 'los botones se crean una vez y el clic cae siempre en un nodo vivo');
  redraw('done');
  assert.equal(draws, 2);
  redraw('waiting');
  assert.equal(draws, 3, 'volver a un estado anterior sí redibuja');
  gate.reset();
  redraw('waiting');
  assert.equal(draws, 4);
});

test('estadísticas: anillo de 60 s, totales y bytes por segundo', () => {
  let t = 1_000_000_000_000;
  const c = new StatsCollector(() => t);
  c.push({ dir: 'in', id: 515, bytes: 40 });
  c.push({ dir: 'in', id: 515, bytes: 60 });
  c.push({ dir: 'out', id: 3320, bytes: 10 });
  t += 1000;
  c.push({ dir: 'in', id: 1, bytes: 5 });
  const s = c.snapshot();
  assert.equal(s.packetsIn.length, 60);
  assert.deepEqual([s.packetsIn.at(-2), s.packetsIn.at(-1), s.packetsOut.at(-2), s.bytesIn.at(-2), s.bytesIn.at(-1), s.bytesOut.at(-2)], [2, 1, 1, 100, 5, 10]);
  assert.deepEqual(s.totals, { packetsIn: 3, packetsOut: 1, bytesIn: 105, bytesOut: 10 });
  assert.equal(s.sessionMs, 1000);
  assert.equal(s.latency, undefined, 'sin ping medido no hay latencia');
  t += 59_000; // el primer segundo sale de la ventana de 60 s
  assert.equal(c.snapshot().packetsIn.reduce((a, b) => a + b, 0), 1);
  t += 120_000;
  assert.equal(c.snapshot().packetsIn.reduce((a, b) => a + b, 0), 0);
  assert.equal(c.snapshot().totals.packetsIn, 3, 'los totales de la sesión no caducan');
});

test('estadísticas: la latencia solo sale de un intercambio ping/respuesta medido', () => {
  let t = 5_000;
  const c = new StatsCollector(() => t);
  c.push({ dir: 'in', id: 636, bytes: 10 }); // respuesta sin petición: no cuenta
  assert.equal(c.snapshot().latency, undefined);
  c.push({ dir: 'out', id: 2103, bytes: 10 });
  t += 42;
  c.push({ dir: 'in', id: 636, bytes: 10 });
  t += 10;
  c.push({ dir: 'out', id: 2103, bytes: 10 });
  t += 58;
  c.push({ dir: 'in', id: 636, bytes: 10 });
  assert.deepEqual(c.snapshot().latency, { lastMs: 58, avgMs: 50, samples: 2 });
  // Con nombres conocidos que no son un ping, 2103/636 no se toman como latencia.
  const d = new StatsCollector(() => t, (dir, id) => false);
  d.push({ dir: 'out', id: 2103, bytes: 1 }); t += 5; d.push({ dir: 'in', id: 636, bytes: 1 });
  assert.equal(d.snapshot().latency, undefined);
});

test('ventana arrastrable: la posición se recorta dentro del marco', () => {
  const frame = { w: 1280, h: 800 }, size = { w: 360, h: 120 };
  assert.deepEqual(clampPos({ x: 50, y: 60 }, frame, size), { x: 50, y: 60 });
  assert.deepEqual(clampPos({ x: -30, y: -5 }, frame, size), { x: 0, y: 0 });
  assert.deepEqual(clampPos({ x: 5000, y: 5000 }, frame, size), { x: 920, y: 680 });
  assert.deepEqual(clampPos({ x: 10, y: 10 }, { w: 300, h: 100 }, size), { x: 0, y: 0 }, 'marco más pequeño que la ventana');
  assert.equal(fmtBytes(512), '512 B');
  assert.equal(fmtBytes(2048), '2.0 KB');
  assert.equal(fmtBytes(5 * 1048576), '5.0 MB');
  assert.equal(fmtDuration(65_000), '01:05');
  assert.equal(fmtDuration(3_725_000), '1:02:05');
});

// ---------- HB-01: sin host no se ejecuta nada guardado al arrancar ----------

const spyEvaluator = () => {
  const seen = [];
  return { seen, fn: (src) => { seen.push(src); const id = /id:\s*'([^']+)'/.exec(src)?.[1] ?? 'x'; return { id, name: id, version: '1.0.0', setup() {} }; } };
};
const SAVED = (id, extra = {}) => ({ id, name: id, version: '1.0.0', origin: 'código pegado', source: `register({ id: '${id}' })`, installedAt: 1, kind: 'paste', ...extra });

test('sin host: lo guardado no se evalúa al arrancar, queda pendiente y su estado guardado se conserva', async () => {
  store.set('habbui:installed', JSON.stringify([SAVED('a'), SAVED('b')]));
  store.set('habbui:modules', JSON.stringify({ a: true, b: true }));
  const ev = spyEvaluator();
  const m = new ModuleManager();
  m.useEvaluator(ev.fn);
  m.attach({});
  await tick();
  assert.equal(ev.seen.length, 0, 'ninguna evaluación');
  assert.deepEqual(m.savedPending().map((p) => [p.id, p.state]), [['a', 'pending'], ['b', 'pending']]);
  assert.equal(m.isEnabled('a'), false);
  assert.match(m.list().find((s) => s.definition.id === 'a').definition.description, /sin cargar en esta sesión/);
  // Tocar otro módulo guarda el estado sin pisar el `true` de los dormidos.
  m.register({ id: 'otro', name: 'otro', setup() {} });
  await m.enable('otro');
  assert.deepEqual(JSON.parse(store.get('habbui:modules')), { a: true, b: true, otro: true });
  // Activar un dormido sin menú no ejecuta nada.
  await m.enable('a');
  assert.equal(ev.seen.length, 0);
  assert.equal(m.isEnabled('a'), false);
});

test('sin host: instalar sobre un módulo dormido lo evalúa, lo activa y lo saca de la lista de pendientes', async () => {
  store.set('habbui:installed', JSON.stringify([SAVED('a')]));
  const ev = spyEvaluator();
  const m = new ModuleManager();
  m.useEvaluator(ev.fn);
  m.attach({});
  await m.install("register({ id: 'a' })", 'código pegado', { kind: 'paste' });
  assert.equal(ev.seen.length, 1);
  assert.deepEqual(m.savedPending(), []);
  assert.equal(m.isEnabled('a'), true);
  m.uninstall('a');
  assert.deepEqual(m.savedPending(), []);
});

test('con host nada de lo guardado en la página se carga ni queda pendiente', async () => {
  store.set('habbui:installed', JSON.stringify([SAVED('a')]));
  const m = new ModuleManager();
  m.attach({ host: fakeHost({ records: [] }) });
  await tick(); await tick();
  assert.deepEqual(m.savedPending(), []);
  assert.deepEqual(m.list(), []);
});

test('sin host: aplicar una actualización sin el menú abierto falla y no evalúa nada', async () => {
  store.set('habbui:installed', JSON.stringify([SAVED('a', { kind: 'url', origin: 'https://x.test/a.js', url: 'https://x.test/a.js', hash: 'viejo' })]));
  const ev = spyEvaluator();
  const m = new ModuleManager();
  m.useEvaluator(ev.fn);
  m.attach({});
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("register({ id: 'a' }) // nuevo", { status: 200 });
  try {
    await m.checkUpdates(true);
    assert.equal(m.hasUpdate('a'), true);
    await assert.rejects(m.applyUpdate('a'), /Abre el menú de Habbui/);
  } finally { globalThis.fetch = realFetch; }
  assert.equal(ev.seen.length, 0);
});

test('con host, un módulo retirado por el Market no se ejecuta y sale como retirado', async () => {
  const records = [{ id: 'malo', name: 'Malo', origin: 'o', installedAt: 1, revoked: { at: 5, version: '1.0.0' } }, { id: 'bueno', name: 'Bueno', origin: 'o', installedAt: 1 }];
  const m = new ModuleManager();
  m.attach({ host: fakeHost({ records }) });
  await tick(); await tick();
  globalThis.__habbuiQueue.push({ id: 'malo', factory: factoryFor('malo') }, { id: 'bueno', factory: factoryFor('bueno') });
  const malo = m.list().find((s) => s.definition.id === 'malo');
  assert.match(malo.definition.description, /Retirado por el Market/);
  assert.throws(() => malo.definition.setup(), /retirado por el Market/);
  assert.equal(m.list().find((s) => s.definition.id === 'bueno').definition.description, undefined);
  assert.equal(m.installed().find((r) => r.id === 'malo').revoked.at, 5);
});

// ---------- HB-03: fuente oficial ----------

test('normalizeModuleUrl: solo https sin credenciales; quita el fragmento', () => {
  assert.equal(normalizeModuleUrl('https://a.test/x.js#frag'), 'https://a.test/x.js');
  assert.equal(normalizeModuleUrl('HTTPS://A.test:443/x/../y.js'), 'https://a.test/y.js');
  for (const bad of ['http://a.test/x.js', 'https://u:p@a.test/x.js', 'https://u@a.test/x.js', 'javascript:alert(1)', 'nada', '', undefined, 3]) assert.equal(normalizeModuleUrl(bad), undefined, String(bad));
});

test('isUnderBase: mismo origin, dentro de la carpeta y sin barras codificadas', () => {
  const base = 'https://habbui.deniolabs.dev/modules/';
  assert.equal(isUnderBase('https://habbui.deniolabs.dev/modules/a.js', base), true);
  assert.equal(isUnderBase('https://habbui.deniolabs.dev/modules/../registry/modules/x.js', base), false);
  assert.equal(isUnderBase('https://habbui.deniolabs.dev/modules/%2e%2e/registry/x.js', base), false);
  assert.equal(isUnderBase('https://habbui.deniolabs.dev/modules/a%2Fb.js', base), false);
  assert.equal(isUnderBase('https://habbui.deniolabs.dev/modules/a%5cb.js', base), false);
  assert.equal(isUnderBase('https://habbui.deniolabs.dev.evil.test/modules/a.js', base), false);
  assert.equal(isUnderBase('http://habbui.deniolabs.dev/modules/a.js', base), false);
});

test('isOfficialSource: solo lo que viene del catálogo y cae bajo la base; lo tecleado nunca', () => {
  const base = 'https://habbui.deniolabs.dev/modules/';
  const u = 'https://habbui.deniolabs.dev/modules/a.js';
  assert.equal(isOfficialSource(u, { kind: 'catalog', url: u }, base), true);
  assert.equal(isOfficialSource(u, { kind: 'url', url: u }, base), false, 'tecleada');
  assert.equal(isOfficialSource(u, {}, base), false);
  assert.equal(isOfficialSource(u, { kind: 'catalog', url: u + '?x=1' }, base), false, 'origin y url distintos');
  const evil = 'https://habbui.deniolabs.dev/modules/../registry/modules/x.js';
  assert.equal(isOfficialSource(evil, { kind: 'catalog', url: evil }, base), false);
  const other = 'https://habbui.deniolabs.dev.evil.test/modules/a.js';
  assert.equal(isOfficialSource(other, { kind: 'catalog', url: other }, base), false);
});

// ---------- HB-05: invisibles ----------

test('scanInvisibles marca cada rango con su etiqueta y no cuenta un BOM inicial', () => {
  const cases = [['\u00AD', 'U+00AD'], ['\u061C', 'U+061C'], ['\u180E', 'U+180E'], ['\u200B', 'U+200B ZWSP'], ['\u200C', 'U+200C ZWNJ'], ['\u200D', 'U+200D ZWJ'],
    ['\u200E', 'U+200E LRM'], ['\u200F', 'U+200F RLM'], ['\u202A', 'U+202A LRE'], ['\u202B', 'U+202B RLE'], ['\u202C', 'U+202C PDF'], ['\u202D', 'U+202D LRO'],
    ['\u202E', 'U+202E RLO'], ['\u2060', 'U+2060 WJ'], ['\u2061', 'U+2061'], ['\u2066', 'U+2066 LRI'], ['\u2067', 'U+2067 RLI'], ['\u2068', 'U+2068 FSI'],
    ['\u2069', 'U+2069 PDI'], ['\uFEFF', 'U+FEFF BOM'], ['\u{E0041}', 'U+E0041']];
  for (const [ch, label] of cases) {
    const r = scanInvisibles(`a${ch}b`);
    assert.deepEqual(r.parts, ['a', { cp: ch.codePointAt(0), label }, 'b'], label);
    assert.equal(r.count, 1);
    assert.equal(r.leadingBom, false);
  }
  const bom = scanInvisibles('\uFEFFhola');
  assert.equal(bom.leadingBom, true);
  assert.equal(bom.count, 0);
  assert.equal(bom.parts.length, 2);
  const limpio = scanInvisibles('const x = "áé ñ 😀";');
  assert.deepEqual(limpio, { parts: ['const x = "áé ñ 😀";'], count: 0, leadingBom: false });
  assert.equal(scanInvisibles('x\u202Ey\u202Ez').count, 2);
});

// ---------- ctx.storage con Studio (respaldo en la extensión) ----------

/** Respaldo simulado: `hold` deja las escrituras colgadas hasta `release()`; `failWith` las rechaza esa vez. */
function fakeBackend(initial = {}, over = {}) {
  const data = { ...initial };
  const b = {
    loads: [], writes: [], pending: [], failWith: [],
    load: async (legacy) => {
      b.loads.push(legacy);
      if (over.loadError) throw new Error(over.loadError);
      if (over.loadHang) return new Promise(() => {});
      const accepted = over.accept ? over.accept(legacy) : Object.keys(legacy ?? {});
      for (const k of accepted) if (!(k in data)) data[k] = legacy[k];
      return { store: { ...data }, accepted };
    },
    write: (entries) => {
      b.writes.push(entries);
      const err = b.failWith.shift();
      if (err) return Promise.reject(new Error(err));
      if (over.hold) return new Promise((res) => b.pending.push(() => { for (const [k, v] of Object.entries(entries)) { if (v === null) delete data[k]; else data[k] = v; } res(); }));
      for (const [k, v] of Object.entries(entries)) { if (v === null) delete data[k]; else data[k] = v; }
      return Promise.resolve();
    },
    release: () => b.pending.splice(0).forEach((f) => f()),
  };
  return b;
}
const itemOf = (id, backend) => ({ id, storage: { claim: () => backend } });
const lsCalls = (id) => {
  const seen = [];
  const o = { g: localStorage.getItem, s: localStorage.setItem, r: localStorage.removeItem };
  localStorage.getItem = (k) => { if (String(k).startsWith(`habbui:${id}:`)) seen.push(['get', k]); return o.g(k); };
  localStorage.setItem = (k, v) => { if (String(k).startsWith(`habbui:${id}:`)) seen.push(['set', k]); return o.s(k, v); };
  localStorage.removeItem = (k) => { if (String(k).startsWith(`habbui:${id}:`)) seen.push(['remove', k]); return o.r(k); };
  return { seen, restore: () => { localStorage.getItem = o.g; localStorage.setItem = o.s; localStorage.removeItem = o.r; } };
};

test('almacenamiento con respaldo: setup ve lo precargado, set se ve al momento y se agrupa en una escritura', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const be = fakeBackend({ n: '1', o: '{"a":2}' });
  const ms = new ModuleStorage();
  ms.claim(itemOf('m', be));
  const st = await ms.open('m', true);
  assert.equal(st.get('n', 0), 1);
  assert.deepEqual(st.get('o', null), { a: 2 });
  assert.equal(st.get('falta', 'por-defecto'), 'por-defecto');
  st.set('x', 1); st.set('x', 2); st.set('y', 'z'); st.set('n', undefined);
  assert.equal(st.get('x', 0), 2, 'visible de inmediato');
  assert.equal(st.get('n', 'borrado'), 'borrado');
  assert.equal(be.writes.length, 0);
  t.mock.timers.tick(200); await tick();
  assert.deepEqual(be.writes, [{ x: '2', y: '"z"', n: null }], 'una sola escritura, gana el último valor');
  assert.equal(localStorage.length, 0, 'localStorage no se toca');
});

test('almacenamiento con respaldo: un set durante una escritura en vuelo va en una segunda escritura después', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const be = fakeBackend({}, { hold: true });
  const ms = new ModuleStorage();
  ms.claim(itemOf('m', be));
  const st = await ms.open('m', true);
  st.set('a', 1);
  t.mock.timers.tick(200); await tick();
  assert.equal(be.writes.length, 1);
  st.set('a', 2); st.set('b', 3);
  t.mock.timers.tick(200); await tick();
  assert.equal(be.writes.length, 1, 'la primera sigue en vuelo: no se manda otra');
  be.release(); await tick(); await tick();
  t.mock.timers.tick(0); await tick();
  assert.equal(be.writes.length, 2);
  assert.deepEqual(be.writes[1], { a: '2', b: '3' });
  be.release(); await tick();
});

test('almacenamiento con respaldo: si la carga falla o tarda, open lanza y no hay vuelta a localStorage', async (t) => {
  const spy = lsCalls('m');
  const ms1 = new ModuleStorage();
  ms1.claim(itemOf('m', fakeBackend({}, { loadError: 'forbidden' })));
  await assert.rejects(ms1.open('m', true), /No se pudo leer el almacenamiento del módulo/);
  const ms2 = new ModuleStorage();
  ms2.claim(itemOf('m', fakeBackend({}, { loadError: 'stale' })));
  await assert.rejects(ms2.open('m', true), /se ha actualizado, recarga/);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ms3 = new ModuleStorage();
  ms3.claim(itemOf('m', fakeBackend({}, { loadHang: true })));
  const p = assert.rejects(ms3.open('m', true), /No se pudo leer el almacenamiento del módulo/);
  t.mock.timers.tick(5000);
  await p;
  spy.restore();
  assert.deepEqual(spy.seen, [], 'ni lectura ni escritura de habbui:m:*');
  // Un fallo no deja un almacén roto: el siguiente intento vuelve a pedir la carga.
  const be = fakeBackend({ k: '1' });
  const ms4 = new ModuleStorage();
  ms4.claim(itemOf('m', { load: (l) => (be.loads.length ? be.load(l) : (be.loads.push(l), Promise.reject(new Error('sin respuesta')))), write: be.write }));
  await assert.rejects(ms4.open('m', true));
  assert.equal((await ms4.open('m', true)).get('k', 0), 1);
});

test('almacenamiento: migra habbui:<id>:* como legacy y borra solo las claves aceptadas', async () => {
  localStorage.setItem('habbui:m:a', '1');
  localStorage.setItem('habbui:m:grande', '"x"');
  localStorage.setItem('habbui:otro:a', '9');
  localStorage.setItem('habbui:modules', '{}');
  const be = fakeBackend({}, { accept: (l) => Object.keys(l).filter((k) => k !== 'grande') });
  const warn = console.warn; const warned = []; console.warn = (...a) => warned.push(a.join(' '));
  try {
    const ms = new ModuleStorage();
    ms.claim(itemOf('m', be));
    const st = await ms.open('m', true);
    assert.deepEqual(be.loads[0], { a: '1', grande: '"x"' });
    assert.equal(localStorage.getItem('habbui:m:a'), null, 'aceptada: borrada');
    assert.equal(localStorage.getItem('habbui:m:grande'), '"x"', 'rechazada: se queda');
    assert.equal(localStorage.getItem('habbui:otro:a'), '9');
    assert.equal(localStorage.getItem('habbui:modules'), '{}');
    assert.equal(st.get('a', 0), 1);
    assert.ok(warned.some((w) => w.includes('siguen en localStorage')));
  } finally { console.warn = warn; }
});

test('almacenamiento: los ids de los espacios del SDK o con caracteres raros no mandan legacy', async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    for (const id of ['moved', 'module', 'modules', 'installed', 'menu', 'packetinfo', 'a:b', 'con espacio']) {
      localStorage.setItem(`habbui:${id}:k`, '1');
      const be = fakeBackend();
      const ms = new ModuleStorage();
      ms.claim(itemOf(id, be));
      await ms.open(id, true);
      assert.deepEqual(be.loads[0], {}, id);
      assert.equal(localStorage.getItem(`habbui:${id}:k`), '1', `${id}: no se toca`);
    }
  } finally { console.warn = warn; }
});

test('almacenamiento sin host, o módulo sin respaldo: localStorage con el mismo formato de siempre', async () => {
  const ms = new ModuleStorage();
  const a = await ms.open('m', false);
  a.set('k', { v: 1 });
  assert.equal(localStorage.getItem('habbui:m:k'), '{"v":1}');
  assert.deepEqual(a.get('k', null), { v: 1 });
  const warn = console.warn; const warned = []; console.warn = (m) => warned.push(m);
  try {
    ms.claim({ id: 'viejo' }); // wrap antiguo: sin `storage`
    const b = await ms.open('viejo', true);
    b.set('z', 1);
    assert.equal(localStorage.getItem('habbui:viejo:z'), '1');
    assert.equal(warned.length, 1);
    const c = await ms.open('integrado', true); // integrado: nunca pasa por la cola
    c.set('q', 2);
    assert.equal(localStorage.getItem('habbui:integrado:q'), '2');
  } finally { console.warn = warn; }
});

test('almacenamiento: reclamar dos veces, o que otro código ya lo reclamó, hace fallar al módulo', async () => {
  let used = false;
  const claim = () => { if (used) throw new Error('storage-claimed'); used = true; return fakeBackend(); };
  const ms = new ModuleStorage();
  ms.claim({ id: 'm', storage: { claim } });
  assert.ok(await ms.open('m', true));
  ms.claim({ id: 'm', storage: { claim } });
  await assert.rejects(ms.open('m', true), /almacenamiento ya reclamado por otro código/);
  const ms2 = new ModuleStorage();
  used = true; // alguien lo reclamó antes que el SDK
  ms2.claim({ id: 'n', storage: { claim } });
  await assert.rejects(ms2.open('n', true), /reclamado/);
  assert.equal(localStorage.length, 0);
});

test('almacenamiento: desinstalar suelta la caché y lo pendiente; pagehide manda lo pendiente al instante', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const handlers = {};
  globalThis.addEventListener = (name, fn) => { handlers[name] = fn; };
  try {
    const be = fakeBackend();
    const ms = new ModuleStorage();
    ms.claim(itemOf('m', be));
    const st = await ms.open('m', true);
    st.set('a', 1);
    handlers.pagehide(); await tick();
    assert.deepEqual(be.writes, [{ a: '1' }]);
    st.set('b', 2);
    ms.drop('m');
    t.mock.timers.tick(5000); await tick();
    assert.equal(be.writes.length, 1, 'no hay escritura tras desinstalar');
    assert.equal(st.get('b', 'nada'), 'nada');
    st.set('c', 3); // no hace nada, no lanza
    t.mock.timers.tick(5000); await tick();
    assert.equal(be.writes.length, 1);
  } finally { delete globalThis.addEventListener; }
});

test('almacenamiento: rate-limited reintenta con el lote fusionado sin pisar valores más nuevos', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const be = fakeBackend();
  be.failWith.push('rate-limited');
  const ms = new ModuleStorage();
  ms.claim(itemOf('m', be));
  const st = await ms.open('m', true);
  st.set('a', 1); st.set('b', 1);
  t.mock.timers.tick(200); await tick();
  assert.equal(be.writes.length, 1);
  st.set('a', 2); // más nuevo que lo que falló
  t.mock.timers.tick(2000); await tick(); await tick();
  assert.equal(be.writes.length, 2);
  assert.deepEqual(be.writes[1], { a: '2', b: '1' });
  assert.equal(st.get('a', 0), 2);
});

test('almacenamiento: quota avisa una vez y descarta el lote; los límites de clave y valor lanzan al momento', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const be = fakeBackend();
  be.failWith.push('quota', 'quota');
  const toasts = [];
  const ms = new ModuleStorage((m) => toasts.push(m));
  ms.claim(itemOf('m', be));
  const st = await ms.open('m', true);
  assert.throws(() => st.set('k'.repeat(129), 1), (e) => e.name === 'QuotaExceededError');
  assert.throws(() => st.set('k', 'v'.repeat(64 * 1024)), (e) => e.name === 'QuotaExceededError');
  st.set('a', 1);
  t.mock.timers.tick(200); await tick();
  st.set('b', 1);
  t.mock.timers.tick(200); await tick();
  assert.equal(toasts.length, 1);
  assert.equal(be.writes.length, 2);
  assert.equal(st.get('a', 0), 1, 'la caché conserva el valor en esta sesión');
});

test('con host, el SDK reclama la capacidad al recibir el elemento de la cola; sin host no la toca', async () => {
  let claimed = 0;
  const be = fakeBackend({ v: '7' });
  const item = { ...itemOf('a', be), factory: factoryFor('a') };
  item.storage = { claim: () => { claimed++; return be; } };
  const m = new ModuleManager();
  m.attach({ host: fakeHost({ records: recs('a') }) });
  globalThis.__habbuiQueue.push(item);
  assert.equal(claimed, 1, 'se reclama ya, antes de conocer la lista del host');
  await tick(); await tick();
  assert.equal(claimed, 1);
  assert.equal(be.loads.length, 1, 'precarga al cargar el módulo');
  delete globalThis.__habbuiQueue;
  const sinHost = new ModuleManager();
  sinHost.attach({});
  globalThis.__habbuiQueue.push({ ...item, id: 'b', factory: factoryFor('b') });
  assert.equal(claimed, 1, 'sin host no se reclama');
});

test('burnQueue: reclama la capacidad de cada elemento y lo descarta, también los que llegan después', () => {
  const g = {};
  let claimed = 0;
  let netClaimed = 0;
  const item = () => ({ id: 'x', factory() {}, storage: { claim: () => { claimed++; } }, net: { claim: () => { netClaimed++; } } });
  g.__habbuiQueue = [item()];
  burnQueue(g);
  assert.equal(claimed, 1);
  assert.equal(netClaimed, 1);
  g.__habbuiQueue.push(item(), { id: 'sin-storage' }, { id: 'y', storage: { claim() { throw new Error('ya'); } }, net: { claim() { throw new Error('ya'); } } });
  assert.equal(claimed, 2);
  assert.equal(netClaimed, 2);
  assert.equal(g.__habbuiQueue.length, 0);
});

test('isNetworkHost: acepta dominios públicos en minúsculas y rechaza el resto', () => {
  for (const h of ['famhabbo.army', 'api.example.co.uk', 'xn--bcher-kva.ch']) assert.equal(isNetworkHost(h), true, h);
  const long = Array.from({ length: 5 }, () => 'a'.repeat(60)).join('.') + '.com';
  const bad = ['api.example', 'localhost', 'a.localhost', 'printer.local', '127.0.0.1', '10.0.0.1', '[::1]', 'Famhabbo.army', 'famhabbo.army.',
    '*.famhabbo.army', 'famhabbo', 'https://famhabbo.army', 'famhabbo.army:8443', '-a.com', long, 'a.b.home.arpa', 'x.1234', '', null, 5,
    'a'.repeat(64) + '.com'];
  for (const h of bad) assert.equal(isNetworkHost(h), false, String(h));
});

test('peekNetwork: lee la lista literal sin ejecutar nada', () => {
  assert.deepEqual(peekNetwork('register({ id: "a", setup() {} })'), { hosts: [] });
  assert.deepEqual(peekNetwork("register({ network: ['famhabbo.army'] })"), { hosts: ['famhabbo.army'] });
  assert.deepEqual(peekNetwork('register({ network : [\n  "b.com",\n  \'a.com\',\n] })'), { hosts: ['a.com', 'b.com'] });
  assert.deepEqual(peekNetwork("network: ['b.com', 'a.com', 'b.com']"), { hosts: ['a.com', 'b.com'] });
  assert.deepEqual(peekNetwork('network: []'), { hosts: [] });
  assert.ok('error' in peekNetwork("network: ['a.com']; network: ['b.com']"));
  for (const bad of ['network: [`a.com`]', 'network: [HOST]', "network: [...H, 'a.com']", "network: ['a' + '.com']", "network: ['a.com',, 'b.com']", "network: ['a.com'", String.raw`network: ['a\.com']`]) {
    assert.ok('error' in peekNetwork(bad), bad);
  }
  assert.match(peekNetwork("network: ['https://a.com']").error, /host no válido/);
  assert.match(peekNetwork("network: ['localhost']").error, /host no válido/);
  const many = Array.from({ length: NETWORK_MAX + 1 }, (_, i) => `'h${i}.com'`);
  assert.match(peekNetwork(`network: [${many.join(',')}]`).error, /20/);
  assert.equal(peekNetwork(`network: [${many.slice(0, NETWORK_MAX).join(',')}]`).hosts.length, NETWORK_MAX);
  assert.deepEqual(peekNetwork("foo.network: ['a.com']"), { hosts: [] });
});
