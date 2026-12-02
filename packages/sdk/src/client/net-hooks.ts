/**
 * Ganchos de red del cliente de Habbo (build 125+), instalados por installEarlyCapture() en document_start.
 *
 * Nada se busca por nombre ofuscado ni por mensajes de error: se envuelven fronteras que el cliente no puede
 * quitar sin romperse (WebSocket) y el resto se localiza por forma y por comportamiento (sondas con bytes
 * sintéticos sobre nuestras propias instancias). Mientras no haya puente enganchado todo es passthrough
 * byte a byte; cualquier fallo de un gancho cae a passthrough y deja una sola línea en consola.
 *
 *   entrantes: se envuelven los oyentes 'message' del WebSocket; el servidor no cifra, así que se parten
 *              tramas [int32 len][int16 header] y solo se reenvían tramas completas (la cola espera).
 *   salientes: encode(id, valores) del codec devuelve los bytes en claro antes de que el cliente los cifre.
 *              Bloquear = devolver un ByteArray vacío (el cifrado no consume keystream; el envío vacío se
 *              descarta en WebSocket.send). Editar = devolver otro ByteArray: lo cifra el propio cliente.
 *   inyección: al servidor, por el send de la conexión con un compositor falso; al cliente, entregando la
 *              trama a los oyentes del socket.
 *
 * El estado vive en globalThis[Symbol.for('habbui.net')], compartido por todas las copias del SDK.
 */
import { onDefine } from '../define-tap';

type Any = any;
const KEY = Symbol.for('habbui.net');
const MARK = Symbol.for('habbui.netWrapped');
const INJECT = Symbol.for('habbui.netInject');
const G = globalThis as Any;
const MAX_LEN = 262144; // límite del propio cliente (256 KiB) para una trama
const HOLD_MS = 2000;   // una cola incompleta más de esto se reenvía tal cual
const EMPTY = new Uint8Array(0);
const THROW = Symbol('throw');

export interface NetSink {
  /** true si alguien lee el registro: activa el trazado de lecturas del parser. */
  readonly tracing: boolean;
  /** Tramas completas entrantes. null = sin cambios; si no, las tramas que se reenvían (las bloqueadas faltan). */
  onFrames(ws: Any, frames: Uint8Array[]): Uint8Array[] | null;
  onWrapperStart(w: object, id: unknown): void;
  onRead(w: object, kind: string): void;
  /** Bytes en claro de un saliente. undefined/null = sin cambios; si no, el ByteArray que se cifra y envía. */
  onEncode(ba: Any, id: number, values: Any[]): Any;
  onSocket(ws: Any): void;
}

export interface NetHub {
  readonly v: 1;
  sink: NetSink | null;
  ctors: Set<Any> | null;
  diag: string[];
  version: string;
  current: { ws: Any } | null;
  scanned: boolean;
  scanMs: number;
  classes: number;
  codec: { C: Any; P: Any; encKey: string; splitKey: string | null; origEncode: Any; origSplit: Any; self: Any } | null;
  ba: { BA: Any; canWrite: boolean; toU8(b: Any): Uint8Array | null; from(bytes: Uint8Array): Any; empty(): Any } | null;
  wrapper: { W: Any; idKey: string; kinds: Map<string, string> } | null;
  conn: { P: Any; sendKey: string; msgKey: string; instance: Any; drainKey: string | null } | null;
  learned: Map<number, Any>;
  ensureScan(): void;
  switchCurrent(ws: Any): void;
  /** Tramas completas y válidas de `bytes`, o null si no lo son. */
  validFrames(bytes: Uint8Array): Uint8Array[] | null;
  toClient(bytes: Uint8Array): boolean;
  toServer(bytes: Uint8Array): boolean;
  fail(feature: string, e: unknown): void;
  summary(): string;
}

interface Sock {
  listeners: Map<Any, Any>; // oyente original -> envoltorio
  tail: Uint8Array;
  mode: 'frames' | 'pass';
  skip: number;
  timer: Any;
  post: boolean;
  cache: WeakMap<object, { v: Any; post: boolean }>;
}

/** El hub compartido, si alguien instaló los ganchos. */
export function netHub(win: Any = G): NetHub | undefined {
  try { return win?.[KEY]; } catch { return undefined; }
}
export const NET_KEY = KEY;

const cat = (parts: Uint8Array[]): Uint8Array => {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const toAB = (u: Uint8Array): ArrayBuffer => (u.byteOffset === 0 && u.byteLength === u.buffer.byteLength ? u.buffer as ArrayBuffer : u.slice().buffer);
const msgEvent = (u: Uint8Array): Any => typeof MessageEvent === 'function'
  ? new MessageEvent('message', { data: toAB(u) })
  : { type: 'message', data: toAB(u) };
function u8Of(d: Any): Uint8Array | null {
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return null;
}
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.prototype.every.call(a, (x, i) => x === b[i]);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fnsOf = (P: Any): Array<[string, Any]> => {
  const out: Array<[string, Any]> = [];
  for (const k of Object.getOwnPropertyNames(P)) {
    if (k === 'constructor') continue;
    const d = Object.getOwnPropertyDescriptor(P, k);
    if (typeof d?.value === 'function') out.push([k, d.value]);
  }
  return out;
};
const srcOf = (f: Any): string => Function.prototype.toString.call(f);
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
function patch(obj: Any, key: string, fn: Any) {
  const d = Object.getOwnPropertyDescriptor(obj, key);
  fn[MARK] = true;
  Reflect.defineProperty(obj, key, { value: fn, writable: true, configurable: true, enumerable: d?.enumerable ?? false });
}

// Bytes esperados de encode(4000, ['hi', 7, true]): [len=11][header 4000][UTF 'hi'][int 7][bool]
const EXPECT = [0, 0, 0, 11, 0x0f, 0xa0, 0, 2, 0x68, 0x69, 0, 0, 0, 7, 1];
const RE_STR = /typeof\s+[\w$]+\s*===?\s*["']string["']/;
const RE_INT = /Number\.isInteger\(/;
const RE_BOOL = /typeof\s+[\w$]+\s*===?\s*["']boolean["']/;
const RE_QUEUE = /\?\?=\s*\[\]\s*\)\s*\.push\(/;
const RE_HELLO = /^\d+_classic-js-[0-9a-f]+$/;

/** Instala los ganchos (una vez por reino). Solo desde installEarlyCapture(), en document_start y en el frame del cliente. */
export function installNetHooks(): NetHub {
  if (G[KEY]) return G[KEY];
  const ctx = {
    composer: null as Any,
    zero: null as string | null, zeroThis: null as Any, // método sin argumentos de la conexión en curso (aprendizaje del drenaje)
    draining: 0, pendingDrain: false, drainThis: null as Any,
    inFrames: false, afterFrames: [] as Uint8Array[],
  };
  let drainWarned = false;
  const states = new WeakMap<object, Sock>();
  const sendCount = new WeakMap<object, number>();
  const warned = new Set<string>();
  let depth = 0; // lecturas anidadas del envoltorio (readLong llama a readInt): solo cuenta la externa
  let offTap: (() => void) | null = null;

  const hub: NetHub = {
    v: 1, sink: null, ctors: new Set(), diag: [], version: '', current: null, scanned: false, scanMs: 0, classes: 0,
    codec: null, ba: null, wrapper: null, conn: null, learned: new Map(),
    ensureScan() {
      if (hub.scanned || !hub.ctors || !hub.ctors.size) return;
      hub.scanned = true;
      const t0 = now();
      const list = [...hub.ctors];
      hub.ctors = null; offTap?.(); offTap = null;
      try { runScan(list); } catch (e) { hub.fail('todo el puente de paquetes', e); }
      hub.scanMs = Math.round(now() - t0); hub.classes = list.length;
      console.info(hub.summary());
    },
    switchCurrent(ws) {
      if (hub.current?.ws === ws) return;
      hub.current = { ws };
      if (hub.conn) hub.conn.instance = null; // la conexión nueva se aprende con su primer send
      try { hub.sink?.onSocket(ws); } catch (e) { hub.fail('aviso de reconexión', e); }
    },
    validFrames(bytes) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const out: Uint8Array[] = [];
      let pos = 0;
      while (pos < bytes.length) {
        if (pos + 6 > bytes.length) return null;
        const L = dv.getInt32(pos);
        if (L < 2 || L > MAX_LEN || dv.getInt16(pos + 4) < 0 || pos + 4 + L > bytes.length) return null;
        out.push(bytes.subarray(pos, pos + 4 + L)); pos += 4 + L;
      }
      return out.length ? out : null;
    },
    toClient(bytes) {
      const ws = hub.current?.ws;
      const st = ws && states.get(ws);
      // st.skip: el watchdog soltó media trama y el cliente está a mitad de ella; inyectar ahí partiría su flujo.
      if (!st || st.mode !== 'frames' || st.skip || !st.listeners.size || !hub.validFrames(bytes)) return false;
      if (ctx.inFrames) { ctx.afterFrames.push(bytes.slice()); return true; } // desde un interceptor de entrantes: tras el lote en curso
      deliver(ws, st, msgEvent(bytes.slice()));
      drain();
      return true;
    },
    toServer(bytes) {
      const c = hub.conn, conn = c?.instance;
      if (!c || !conn || !hub.ba?.canWrite || !hub.codec || bytes.length < 6) return false;
      const id = ((bytes[4] << 8) | bytes[5]) << 16 >> 16;
      const cls = hub.learned.get(id) ?? hub.learned.values().next().value;
      if (!cls) return false; // aún no se ha visto ningún compositor real
      const fake = Object.create(cls.prototype);
      fake[c.msgKey] = () => [];
      fake[INJECT] = bytes;
      try { return !!conn[c.sendKey](fake); } catch (e) { hub.fail('inyección al servidor', e); return false; }
    },
    fail(feature, e) {
      const why = e instanceof Error ? e.message : String(e);
      hub.diag.push(`${feature}: ${why}`);
      if (!warned.has(feature)) { warned.add(feature); console.warn(`[habbui/net] se pierde ${feature} (${why})`); }
    },
    summary() {
      const m = (ok: unknown) => (ok ? '✓' : '✗');
      const w = hub.wrapper;
      return `[habbui/net] escaneo ${hub.scanMs} ms sobre ${hub.classes} clases | socket ${m(hub.current)} | codec ${m(hub.codec)}`
        + ` | bytearray ${m(hub.ba?.canWrite)} | wrapper ${w ? '✓ ' + [...new Set(w.kinds.values())].join(',') : '✗'}`
        + ` | send ${m(hub.conn)} | versión ${hub.version || '✗ (script)'}`;
    },
  };
  G[KEY] = hub;

  // --- clases: solo se recuerdan; la búsqueda es perezosa (ensureScan) ---
  offTap = onDefine((o, p, d) => {
    if (p === 'name' && typeof o === 'function' && o.prototype && typeof (d as Any)?.value === 'string') hub.ctors?.add(o);
  });

  // ---------- escaneo por forma y comportamiento ----------

  function runScan(ctors: Any[]) {
    const codec = findCodec(ctors);
    if (!codec) { hub.fail('log, edición y bloqueo de salientes', 'codec no encontrado'); return; }
    hub.codec = codec;
    if (!hub.ba?.canWrite) hub.fail('edición e inyección de salientes', 'ByteArray no escribible');
    if (codec.splitKey) findWrapper();
    if (!hub.wrapper) hub.fail('estructura exacta de entrantes', 'envoltorio no encontrado');
    patchEncode();
    findConn(ctors);
    if (!hub.conn) hub.fail('sendToServer', 'send de la conexión no encontrado');
    if (codec.splitKey) patchSplit();
  }

  function setupBA(sample: () => Any): boolean {
    const BA = sample()?.constructor;
    if (typeof BA !== 'function') return false;
    const names = new Set<string>();
    for (let p = BA.prototype; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      for (const k of Object.getOwnPropertyNames(p)) { const d = Object.getOwnPropertyDescriptor(p, k); if (k !== 'constructor' && typeof d?.value === 'function') names.add(k); }
    }
    // Lectura: toUint8Array por nombre y, si no, el método sin argumentos que devuelve exactamente los bytes esperados.
    let getKey: string | null = null;
    for (const k of ['toUint8Array', ...names]) {
      if (!names.has(k)) continue;
      try { const r = sample()[k](); if ((ArrayBuffer.isView(r) || Array.isArray(r)) && same(r as ArrayLike<number>, EXPECT)) { getKey = k; break; } } catch { /* sonda */ }
    }
    if (!getKey) return false;
    const gk = getKey;
    const toU8 = (b: Any): Uint8Array | null => { try { return Uint8Array.from(b[gk]()); } catch { return null; } };
    // Escritura: writeByte por nombre y, si no, el método de 1 argumento que escribe un solo byte 65.
    let putKey: string | null = null;
    for (const k of ['writeByte', ...names]) {
      if (!names.has(k)) continue;
      try { const b = new BA(); b[k](65); const r = toU8(b); if (r && same(r, [65])) { putKey = k; break; } } catch { /* sonda */ }
    }
    const from = (bytes: Uint8Array) => { const b = new BA(); for (const x of bytes) b[putKey!](x); return b; };
    let canWrite = false;
    if (putKey) { try { const r = toU8(from(Uint8Array.of(1, 2, 3))); canWrite = !!r && same(r, [1, 2, 3]); } catch { /* sin escritura */ } }
    hub.ba = { BA, canWrite, toU8, from, empty: () => new BA() };
    return true;
  }

  function findCodec(ctors: Any[]): NonNullable<NetHub['codec']> | null {
    for (const C of ctors) {
      let fns: Array<[string, Any]>;
      try { fns = fnsOf(C.prototype); } catch { continue; }
      if (fns.length < 2 || fns.length > 8) continue;
      const two = fns.filter(([, f]) => f.length === 2);
      if (two.length < 2) continue;
      for (const [encKey, enc] of two) {
        try {
          const src = srcOf(enc);
          if (!RE_STR.test(src) || !RE_INT.test(src) || !RE_BOOL.test(src)) continue;
          let self: Any = C.prototype;
          const run = (id: number, v: Any[]) => enc.call(self, id, v);
          try { run(4000, ['hi']); } catch { self = new C(); run(4000, ['hi']); }
          if (!setupBA(() => run(4000, ['hi', 7, true]))) continue;
          let splitKey: string | null = null, origSplit: Any = null;
          for (const [k, f] of two) {
            if (k === encKey) continue;
            try {
              const b = run(4000, ['hi']); b.position = 0;
              const r = f.call(self, b, null);
              if (Array.isArray(r) && r.length === 1 && r[0] && typeof r[0] === 'object') { splitKey = k; origSplit = f; break; }
            } catch { /* no es el partidor */ }
          }
          return { C, P: C.prototype, encKey, splitKey, origEncode: enc, origSplit, self };
        } catch { /* clase no apta */ }
      }
    }
    return null;
  }

  /** Clase del envoltorio entrante y qué lee cada método, por lo que devuelve con tramas sintéticas. */
  function findWrapper() {
    const c = hub.codec!;
    const mk = (values: Any[]): Any => { const b = c.origEncode.call(c.self, 4000, values); b.position = 0; return c.origSplit.call(c.self, b, null)[0]; };
    let W: Any;
    try { W = mk(['hi']).constructor; } catch { return; }
    if (typeof W !== 'function' || !W.prototype) return;
    const call = (k: string, values: Any[]): unknown => { try { return mk(values)[k](); } catch { return THROW; } };
    const kinds = new Map<string, string>();
    let idKey = '';
    for (const [k, f] of fnsOf(W.prototype)) {
      if (f.length !== 0) continue;
      const r1 = call(k, ['hi']), r2 = call(k, [true]), r3 = call(k, [0x3f800000]), r4 = call(k, [0x3ff00000, 0]);
      const hit: string[] = [];
      if (r1 === 4000 && r3 === 4000) hit.push('id');
      if (r1 === 'hi') hit.push('S');
      if (r2 === true) hit.push('B');
      if (r3 === 1065353216) hit.push('i');
      if (r3 === 1) hit.push('f');
      if (r3 === 16256) hit.push('s');
      if (r3 === 63) hit.push('b');
      if (r4 === 1) hit.push('d');
      if ((typeof r4 === 'number' || typeof r4 === 'bigint') && Number(r4) > 2 ** 52) hit.push('l');
      if (hit.length !== 1) continue;
      if (hit[0] === 'id') idKey = k; else kinds.set(k, hit[0]);
    }
    if (!idKey || !kinds.size) return;
    hub.wrapper = { W, idKey, kinds };
    const seen = new WeakSet<object>();
    const origId = W.prototype[idKey];
    patch(W.prototype, idKey, function (this: Any) {
      const r = origId.apply(this, arguments);
      try { const s = hub.sink; if (s?.tracing && !seen.has(this)) { seen.add(this); s.onWrapperStart(this, r); } } catch (e) { hub.fail('estructura exacta de entrantes', e); }
      return r;
    });
    for (const [k, kind] of kinds) {
      const orig = W.prototype[k];
      patch(W.prototype, k, function (this: Any) {
        if (depth === 0) { try { const s = hub.sink; if (s?.tracing) s.onRead(this, kind); } catch (e) { hub.fail('estructura exacta de entrantes', e); } }
        depth++;
        try { return orig.apply(this, arguments); } finally { depth--; }
      });
    }
  }

  function patchEncode() {
    const c = hub.codec!;
    const orig = c.origEncode;
    patch(c.P, c.encKey, function (this: Any, id: number) {
      const ba = orig.apply(this, arguments);
      try {
        const comp = ctx.composer;
        if (comp?.[INJECT] && hub.ba?.canWrite) return hub.ba.from(comp[INJECT]);
        if (comp && typeof id === 'number' && id >= 0 && !hub.learned.has(id) && comp.constructor) hub.learned.set(id, comp.constructor);
        const s = hub.sink;
        if (!s) return ba;
        return s.onEncode(ba, id, arguments[1]) ?? ba;
      } catch (e) { hub.fail('log, edición y bloqueo de salientes', e); return ba; }
    });
  }

  /** send de la conexión: el método que llama a encode(id, x.getMessage()) y tiene la cola de autenticación (??=[]).push(. */
  function findConn(ctors: Any[]) {
    const c = hub.codec!;
    const encRe = new RegExp('\\.' + esc(c.encKey) + '\\s*\\(\\s*([\\w$]+)\\s*,\\s*([\\w$]+)\\s*\\.\\s*([\\w$]+)\\s*\\(\\s*\\)\\s*\\)');
    const all: Array<[Any, Array<[string, Any]>]> = [];
    for (const C of ctors) { try { all.push([C, fnsOf(C.prototype)]); } catch { /* proxies raros */ } }
    const pass = (cands: Array<[Any, Array<[string, Any]>]>) => {
      for (const [C, fns] of cands) {
        for (const [k, f] of fns) {
          try {
            const src = srcOf(f);
            const m = encRe.exec(src);
            if (m && RE_QUEUE.test(src)) return { P: C.prototype, sendKey: k, msgKey: m[3] };
          } catch { /* no es */ }
        }
      }
      return null;
    };
    const named = all.map(([C, f]) => [C, f.filter(([k]) => k === 'send')] as [Any, Array<[string, Any]>]).filter(([, f]) => f.length);
    const hit = pass(named) ?? pass(all.filter(([, f]) => f.length >= 12));
    if (!hit) return;
    hub.conn = { P: hit.P, sendKey: hit.sendKey, msgKey: hit.msgKey, instance: null, drainKey: null };
    const origSend = hit.P[hit.sendKey];
    patch(hit.P, hit.sendKey, function (this: Any, composer: Any, ...rest: Any[]) {
      if (hub.conn) hub.conn.instance = this;
      const prev = ctx.composer; ctx.composer = composer;
      try { return origSend.call(this, composer, ...rest); } finally { ctx.composer = prev; }
    });
    // Aprendizaje del drenaje: el método sin argumentos de la conexión que está en la pila cuando el codec parte
    // el primer lote entrante. Los trazadores se quitan en cuanto se aprende.
    for (const [k, f] of fnsOf(hit.P)) {
      if (f.length !== 0 || k === hit.sendKey) continue;
      tracers.push([k, f]);
      patch(hit.P, k, function (this: Any) {
        if (ctx.zero != null) return f.apply(this, arguments);
        ctx.zero = k; ctx.zeroThis = this;
        try { return f.apply(this, arguments); } finally { ctx.zero = null; ctx.zeroThis = null; }
      });
    }
  }

  const tracers: Array<[string, Any]> = [];
  function restore(obj: Any, key: string, fn: Any) {
    const d = Object.getOwnPropertyDescriptor(obj, key);
    Reflect.defineProperty(obj, key, { value: fn, writable: true, configurable: true, enumerable: d?.enumerable ?? false });
  }

  /** Partidor del codec: devuelve su resultado intacto; aprende el drenaje y qué conexión tiene tráfico. */
  function patchSplit() {
    const c = hub.codec!;
    const orig = c.origSplit;
    patch(c.P, c.splitKey!, function (this: Any) {
      const res = orig.apply(this, arguments);
      try {
        const conn = hub.conn;
        if (conn) {
          if (!conn.drainKey && ctx.zero) {
            conn.drainKey = ctx.zero; conn.instance = ctx.zeroThis;
            for (const [k, f] of tracers.splice(0)) restore(conn.P, k, f);
            installDrain(conn);
          } else if (conn.drainKey && ctx.drainThis) conn.instance = ctx.drainThis;
        }
      } catch (e) { hub.fail('inyección síncrona al cliente', e); }
      return res;
    });
  }

  function installDrain(conn: NonNullable<NetHub['conn']>) {
    const orig = conn.P[conn.drainKey!];
    const once = (self: Any) => {
      const prev = ctx.drainThis; ctx.drainThis = self; ctx.draining++;
      try { return orig.call(self); } finally { ctx.draining--; ctx.drainThis = prev; }
    };
    patch(conn.P, conn.drainKey!, function (this: Any) {
      const r = once(this);
      for (let n = 0; n < 8 && ctx.draining === 0 && ctx.pendingDrain; n++) { ctx.pendingDrain = false; once(this); }
      return r;
    });
  }

  /** Hace que el cliente procese ya lo que acaba de recibir; si no puede, lo hará su siguiente tick. */
  function drain() {
    const c = hub.conn;
    if (!c?.drainKey || !c.instance) {
      if (!drainWarned) { drainWarned = true; hub.diag.push('inyección al cliente: aún sin drenaje aprendido, se procesa en el siguiente tick'); }
      return;
    }
    if (ctx.draining > 0) { ctx.pendingDrain = true; return; }
    c.instance[c.drainKey]();
  }

  // ---------- WebSocket ----------

  const WS = G.WebSocket;
  if (typeof WS !== 'function' || !WS.prototype) return hub;
  const proto = WS.prototype;
  const origAdd: Any = proto.addEventListener;
  const origRemove: Any = proto.removeEventListener;
  const origSend: Any = proto.send;
  if (typeof origAdd !== 'function' || typeof origSend !== 'function' || origAdd[MARK]) return hub;

  const candidate = (ws: Any) => { const p = ws?.protocol; return !p || p === 'habbo-classic'; };
  const callL = (l: Any, ws: Any, ev: Any) => { if (typeof l === 'function') l.call(ws, ev); else l?.handleEvent?.(ev); };
  function deliver(ws: Any, st: Sock, ev: Any) {
    for (const l of [...st.listeners.keys()]) { try { callL(l, ws, ev); } catch (e) { console.error(e); } }
  }

  function sockOf(ws: Any): Sock {
    let st = states.get(ws);
    if (!st) { st = { listeners: new Map(), tail: EMPTY, mode: 'frames', skip: 0, timer: null, post: false, cache: new WeakMap() }; states.set(ws, st); }
    return st;
  }
  function wrapFor(ws: Any, listener: Any): Any {
    const st = sockOf(ws);
    let w = st.listeners.get(listener);
    if (w) return w;
    w = function (this: Any, ev: Any) {
      let ent: { v: Any; post: boolean } = { v: ev, post: false };
      const held = st.tail;
      try { ent = handle(ws, st, ev); } catch (e) {
        hub.fail('lectura de entrantes', e);
        st.mode = 'pass'; st.tail = EMPTY; clearTimeout(st.timer); st.timer = null;
        // Lo retenido aún no lo ha visto el cliente: va delante de este trozo, sin tocar.
        const c = u8Of(ev?.data);
        if (held.length && c) ent = { v: msgEvent(cat([held, c])), post: false };
      }
      if (ent.v) callL(listener, ws, ent.v);
      if (ent.post) { try { drain(); } catch (e) { console.error(e); } }
    };
    st.listeners.set(listener, w);
    return w;
  }

  patch(proto, 'addEventListener', function (this: Any, type: string, listener: Any, opts?: Any) {
    let l = listener;
    try {
      if (type === 'message' && listener && candidate(this)) { hub.ensureScan(); l = wrapFor(this, listener); }
    } catch (e) { hub.fail('lectura de entrantes', e); }
    return origAdd.call(this, type, l, opts);
  });
  if (typeof origRemove === 'function') {
    patch(proto, 'removeEventListener', function (this: Any, type: string, listener: Any, opts?: Any) {
      let l = listener;
      if (type === 'message') { const st = states.get(this); const w = st?.listeners.get(listener); if (w) { st!.listeners.delete(listener); l = w; } }
      return origRemove.call(this, type, l, opts);
    });
  }

  // El cliente no usa onmessage, pero es la otra forma obvia de oír: se envuelve igual.
  const od = Object.getOwnPropertyDescriptor(proto, 'onmessage');
  if (od?.set && od.get && od.configurable) {
    const raws = new WeakMap<object, Any>();
    Reflect.defineProperty(proto, 'onmessage', {
      configurable: true, enumerable: od.enumerable,
      get(this: Any) { return raws.has(this) ? raws.get(this) : od.get!.call(this); },
      set(this: Any, fn: Any) {
        let l = fn;
        try {
          const prev = raws.get(this);
          if (prev) states.get(this)?.listeners.delete(prev);
          if (typeof fn === 'function' && candidate(this)) { hub.ensureScan(); l = wrapFor(this, fn); }
        } catch (e) { hub.fail('lectura de entrantes', e); }
        raws.set(this, fn);
        od.set!.call(this, l);
      },
    });
  }

  patch(proto, 'send', function (this: Any, data: Any) {
    try {
      const st = states.get(this);
      if (this.protocol === 'habbo-classic' || (!this.protocol && st)) {
        if (data && data.byteLength === 0) return; // trama vacía de un saliente bloqueado
        const n = sendCount.get(this) ?? 0;
        if (n < 3) { sendCount.set(this, n + 1); sniffHello(this, data); }
      }
    } catch (e) { hub.fail('versión del cliente por el socket', e); }
    return origSend.call(this, data);
  });

  /** ClientHello: primera cadena de la trama, sin cifrar, con la versión del hotel. */
  function sniffHello(ws: Any, data: Any) {
    const u = u8Of(data);
    const frames = u && hub.validFrames(u);
    if (!frames) return;
    for (const f of frames) {
      if (f.length < 8) continue;
      const len = new DataView(f.buffer, f.byteOffset, f.byteLength).getUint16(6);
      if (8 + len > f.length) continue;
      let s = '';
      for (let i = 0; i < len; i++) s += String.fromCharCode(f[8 + i]);
      if (RE_HELLO.test(s)) {
        hub.version = s;
        if (!states.get(ws)) hub.diag.push('socket del juego sin oyente envuelto: los entrantes no se pueden interceptar');
        hub.switchCurrent(ws);
        return;
      }
    }
  }

  // ---------- entrantes: tramas ----------

  function handle(ws: Any, st: Sock, ev: Any): { v: Any; post: boolean } {
    if (!ev || typeof ev !== 'object') return { v: ev, post: false };
    const hit = st.cache.get(ev);
    if (hit) return { v: hit.v, post: false }; // el drenaje ya lo pidió el primer oyente
    st.post = false;
    const v = run(ws, st, ev);
    const ent = { v, post: st.post };
    st.cache.set(ev, ent);
    return ent;
  }

  function run(ws: Any, st: Sock, ev: Any): Any {
    const d = ev.data;
    if (st.mode === 'pass' || typeof d === 'string') return ev;
    if (!candidate(ws)) { st.mode = 'pass'; return ev; }
    const chunk = u8Of(d);
    if (!chunk) { st.mode = 'pass'; return ev; }
    let raw: Uint8Array | null = null, data = chunk;
    if (st.skip) { // resto de una trama que el watchdog ya soltó: pasa sin tocar
      const n = Math.min(st.skip, data.length);
      raw = data.subarray(0, n); st.skip -= n; data = data.subarray(n);
      if (!data.length) return n === chunk.length ? ev : msgEvent(raw);
    }
    const buf = st.tail.length ? cat([st.tail, data]) : data;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    const frames: Uint8Array[] = [];
    let pos = 0;
    while (pos + 4 <= buf.length) {
      const L = dv.getInt32(pos);
      if (L < 2 || L > MAX_LEN || (pos + 6 <= buf.length && dv.getInt16(pos + 4) < 0)) {
        // No es el protocolo esperado (¿cifrado servidor->cliente u otro socket?): este socket pasa sin tocar.
        st.mode = 'pass'; st.tail = EMPTY; clearTimeout(st.timer); st.timer = null;
        hub.diag.push(`trama inválida (longitud ${L}): socket en passthrough`);
        console.warn('[habbui/net] se pierde la lectura de entrantes en este socket (tramas no válidas)');
        return !raw && buf === chunk ? ev : msgEvent(raw ? cat([raw, buf]) : buf);
      }
      if (pos + 4 + L > buf.length) break;
      frames.push(buf.subarray(pos, pos + 4 + L)); pos += 4 + L;
    }
    st.tail = pos < buf.length ? buf.slice(pos) : EMPTY;
    clearTimeout(st.timer); st.timer = null;
    if (st.tail.length) {
      st.timer = setTimeout(() => release(ws, st), HOLD_MS);
      st.timer?.unref?.();
    }
    if (!frames.length) return raw ? msgEvent(raw) : null;
    if (hub.current?.ws !== ws) hub.switchCurrent(ws);
    let out: Uint8Array[] | null = null;
    let extra: Uint8Array[] = [];
    if (hub.sink) {
      ctx.inFrames = true; ctx.afterFrames = [];
      try { out = hub.sink.onFrames(ws, frames); } catch (e) { hub.fail('interceptores de entrantes', e); out = null; }
      finally { ctx.inFrames = false; extra = ctx.afterFrames; ctx.afterFrames = []; }
    }
    if (extra.length) st.post = true; // inyectado desde un interceptor: va justo detrás de este lote
    if (out === null) {
      if (!raw && !extra.length && buf === chunk && pos === chunk.length) return ev; // ruta rápida: el mismo evento
      const body = buf.subarray(0, pos);
      return msgEvent(cat([...(raw ? [raw] : []), body, ...extra]));
    }
    const parts = [...(raw ? [raw] : []), ...out, ...extra];
    return parts.length ? msgEvent(cat(parts)) : null;
  }

  /** Cola incompleta más de HOLD_MS: se reenvía tal cual y el resto de esa trama pasa sin tocar. */
  function release(ws: Any, st: Sock) {
    const t = st.tail; st.tail = EMPTY; st.timer = null;
    if (!t.length) return;
    hub.diag.push(`watchdog: cola de ${t.length} bytes liberada`);
    if (t.length >= 4) {
      const L = new DataView(t.buffer, t.byteOffset, t.byteLength).getInt32(0);
      st.skip = Math.max(0, 4 + L - t.length);
    } else st.mode = 'pass';
    deliver(ws, st, msgEvent(t));
  }

  return hub;
}
