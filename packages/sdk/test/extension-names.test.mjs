// Tablas de nombres de Extension: Sulek (la build en marcha) manda sobre un `packetNames` de otra build.
// Puente falso (sin cliente), fetch inyectado y sin caché: nada de red. Se importa el paquete compilado.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

globalThis.WebSocket = class extends EventTarget {};
const { Extension, HabboClientBridge } = await import('habbui/client');
const { HPacket, HDirection, HMessage, PacketInfoManager } = await import('habbui/protocol');

const IN = HDirection.TOCLIENT, OUT = HDirection.TOSERVER;
const sulek = (inc, out) => JSON.stringify({ messages: {
  incoming: inc.map(([id, name]) => ({ id, name: name + 'MessageEvent' })),
  outgoing: out.map(([id, name]) => ({ id, name: name + 'MessageComposer' })) } });
// build "actual": Chat saliente 2273, entrante 938; 636 es ApproveName
const REAL = sulek([[938, 'Chat'], [636, 'ApproveName'], [77, 'Users'], [999, 'LatencyPingResponse']], [[2273, 'Chat'], [5, 'Pong']]);
const STALE = [
  { direction: 'out', id: 2385, name: 'Chat', structure: 'Sii' },
  { direction: 'in', id: 2899, name: 'Chat', structure: 'iSi' },
  { direction: 'in', id: 636, name: 'LatencyPingResponse' },
  { direction: 'in', id: 4000, name: 'MiAlias', structure: 'i' },
];
const unrefs = [];
function setup(opts, fetchText = REAL) {
  const sent = [], handlers = [];
  const bridge = {
    info: { host: 'h', port: 1, hotelVersion: 'WIN-1', clientIdentifier: 'x', client: 'c' },
    packetInfo: new PacketInfoManager(),
    addHandler: (h) => { handlers.push(h); return () => {}; },
    onConnectionChange() {}, onLog: () => () => {},
    sendRaw: (b) => { sent.push(b); return true; }, receiveRaw: () => true,
  };
  mock.method(HabboClientBridge, 'attach', async () => bridge);
  mock.method(console, 'log', () => {});
  const warn = mock.method(console, 'warn', () => {});
  const ext = new Extension({ name: 't', description: '', version: '1', author: '' }, {
    remotePacketInfo: typeof fetchText === 'function' ? fetchText : async () => fetchText, ...opts });
  const fire = (d, id) => handlers.forEach((h) => h(new HMessage(new HPacket(id), d, 0)));
  const ready = () => new Promise((r) => ext.on('packetinfo', r));
  const settle = () => new Promise((r) => setTimeout(r, 20));
  return { ext, sent, warn, fire, ready, settle };
}
const warnings = (w) => w.mock.calls.filter((c) => String(c.arguments[0]).includes('tabla de nombres'));
const idOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset).getInt16(4);

test('entrada obsoleta: Sulek manda en nombre->id, id->nombre y escucha', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext, sent, fire, ready } = setup({ packetNames: STALE });
  await ext.run();
  // antes de cargar manda la tabla del desarrollador
  assert.equal(ext.packetName(OUT, 2385), 'Chat');
  const hits = [];
  ext.interceptByNameOrHash(OUT, 'Chat', (m) => hits.push(m.getPacket().headerId()));
  await ready();
  assert.equal(ext.packetName(OUT, 2385), null);
  assert.equal(ext.packetName(OUT, 2273), 'Chat');
  assert.equal(ext.packetName(IN, 2899), null);
  assert.equal(ext.packetName(IN, 636), 'ApproveName');
  fire(OUT, 2385); fire(OUT, 2273);
  assert.deepEqual(hits, [2273]);
  assert.equal(ext.sendToServer(new HPacket('Chat', OUT).appendString('hola').appendInt(0).appendInt(0)), true);
  assert.equal(idOf(sent[0]), 2273);
});

test('alias del desarrollador (nombre que Sulek no conoce) se mantiene', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext, ready } = setup({ packetNames: STALE });
  await ext.run(); await ready();
  assert.equal(ext.packetName(IN, 4000), 'MiAlias');
  // mismo id que un nombre de Sulek: gana el alias, como hasta ahora
  const { ext: e2, ready: r2 } = setup({ packetNames: [{ direction: 'in', id: 77, name: 'Otro' }] });
  await e2.run(); await r2();
  assert.equal(e2.packetName(IN, 77), 'Otro');
});

test('entrada que coincide con Sulek se mantiene', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext, ready } = setup({ packetNames: [{ direction: 'in', id: 77, name: 'Users' }] });
  await ext.run(); await ready();
  assert.equal(ext.packetName(IN, 77), 'Users');
  assert.equal(ext.getPacketInfoManager().getPacketInfoFromName(IN, 'Users').headerId, 77);
});

test('la estructura de una entrada obsoleta y packetStructures llegan a la de Sulek', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext, ready } = setup({
    packetNames: STALE,
    packetStructures: [{ direction: 'in', name: 'Users', structure: 'ii' }, { direction: 'out', name: 'Chat', structure: 'pista' }, { direction: 'in', name: 'ApproveName', structure: 'S' }],
  });
  await ext.run();
  assert.equal(ext.packetStructure(OUT, 2385), 'Sii');
  await ready();
  assert.equal(ext.packetStructure(OUT, 2273), 'Sii', 'la del obsoleto gana a la pista');
  assert.equal(ext.packetStructure(IN, 938), 'iSi');
  assert.equal(ext.packetStructure(IN, 77), 'ii', 'pista por nombre');
  assert.equal(ext.packetStructure(IN, 636), 'S');
  assert.equal(ext.packetStructure(IN, 4000), 'i', 'el alias conserva la suya');
});

test('packetStructures completa una entrada estática sin estructura', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext } = setup({ packetNames: [{ direction: 'in', id: 4000, name: 'MiAlias' }], packetStructures: [{ direction: 'in', name: 'MiAlias', structure: 'iS' }], remotePacketInfo: false });
  await ext.run();
  assert.equal(ext.packetStructure(IN, 4000), 'iS');
});

test('antes de cargar la tabla manda, sin aviso; tras cargar vacío avisa una vez', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext, warn, settle } = setup({ packetNames: [] }, async () => JSON.stringify({ messages: { incoming: [], outgoing: [] } }));
  await ext.run();
  ext.interceptByNameOrHash(IN, 'Users', () => {});
  assert.equal(warnings(warn).length, 0);
  await settle();
  assert.equal(warnings(warn).length, 1);
  ext.interceptByNameOrHash(IN, 'Users', () => {});
  assert.equal(warnings(warn).length, 2, 'una vez asentado avisa al registrar');
});

test('nombre que llega después no avisa; fallo de carga sí', async (t) => {
  t.after(() => mock.restoreAll());
  const a = setup({}, REAL);
  await a.ext.run();
  a.ext.interceptByNameOrHash(IN, 'Users', () => {});
  await a.settle();
  assert.equal(warnings(a.warn).length, 0);
  mock.restoreAll();
  const b = setup({}, async () => { throw new Error('sin red'); });
  await b.ext.run();
  b.ext.interceptByNameOrHash(IN, 'Users', () => {});
  await b.settle();
  assert.equal(warnings(b.warn).length, 1);
});

test('remotePacketInfo: false no cambia nada', async (t) => {
  t.after(() => mock.restoreAll());
  const { ext, warn, sent, settle } = setup({ packetNames: STALE, remotePacketInfo: false });
  await ext.run();
  ext.interceptByNameOrHash(OUT, 'Nope', () => {});
  assert.equal(warnings(warn).length, 1, 'avisa al registrar, como antes');
  await settle();
  assert.equal(ext.packetName(OUT, 2385), 'Chat');
  assert.equal(ext.sendToServer(new HPacket('Chat', OUT).appendString('x').appendInt(0).appendInt(0)), true);
  assert.equal(idOf(sent[0]), 2385);
});
