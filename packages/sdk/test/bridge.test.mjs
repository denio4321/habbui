// Puente de paquetes sobre un cliente sintético que imita las formas del bundle (estado #privado, nombres
// ofuscados distintos en cada ejecución). Se importa el paquete compilado: `npm run build` antes.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

class FakeWS extends EventTarget {
  protocol = 'habbo-classic';
  url = 'wss://game-es.habbo.com:30001/websocket';
  binaryType = 'arraybuffer';
  sent = [];
  send(d) { this.sent.push(d); }
}
globalThis.WebSocket = FakeWS;
const { installEarlyCapture } = await import('habbui/early');
installEarlyCapture();
const { HabboClientBridge } = await import('habbui/client');
const { HPacket, HDirection } = await import('habbui/protocol');
const hub = globalThis[Symbol.for('habbui.net')];

// ---------- cliente sintético ----------
const used = new Set();
const K = {};
for (const k of ['toU8', 'put', 'enc', 'split', 'msg', 'id', 'rS', 'rI', 'rB', 'rs', 'rb', 'rf', 'rd', 'rl', 'cipher', 'drain', 'cfg']) {
  let v; do v = '_r' + Math.random().toString(16).slice(2, 12); while (used.has(v));
  used.add(v); K[k] = v;
}
const src = `
const rne = Object.defineProperty;
const n = (a, e) => rne(a, 'name', { value: e, configurable: true });
class BA { static { n(this, '_iBA'); }
  constructor() { this.b = []; this.position = 0; }
  ${K.put}(x) { this.b.push(x & 255); }
  writeShort(x) { this.b.push((x >> 8) & 255, x & 255); }
  writeInt(x) { this.b.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255); }
  writeUTF(s) { this.writeShort(s.length); for (let i = 0; i < s.length; i++) this.b.push(s.charCodeAt(i) & 255); }
  writeBool(v) { this.b.push(v ? 1 : 0); }
  ${K.toU8}() { return Uint8Array.from(this.b); }
  clear() { this.b = []; }
}
class Codec { static { n(this, '_iCodec'); }
  ${K.enc}(e,r){let t=new BA;t.writeInt(0);t.writeShort(e);for(let s of r??[])if(typeof s=="string")t.writeUTF(s);else if(typeof s=="number"&&Number.isInteger(s))t.writeInt(s);else if(typeof s=="boolean")t.writeBool(s);let L=t.b.length-4;t.b[0]=(L>>>24)&255;t.b[1]=(L>>>16)&255;t.b[2]=(L>>>8)&255;t.b[3]=L&255;return t}
  ${K.split}(ba, dec) {
    let b = Uint8Array.from(ba.b), out = [], pos = ba.position, dv = new DataView(b.buffer);
    while (pos + 4 <= b.length) { let L = dv.getInt32(pos); if (L < 2 || L > 262144) throw new Error('bad'); if (pos + 4 + L > b.length) break; out.push(new W(dv.getInt16(pos + 4), b.slice(pos + 6, pos + 4 + L))); pos += 4 + L; }
    return out;
  }
}
class W { static { n(this, '_iW'); }
  #id; #d; #p = 0;
  constructor(id, d) { this.#id = id; this.#d = d; }
  #dv(k) { let dv = new DataView(this.#d.buffer, this.#d.byteOffset, this.#d.byteLength); let p = this.#p; this.#p += k; return [dv, p]; }
  ${K.id}() { return this.#id; }
  ${K.rS}() { let [dv, p] = this.#dv(2); let l = dv.getUint16(p), s = ''; for (let i = 0; i < l; i++) s += String.fromCharCode(dv.getUint8(p + 2 + i)); this.#p = p + 2 + l; return s; }
  ${K.rI}() { let [dv, p] = this.#dv(4); return dv.getInt32(p); }
  ${K.rB}() { let [dv, p] = this.#dv(1); return dv.getUint8(p) !== 0; }
  ${K.rs}() { let [dv, p] = this.#dv(2); return dv.getInt16(p); }
  ${K.rb}() { let [dv, p] = this.#dv(1); return dv.getUint8(p); }
  ${K.rf}() { let [dv, p] = this.#dv(4); return dv.getFloat32(p); }
  ${K.rd}() { let [dv, p] = this.#dv(8); return dv.getFloat64(p); }
  ${K.rl}() { let hi = this.${K.rI}() >>> 0, lo = this.${K.rI}() >>> 0; return hi * 4294967296 + lo; }
  toString() { return 'id=' + this.#id; }
}
class Conn { static { n(this, '_iConn'); }
  #sock; #codec; #cipher; #ids; #q; #auth = false; #buf = [];
  constructor(sock, codec, cipher, ids) { this.#sock = sock; this.#codec = codec; this.#cipher = cipher; this.#ids = ids; this.dispatched = []; this.chunks = []; this.evs = []; this.depth = 0; this.maxDepth = 0; this.onDispatch = null; }
  connect(ws) { ws.addEventListener('message', (e) => { this.evs.push(e); let d = e.data; if (d instanceof ArrayBuffer) { let u = new Uint8Array(d); this.chunks.push(u); for (let x of u) this.#buf.push(x); } }); }
  send(e){if(this.disposed)return!1;if(this.#auth)return(this.#q??=[]).push(e),!1;let r=this.#ids.get(e.constructor.name)??-1;let t=this.#codec.${K.enc}(r,e.${K.msg}());this.#cipher.${K.cipher}(t);this.#sock.writeBytes(t);this.#sock.flush();return!0}
  setAuth(v) { this.#auth = v; }
  ${K.cfg}() { this.#auth = false; for (let e of this.#q ?? []) this.send(e); this.#q = []; }
  ${K.drain}() {
    if (!this.#buf.length) return;
    this.depth++; this.maxDepth = Math.max(this.maxDepth, this.depth);
    try {
      let ba = new BA; ba.b = this.#buf; ba.position = 0; this.#buf = [];
      for (let w of this.#codec.${K.split}(ba, null)) {
        let id = w.${K.id}(), vals = [];
        if (id === 5000) vals = [w.${K.rS}(), w.${K.rI}(), w.${K.rB}()];
        this.dispatched.push({ id, vals });
        if (this.onDispatch) this.onDispatch(id);
      }
    } finally { this.depth--; }
  }
}
class Chat { static { n(this, '_iChat'); } constructor(...a) { this.a = a; } ${K.msg}() { return this.a; } }
class Whisper { static { n(this, '_iWhisper'); } constructor(...a) { this.a = a; } ${K.msg}() { return this.a; } }
class Sock { static { n(this, '_iSock'); } constructor(ws) { this.ws = ws; this.out = []; } writeBytes(ba) { this.out.push(...ba.b); } flush() { this.ws.send(Uint8Array.from(this.out)); this.out = []; } }
class Cipher { static { n(this, '_iCipher'); } constructor() { this.i = 0; } ${K.cipher}(ba) { for (let j = 0; j < ba.b.length; j++) ba.b[j] = (ba.b[j] ^ ((this.i++ * 7 + 13) & 255)) & 255; } }
class HabboAir { static { n(this, 'HabboAir'); } initialize(t) { this.table = t; } }
return { Codec, Conn, Chat, Whisper, Sock, Cipher, HabboAir, codec: new Codec() };
`;
const C = new Function(src)();
const ids = new Map([['_iChat', 1314], ['_iWhisper', 1315]]);
const origCfg = Object.getOwnPropertyDescriptor(C.Conn.prototype, K.cfg).value;
const origDrain = Object.getOwnPropertyDescriptor(C.Conn.prototype, K.drain).value;

const mk = (ws) => {
  const sock = new C.Sock(ws), cipher = new C.Cipher();
  const conn = new C.Conn(sock, C.codec, cipher, ids);
  conn.connect(ws);
  return { ws, conn, cipher };
};
const be16 = (n) => [(n >> 8) & 255, n & 255];
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const str = (s) => [...be16(s.length), ...[...s].map((c) => c.charCodeAt(0))];
const frame = (id, body = []) => Uint8Array.from([...be32(body.length + 2), ...be16(id), ...body]);
const evOf = (u) => new MessageEvent('message', { data: u.slice().buffer });
const cat = (...a) => Uint8Array.from(a.flatMap((u) => [...u]));
const dec = (bytes, start) => Uint8Array.from(bytes, (x, j) => x ^ (((start + j) * 7 + 13) & 255));
const tick = (c) => c.conn[K.drain]();
const flush = () => new Promise((r) => queueMicrotask(r));
const hello = frame(4000, str('127_classic-js-abc123def'));

// Tabla del cliente (mejor esfuerzo): dos mapas id -> clase colgando de la raíz.
const table = { events: {}, composers: {} };
for (let i = 1; i <= 60; i++) { table.events[i] = class { }; table.composers[i] = class { }; }
table.composers[1314] = C.Chat;
new C.HabboAir().initialize(table);

const c0 = mk(new FakeWS());   // sin puente: pasos de passthrough (el primer oyente dispara el escaneo)
const c1 = mk(new FakeWS());
let b;
const logs = [];

test('el escaneo encuentra codec, partidor, envoltorio, send y msgKey sin nombres', () => {
  assert.ok(hub.scanned);
  assert.equal(hub.codec.encKey, K.enc);
  assert.equal(hub.codec.splitKey, K.split);
  assert.equal(hub.wrapper.idKey, K.id);
  const kinds = Object.fromEntries(hub.wrapper.kinds);
  assert.deepEqual(kinds, { [K.rS]: 'S', [K.rI]: 'i', [K.rB]: 'B', [K.rs]: 's', [K.rb]: 'b', [K.rf]: 'f', [K.rd]: 'd', [K.rl]: 'l' });
  assert.equal(hub.conn.sendKey, 'send');
  assert.equal(hub.conn.msgKey, K.msg);
  assert.ok(hub.ba.canWrite);
  assert.equal(hub.diag.length, 0, hub.diag.join('|'));
  assert.match(hub.summary(), /codec ✓/);
});

test('sin puente: el oyente recibe el mismo evento (ruta rápida)', () => {
  const ev = evOf(frame(5000, [...str('x'), ...be32(1), 1]));
  c0.ws.dispatchEvent(ev);
  assert.equal(c0.conn.evs.at(-1), ev);
});

test('una trama en 3 mensajes y 2 tramas en uno llegan enteras e idénticas', () => {
  const f = frame(5001, [...str('partida'), ...be32(7)]);
  const n0 = c0.conn.chunks.length;
  c0.ws.dispatchEvent(evOf(f.subarray(0, 3)));
  c0.ws.dispatchEvent(evOf(f.subarray(3, 9)));
  assert.equal(c0.conn.chunks.length, n0, 'nada parcial llega al cliente');
  c0.ws.dispatchEvent(evOf(f.subarray(9)));
  assert.deepEqual([...c0.conn.chunks.at(-1)], [...f]);
  const two = cat(frame(5002, [1]), frame(5003, [2]));
  c0.ws.dispatchEvent(evOf(two));
  assert.deepEqual([...c0.conn.chunks.at(-1)], [...two]);
});

test('longitud inválida: el socket pasa a passthrough sin tocar los bytes', () => {
  const w = mk(new FakeWS());
  const bad = evOf(Uint8Array.of(0xff, 0xff, 0xff, 0xff, 1, 2, 3));
  w.ws.dispatchEvent(bad);
  assert.equal(w.conn.evs.at(-1), bad);
  const ok = evOf(frame(5002, [1]));
  w.ws.dispatchEvent(ok);
  assert.equal(w.conn.evs.at(-1), ok);
  assert.ok(hub.diag.some((d) => /passthrough/.test(d)));
  hub.diag.length = 0;
});

test('watchdog: una cola retenida 2 s se reenvía y el resto de la trama pasa sin tocar', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const w = mk(new FakeWS());
  const f = frame(5004, [...str('larga'), ...be32(9)]);
  w.ws.dispatchEvent(evOf(f.subarray(0, 5)));
  assert.equal(w.conn.chunks.length, 0);
  t.mock.timers.tick(2000);
  assert.deepEqual([...w.conn.chunks[0]], [...f.subarray(0, 5)]);
  w.ws.dispatchEvent(evOf(f.subarray(5)));
  assert.deepEqual([...w.conn.chunks.at(-1)], [...f.subarray(5)]);
  assert.ok(hub.diag.some((d) => /watchdog/.test(d)));
  hub.diag.length = 0;
});

test('attach sin ganchos rechaza con el mensaje de habbui/early', async () => {
  const fake = { document: { querySelectorAll: () => [] } };
  await assert.rejects(HabboClientBridge.attach(fake, 50), /habbui\/early/);
});

test('ClientHello: versión, host y puerto; attach carga la tabla del cliente', async () => {
  c1.ws.send(hello);
  assert.equal(hub.version, '127_classic-js-abc123def');
  b = await HabboClientBridge.attach(globalThis, 2000);
  assert.equal(b.info.hotelVersion, '127_classic-js-abc123def');
  assert.equal(b.info.host, 'game-es.habbo.com');
  assert.equal(b.info.port, 30001);
  assert.equal(b.info.clientIdentifier, 'classic-js');
  assert.ok(b.packetInfo.getPacketInfoFromHash(HDirection.TOSERVER, '_iChat'));
  b.onLog((e) => logs.push(e));
});

// ----- inyección al cliente (enmienda: síncrona) -----

test('antes del primer paquete del servidor: toClient entrega y el cliente lo procesa en su siguiente tick', () => {
  assert.equal(hub.conn.drainKey, null);
  assert.equal(b.receiveRaw(frame(5200, [0, 0, 0, 1])), true);
  assert.equal(c1.conn.dispatched.length, 0);
  tick(c1);
  assert.deepEqual(c1.conn.dispatched.map((d) => d.id), [5200]);
  assert.ok(hub.diag.some((d) => /sin drenaje/.test(d)));
});

test('los trazadores se quitan tras aprender el drenaje', () => {
  // el primer lote del servidor lo aprende
  c1.ws.dispatchEvent(evOf(frame(5201, [0, 0, 0, 1])));
  tick(c1);
  assert.equal(hub.conn.drainKey, K.drain);
  assert.equal(C.Conn.prototype[K.cfg], origCfg, 'otros métodos sin argumentos vuelven a ser los originales');
  assert.notEqual(C.Conn.prototype[K.drain], origDrain);
});

test('con el drenaje aprendido, toClient deja el paquete procesado al volver', () => {
  const n = c1.conn.dispatched.length;
  assert.equal(b.receiveRaw(frame(5300, [0, 0, 0, 1])), true);
  assert.equal(c1.conn.dispatched.length, n + 1);
  assert.equal(c1.conn.dispatched.at(-1).id, 5300);
});

test('toClient desde dentro del dispatch del cliente: sin drenaje reentrante, justo tras el lote', () => {
  c1.conn.maxDepth = 0;
  c1.conn.onDispatch = (id) => { if (id === 5005) b.receiveRaw(frame(5006, [1])); };
  const n = c1.conn.dispatched.length;
  c1.ws.dispatchEvent(evOf(frame(5005, [1])));
  tick(c1);
  c1.conn.onDispatch = null;
  assert.deepEqual(c1.conn.dispatched.slice(n).map((d) => d.id), [5005, 5006]);
  assert.equal(c1.conn.maxDepth, 1);
});

test('toClient desde un interceptor de entrantes: tras la trama que lo provocó, en la misma tarea', () => {
  const off = b.addHandler((m) => { if (m.getDestination() === HDirection.TOCLIENT && m.getPacket().headerId() === 5007) b.receiveRaw(frame(5008, [1])); });
  const n = c1.conn.dispatched.length;
  c1.ws.dispatchEvent(evOf(frame(5007, [1])));
  assert.deepEqual(c1.conn.dispatched.slice(n).map((d) => d.id), [5007, 5008]);
  off();
});

// ----- entrantes: bloquear, editar, estructura -----

test('entrantes: bloquear y editar; el cliente ve los bytes buenos y el registro lleva las marcas', async () => {
  const off = b.addHandler((m) => {
    if (m.getDestination() !== HDirection.TOCLIENT) return;
    const id = m.getPacket().headerId();
    if (id === 5100) m.blocked = true;
    if (id === 5101) m.getPacket().replaceInt(6, 99);
  });
  logs.length = 0;
  const n = c1.conn.chunks.length;
  c1.ws.dispatchEvent(evOf(frame(5100, [0, 0, 0, 1])));
  assert.equal(c1.conn.chunks.length, n);
  c1.ws.dispatchEvent(evOf(frame(5101, [0, 0, 0, 1])));
  assert.deepEqual([...c1.conn.chunks.at(-1)], [...frame(5101, be32(99))]);
  tick(c1); await flush();
  const blocked = logs.find((e) => e.headerId === 5100);
  const edited = logs.find((e) => e.headerId === 5101);
  assert.ok(blocked.blocked && !blocked.exact);
  assert.ok(edited.edited && !edited.blocked);
  off();
});

test('entrantes: la estructura es exacta (SiB) y se degrada a supuesta si no cuadra', async () => {
  logs.length = 0;
  c1.ws.dispatchEvent(evOf(frame(5000, [...str('abc'), ...be32(42), 1])));
  c1.ws.dispatchEvent(evOf(frame(6000, [0, 0, 0, 1]))); // el cliente no lee nada de este
  tick(c1); await flush();
  const e = logs.find((x) => x.headerId === 5000);
  assert.equal(e.exact, true);
  assert.equal(e.structure, 'SiB');
  assert.deepEqual(c1.conn.dispatched.at(-2).vals, ['abc', 42, true]);
  const g = logs.find((x) => x.headerId === 6000);
  assert.equal(g.exact, false);
});

test('inyectado al cliente: marcado y con estructura exacta', async () => {
  logs.length = 0;
  b.receiveRaw(frame(5000, [...str('zz'), ...be32(5), 0]));
  const e = logs.find((x) => x.headerId === 5000);
  assert.ok(e.injected && e.exact);
  assert.equal(e.structure, 'SiB');
});

// ----- salientes -----

const chat = (...a) => new C.Chat(...a);
const plain = frame(1314, [...str('hola'), ...be32(7), 1]);

test('saliente: registro con estructura exacta y bytes cifrados por el propio cliente', () => {
  logs.length = 0;
  const i0 = c1.cipher.i;
  assert.equal(c1.conn.send(chat('hola', 7, true)), true);
  const e = logs.find((x) => x.direction === HDirection.TOSERVER);
  assert.equal(e.headerId, 1314);
  assert.equal(e.structure, 'SiB');
  assert.equal(e.exact, true);
  assert.deepEqual([...dec(c1.ws.sent.at(-1), i0)], [...plain]);
});

test('saliente editado: el cifrado avanza lo que mide el editado', () => {
  const off = b.addHandler((m) => {
    if (m.getDestination() !== HDirection.TOSERVER || m.getPacket().headerId() !== 1314) return;
    const p = new HPacket(1314); p.appendString('HOLA!!'); p.appendInt(7); m.setPacket(p);
  });
  const want = frame(1314, [...str('HOLA!!'), ...be32(7)]);
  const i0 = c1.cipher.i;
  c1.conn.send(chat('hola', 7, true));
  off();
  assert.equal(c1.cipher.i, i0 + want.length);
  assert.deepEqual([...dec(c1.ws.sent.at(-1), i0)], [...want]);
});

test('saliente bloqueado: no sale nada, el cifrado no se mueve y send devuelve true', () => {
  const off = b.addHandler((m) => { if (m.getDestination() === HDirection.TOSERVER && m.getPacket().headerId() === 1315) m.blocked = true; });
  const n = c1.ws.sent.length, i0 = c1.cipher.i;
  assert.equal(c1.conn.send(new C.Whisper('x')), true);
  assert.equal(c1.ws.sent.length, n);
  assert.equal(c1.cipher.i, i0);
  off();
  c1.conn.send(chat('hola', 7, true)); // y el flujo sigue en sincronía
  assert.deepEqual([...dec(c1.ws.sent.at(-1), i0)], [...plain]);
});

test('sendRaw pasa por send: cifrado con el siguiente keystream y encolado durante la autenticación', () => {
  const raw = frame(1314, [...str('inj'), ...be32(1), 1]);
  let i0 = c1.cipher.i;
  assert.equal(b.sendRaw(raw), true);
  assert.deepEqual([...dec(c1.ws.sent.at(-1), i0)], [...raw]);
  c1.conn.setAuth(true);
  const n = c1.ws.sent.length;
  assert.equal(b.sendRaw(raw), false);
  assert.equal(c1.ws.sent.length, n);
  i0 = c1.cipher.i;
  c1.conn[K.cfg]();
  assert.deepEqual([...dec(c1.ws.sent.at(-1), i0)], [...raw]);
});

// ----- reconexión y baja -----

test('un segundo socket dispara onConnectionChange una vez y actualiza info', () => {
  const ws2 = new FakeWS(); ws2.url = 'wss://otro.example:1234/ws';
  const c2 = mk(ws2);
  let n = 0;
  b.onConnectionChange(() => n++);
  ws2.dispatchEvent(evOf(frame(5002, [1])));
  ws2.dispatchEvent(evOf(frame(5003, [1])));
  assert.equal(n, 1);
  assert.equal(b.info.host, 'otro.example');
  assert.equal(b.info.port, 1234);
  globalThis.__c2 = c2;
});

test('dispose devuelve la ruta rápida y el tráfico sigue idéntico con los ganchos puestos', () => {
  b.dispose();
  assert.equal(hub.sink, null);
  const { ws, conn } = globalThis.__c2;
  const ev = evOf(frame(5009, [...str('fin'), ...be32(3)]));
  ws.dispatchEvent(ev);
  assert.equal(conn.evs.at(-1), ev);
  const n = c1.ws.sent.length, i0 = c1.cipher.i;
  c1.conn.send(chat('hola', 7, true));
  assert.equal(c1.ws.sent.length, n + 1);
  assert.deepEqual([...dec(c1.ws.sent.at(-1), i0)], [...plain]);
});
