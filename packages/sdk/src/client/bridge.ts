/**
 * Puente con el cliente HTML5 "classic-js" de Habbo (el cliente AIR pasado a JS, pintado con Pixi v8).
 *
 * Los nombres internos están ofuscados y CAMBIAN en cada build, así que aquí nada se busca por
 * nombre ofuscado: se localiza por nombres públicos que sobreviven (send, processReceivedData,
 * encode, getMessageArray, writeBytes, flush, toUint8Array…) y leyendo el código de esos métodos.
 *
 *   entrantes: el servidor no cifra. Al llamarse processReceivedData(), el búfer de entrada de la
 *              conexión tiene los bytes en claro desde la posición 0 -> se parten en paquetes, pasan
 *              por los interceptores y se reescribe el búfer si algo cambió.
 *   salientes: send(composer) = encode(id, getMessageArray()) -> cifrar -> socket.writeBytes/flush.
 *              Se codifica igual para ver los bytes en claro; si se modifican, se envían con sendRaw().
 */
import { HDirection } from '../protocol/hdirection';
import { HMessage } from '../protocol/hmessage';
import { HPacket } from '../protocol/hpacket';
import { PacketInfo, PacketInfoManager } from '../protocol/packetinfo';
import { clientRootOf } from './capture';
import { guessStructure, toGEarthExpression } from '../protocol/expression';

type Any = any;
export type PacketHandler = (msg: HMessage) => void;

/** Una línea del registro de paquetes, como en el logger de G-Earth. */
export interface PacketLogEntry {
  time: number;
  direction: HDirection;
  headerId: number;
  /** Paquete completo ([len][header][datos]) tal como lo vio el cliente o el servidor. */
  packet: HPacket;
  /** Bytes en formato G-Earth: [0][0][0][6][8]7… */
  readonly string: string;
  /** Expresión G-Earth: {h:2103}{i:42} (o {out:Nombre}{i:42} si hay nombre). */
  readonly expression: string;
  /** Estructura (letras de HPacket.read). */
  readonly structure: string;
  /** true si la estructura es la real (leída por el cliente); false si es una suposición. */
  exact: boolean;
  blocked: boolean;
  /** Enviado/inyectado por una extensión (sendToServer/sendToClient). */
  injected: boolean;
  /** Modificado por una extensión. */
  edited: boolean;
}
export type PacketLogListener = (e: PacketLogEntry) => void;

export interface ClientInfo {
  host: string;
  port: number;
  hotelVersion: string;
  clientIdentifier: string;
  client: 'HTML5';
}

const SRC_REGISTRY = 'Unknown message event class';
const RE_ENCODE = /this\.(\w+)\.encode\(\w+,\w+\.getMessageArray\(\)\)/;
const RE_CIPHER_WRITE = /this\.(\w+)\.(\w+)\((\w+)\),this\.(\w+)\.writeBytes\(\3\)/;
const RE_INBUF = /this\.(\w+)\.position=0,this\.\1\.bytesAvailable===0/;

/** Ventana del cliente: la propia o un iframe del mismo origen que lo tenga. */
export function findClientWindow(win: Window = globalThis as Any): Window | null {
  if (clientRootOf(win)) return win;
  for (const f of Array.from(win.document?.querySelectorAll('iframe') ?? [])) {
    try { const w = (f as HTMLIFrameElement).contentWindow as Any; if (clientRootOf(w)) return w; } catch { /* otro origen */ }
  }
  return null;
}

function scan(win: Any, start: unknown, pred: (o: Any) => boolean, maxNodes = 400000): Any | null {
  const seen = new WeakSet<object>(); const q: unknown[] = [start]; let n = 0;
  for (let i = 0; i < q.length && n < maxNodes; i++) {
    const o = q[i] as Any;
    if (o === null || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o); n++;
    if (ArrayBuffer.isView(o) || o instanceof win.ArrayBuffer || o instanceof win.Node || o === win) continue;
    try { if (pred(o)) return o; } catch { /* getters que lanzan */ }
    try {
      if (o instanceof win.Map) { for (const [k, v] of o) q.push(k, v); continue; }
      if (o instanceof win.Set || Array.isArray(o)) { for (const v of o) q.push(v); continue; }
      for (const k of Object.keys(o)) { let v; try { v = o[k]; } catch { continue; } if (v && typeof v === 'object') q.push(v); }
    } catch { /* proxies raros */ }
  }
  return null;
}

/** Métodos del prototipo (con herencia) cuyo código cumple `test`. */
function methodsWhere(obj: Any, test: (src: string) => boolean): Array<{ key: string; src: string }> {
  const out: Array<{ key: string; src: string }> = [];
  for (let p = Object.getPrototypeOf(obj); p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const key of Object.getOwnPropertyNames(p)) {
      if (key === 'constructor') continue; // su código es la clase entera: daría falsos positivos
      const d = Object.getOwnPropertyDescriptor(p, key);
      if (typeof d?.value !== 'function') continue;
      const src = Function.prototype.toString.call(d.value);
      if (test(src)) out.push({ key, src });
    }
  }
  return out;
}

export class HabboClientBridge {
  readonly win: Any;
  readonly packetInfo = new PacketInfoManager();
  info: ClientInfo = { host: '', port: 0, hotelVersion: '', clientIdentifier: '', client: 'HTML5' };

  #registry: Any;
  #composerIds!: Map<string, number>;
  #listeners!: Map<number, Any[]>;
  #conn: Any = null;
  #keys = { encoder: '', cipher: '', cipherMethod: '', socket: '', inBuf: '' };
  #origSend!: (...a: Any[]) => Any;
  #origProcess!: () => Any;
  #handlers: PacketHandler[] = [];
  #index = 0;
  #watch?: number;
  #onConnectionChange: Array<() => void> = [];
  #logListeners: PacketLogListener[] = [];
  #codecHook?: [Any, string];
  #pending: Any[] = [];                       // wrappers entrantes del lote actual
  #edited = new WeakSet<object>();            // wrappers que una extensión modificó
  #tracedProtos = new WeakSet<object>();
  #wrapperSizes = new Map<Any, string>();     // constructor de envoltorio (short/byte/long) -> letra

  private constructor(win: Any) { this.win = win; }

  /** Registro de todos los paquetes (descifrados, formato G-Earth). Devuelve para darse de baja. */
  onLog(fn: PacketLogListener): () => void {
    this.#logListeners.push(fn);
    return () => { const i = this.#logListeners.indexOf(fn); if (i >= 0) this.#logListeners.splice(i, 1); };
  }

  /** Nombre conocido de un header (tabla cargada en packetInfo con name). */
  nameOf(direction: HDirection, headerId: number): string | null {
    return this.packetInfo.getAllPacketInfoFromHeaderId(direction, headerId).find((p) => p.name)?.name ?? null;
  }

  #log(direction: HDirection, packet: HPacket, structure: string | null, flags: { blocked?: boolean; injected?: boolean; edited?: boolean } = {}) {
    if (!this.#logListeners.length) return;
    // Bytes, expresión y estructura supuesta son caros: se calculan solo si alguien los lee.
    const self = this;
    let st: string | null = structure, str: string | null = null, exp: string | null = null;
    const entry: PacketLogEntry = {
      time: Date.now(), direction, headerId: packet.headerId(), packet,
      get string() { return (str ??= packet.toString()); },
      get structure() { return (st ??= guessStructure(packet)); },
      get expression() { return (exp ??= toGEarthExpression(packet, this.structure, direction, self.nameOf(direction, packet.headerId()))); },
      exact: structure !== null,
      blocked: !!flags.blocked, injected: !!flags.injected, edited: !!flags.edited,
    };
    for (const fn of [...this.#logListeners]) { try { fn(entry); } catch (e) { console.error('[habbui] log', e); } }
  }

  /** Espera al cliente (hasta `timeout` ms) y se engancha a su conexión. */
  static async attach(win: Window = globalThis as Any, timeout = 120000): Promise<HabboClientBridge> {
    const t0 = Date.now();
    let cw: Any;
    while (!(cw = findClientWindow(win))) {
      if (Date.now() - t0 > timeout) throw new Error('[habbui] No se encontró el cliente de Habbo: ni el global __habboAirLauncher ni la captura temprana de HabboAir. ¿Se cargó habbui en document_start?');
      await new Promise((r) => setTimeout(r, 500));
    }
    // Varias extensiones pueden arrancar a la vez: todas comparten el mismo puente.
    if (cw.__habbuiBridge) return cw.__habbuiBridge as HabboClientBridge;
    if (cw.__habbuiBridgePending) return cw.__habbuiBridgePending as Promise<HabboClientBridge>;
    const pending = HabboClientBridge.#create(cw, t0, timeout);
    cw.__habbuiBridgePending = pending;
    try { return await pending; } finally { delete cw.__habbuiBridgePending; }
  }

  static async #create(cw: Any, t0: number, timeout: number): Promise<HabboClientBridge> {
    const b = new HabboClientBridge(cw);
    while (!b.#findRegistry()) {
      if (Date.now() - t0 > timeout) throw new Error('[habbui] No se encontró el registro de mensajes del cliente.');
      await new Promise((r) => setTimeout(r, 1000));
    }
    while (!b.#hookConnection()) {
      if (Date.now() - t0 > timeout) throw new Error('[habbui] No se encontró la conexión del cliente (¿aún no ha conectado?).');
      await new Promise((r) => setTimeout(r, 1000));
    }
    // Si el cliente reconecta crea otra conexión: volver a engancharse.
    b.#watch = cw.setInterval(() => { if (b.#currentConnection() !== b.#conn) b.#hookConnection(); }, 2000);
    cw.__habbuiBridge = b;
    return b;
  }

  /** Todos los paquetes (entrantes y salientes) pasan por aquí, en orden de registro. */
  addHandler(h: PacketHandler): () => void { this.#handlers.push(h); return () => { const i = this.#handlers.indexOf(h); if (i >= 0) this.#handlers.splice(i, 1); }; }
  onConnectionChange(fn: () => void) { this.#onConnectionChange.push(fn); }

  // ---------- localización ----------

  #findRegistry(): boolean {
    const root = clientRootOf(this.win);
    if (!root) return false;
    const reg = scan(this.win, root, (o) => methodsWhere(o, (s) => s.includes(SRC_REGISTRY)).length > 0);
    if (!reg) return false;
    const maps = Object.values(reg).filter((v) => v instanceof this.win.Map) as Map<Any, Any>[];
    const listeners = maps.find((m) => [...m.values()].some(Array.isArray)) as Map<number, Any[]> | undefined;
    // El mapa de composers es el que usa el método que lanza "Duplicate message ID definition for composer class".
    const compSrc = methodsWhere(reg, (s) => s.includes('for composer class'))[0]?.src ?? '';
    const compKey = /this\.(\w+)\.has\(/.exec(compSrc)?.[1];
    const evSrc = methodsWhere(reg, (s) => s.includes('for event class'))[0]?.src ?? '';
    const evKey = /this\.(\w+)\.has\(/.exec(evSrc)?.[1];
    if (!listeners || !compKey || !evKey) return false;
    this.#registry = reg;
    this.#listeners = listeners;
    this.#composerIds = reg[compKey];
    // Tabla de headers del cliente: nombres de clase ofuscados como "hash" (cambian por build).
    for (const [name, id] of reg[evKey] as Map<string, number>) this.packetInfo.add(new PacketInfo(HDirection.TOCLIENT, id, name, null, null, 'client'));
    for (const [name, id] of this.#composerIds) this.packetInfo.add(new PacketInfo(HDirection.TOSERVER, id, name, null, null, 'client'));
    return true;
  }

  #currentConnection(): Any {
    for (const evs of this.#listeners.values()) { const c = evs?.[0]?.connection; if (c) return c; }
    return null;
  }

  #hookConnection(): boolean {
    const conn = this.#currentConnection();
    if (!conn || typeof conn.send !== 'function' || typeof conn.processReceivedData !== 'function') return false;
    const proto = Object.getPrototypeOf(conn);
    const sendSrc = Function.prototype.toString.call(proto.send);
    const enc = RE_ENCODE.exec(sendSrc);
    const cw = RE_CIPHER_WRITE.exec(sendSrc);
    const inBuf = methodsWhere(conn, (s) => RE_INBUF.test(s))[0];
    if (!enc || !cw || !inBuf) { console.warn('[habbui] La forma de send/processReceivedData no es la esperada: build no soportada.'); return false; }
    this.#keys = { encoder: enc[1], cipher: cw[1], cipherMethod: cw[2], socket: cw[4], inBuf: RE_INBUF.exec(inBuf.src)![1] };
    this.#origSend = proto.send;
    this.#origProcess = proto.processReceivedData;
    this.#conn = conn;
    this.#readInfo();

    const self = this;
    // Propiedades propias de la instancia: tapan las del prototipo sin tocar a otras conexiones.
    conn.send = function (composer: Any, ...rest: Any[]) { return self.#onOutgoing(this, composer, rest); };
    conn.processReceivedData = function () {
      self.#onIncoming(this);
      try { return self.#origProcess.call(this); } finally { self.#flushIncomingLog(); }
    };
    // El codificador también parte los paquetes entrantes en envoltorios (_id, _data): se capturan
    // para trazar qué lee el parser del cliente y tener la estructura exacta.
    const codec = conn[this.#keys.encoder];
    const split = codec && methodsWhere(codec, (s) => s.includes('Invalid message length'))[0];
    if (split && !Object.prototype.hasOwnProperty.call(codec, split.key)) {
      this.#codecHook = [codec, split.key];
      const orig = codec[split.key];
      codec[split.key] = function (...a: Any[]) {
        const res = orig.apply(this, a);
        if (Array.isArray(res)) for (const w of res) self.#trackWrapper(w);
        return res;
      };
    }
    for (const fn of this.#onConnectionChange) fn();
    return true;
  }

  #readInfo() {
    const sock = this.#conn[this.#keys.socket];
    const ws = sock && Object.values(sock).find((v) => v instanceof this.win.WebSocket) as WebSocket | undefined;
    if (ws) { try { const u = new URL(ws.url); this.info.host = u.hostname; this.info.port = Number(u.port || 443); } catch { /* url rara */ } }
    const src = Array.from(this.win.document.scripts as ArrayLike<HTMLScriptElement>).map((s) => s.src).find((s) => /classic-js/.test(s)) ?? '';
    this.info.hotelVersion = /\/(\d+_classic-js-[0-9a-f]+)\//.exec(src)?.[1] ?? '';
    this.info.clientIdentifier = 'classic-js';
  }

  // ---------- ByteArray del cliente ----------

  #toU8(ba: Any): Uint8Array { return Uint8Array.from(ba.toUint8Array()); }
  #newBA(bytes: Uint8Array): Any {
    const Ctor = this.#conn[this.#keys.inBuf]?.constructor;
    const ba = new Ctor();
    for (const b of bytes) ba.writeByte(b);
    ba.position = 0;
    return ba;
  }

  // ---------- flujo ----------

  #dispatch(msg: HMessage) {
    for (const h of [...this.#handlers]) {
      try { msg.getPacket().resetReadIndex(); h(msg); } catch (e) { console.error('[habbui] interceptor', e); }
    }
    msg.getPacket().resetReadIndex();
  }

  /** Marcas (editado / inyectado) de los paquetes entrantes del lote, en el orden en que el cliente los partirá. */
  #batchFlags: Array<{ edited?: boolean; injected?: boolean }> = [];

  #onIncoming(conn: Any) {
    if (!this.#handlers.length) return;
    const buf = conn[this.#keys.inBuf];
    if (!buf || buf.length === 0) return;
    const bytes = this.#toU8(buf);
    const view = new DataView(bytes.buffer);
    const out: Uint8Array[] = [];
    let pos = 0, changed = false;
    while (pos + 4 <= bytes.length) {
      const len = view.getInt32(pos);
      if (pos + 4 + len > bytes.length) break;
      const raw = bytes.subarray(pos, pos + 4 + len); // HPacket copia: una sola copia por paquete
      pos += 4 + len;
      const packet = new HPacket(raw);
      const msg = new HMessage(packet, HDirection.TOCLIENT, this.#index++);
      this.#dispatch(msg);
      if (msg.blocked) { changed = true; this.#log(HDirection.TOCLIENT, new HPacket(raw), null, { blocked: true }); continue; }
      const p = msg.getPacket();
      // Toda edición de HPacket marca isReplaced; setPacket() cambia el objeto.
      const edited = p !== packet || p.isReplaced();
      if (edited) changed = true;
      this.#batchFlags.push({ edited });
      out.push(p.toBytes());
    }
    if (!changed) return;
    out.push(bytes.subarray(pos)); // paquete incompleto: se queda para la próxima vez
    conn[this.#keys.inBuf] = this.#newBA(concat(out));
  }

  /** Primer envoltorio entrante: se instrumentan sus métodos de lectura para saber qué lee el parser. */
  #trackWrapper(w: Any) {
    if (!w || typeof w !== 'object' || !('_data' in w)) return;
    const proto = Object.getPrototypeOf(w);
    if (!this.#tracedProtos.has(proto)) {
      this.#tracedProtos.add(proto);
      const kinds: Array<[RegExp, string]> = [
        [/readUTF\(\)/, 'S'], [/readUnsignedInt\(\)[\s\S]*readUnsignedInt\(\)/, 'l'], [/\.readInt\(\)/, 'i'],
        [/\.readBoolean\(\)/, 'B'], [/\.readShort\(\)/, 's'], [/\.readByte\(\)/, 'b'], [/\.readFloat\(\)/, 'f'], [/\.readDouble\(\)/, 'd'],
      ];
      for (const key of Object.getOwnPropertyNames(proto)) {
        const d = Object.getOwnPropertyDescriptor(proto, key);
        if (typeof d?.value !== 'function' || key === 'constructor' || key === 'toString') continue;
        const src = Function.prototype.toString.call(d.value);
        const kind = kinds.find(([re]) => re.test(src))?.[1];
        if (!kind) continue;
        const orig = d.value;
        proto[key] = function (this: Any, ...a: Any[]) { this.__hbTrace?.push(kind); return orig.apply(this, a); };
      }
    }
    w.__hbTrace = [];
    this.#pending.push(w);
  }

  /** Tras procesar el lote: cada paquete entrante con la estructura que leyó el cliente. */
  #flushIncomingLog() {
    const batch = this.#pending; this.#pending = [];
    const flags = this.#batchFlags; this.#batchFlags = [];
    if (!this.#logListeners.length) return;
    batch.forEach((w, i) => {
      const body = this.#toU8(w._data);
      const full = new Uint8Array(body.length + 4);
      new DataView(full.buffer).setInt32(0, body.length);
      full.set(body, 4);
      const packet = new HPacket(full);
      const hasParser = (this.#listeners.get(packet.headerId())?.length ?? 0) > 0;
      const trace: string[] = w.__hbTrace ?? [];
      this.#log(HDirection.TOCLIENT, packet, hasParser ? trace.join('') : null, flags[i] ?? {});
      delete w.__hbTrace;
    });
  }

  /** Estructura de un mensaje saliente a partir de getMessageArray(), con los mismos tipos que usa el codificador. */
  #outgoingStructure(values: Any[], encoder: Any): string | null {
    let st = '';
    for (const v of values ?? []) {
      if (typeof v === 'string') st += 'S';
      else if (typeof v === 'number') { if (Number.isInteger(v)) st += 'i'; }
      else if (typeof v === 'boolean') st += 'B';
      else if (v && typeof v === 'object' && 'value' in v) {
        // Envoltorios de short / byte / long: se mide cuánto ocupan codificados (una vez por clase).
        let k = this.#wrapperSizes.get(v.constructor);
        if (!k) {
          const size = encoder.encode(0, [v]).length - 6;
          k = size === 1 ? 'b' : size === 2 ? 's' : size === 8 ? 'l' : '?';
          this.#wrapperSizes.set(v.constructor, k);
        }
        if (k === '?') return null;
        st += k;
      } else return null; // bytes u otro tipo raro: mejor adivinar
    }
    return st;
  }

  #onOutgoing(conn: Any, composer: Any, rest: Any[]): Any {
    const active = this.#handlers.length > 0 || this.#logListeners.length > 0;
    if (!active) return this.#origSend.call(conn, composer, ...rest);
    const id = this.#composerIds.get(composer?.constructor?.name);
    const encoder = conn[this.#keys.encoder];
    if (id == null || id < 0 || !encoder) return this.#origSend.call(conn, composer, ...rest);
    const values = composer.getMessageArray();
    const raw = this.#toU8(encoder.encode(id, values));
    const packet = new HPacket(raw);
    const msg = new HMessage(packet, HDirection.TOSERVER, this.#index++);
    this.#dispatch(msg);
    const p = msg.getPacket();
    const edited = p !== packet || p.isReplaced();
    if (this.#logListeners.length) {
      this.#log(HDirection.TOSERVER, msg.blocked ? new HPacket(raw) : p, edited ? null : this.#outgoingStructure(values, encoder), { blocked: msg.blocked, edited });
    }
    if (msg.blocked) return false;
    if (!edited) return this.#origSend.call(conn, composer, ...rest);
    return this.#writeRaw(p.toBytes());
  }

  // ---------- inyección ----------

  #writeRaw(bytes: Uint8Array): boolean {
    const conn = this.#conn;
    const sock = conn?.[this.#keys.socket];
    if (!sock?.connected) return false;
    const ba = this.#newBA(bytes);
    const cipher = conn[this.#keys.cipher];
    if (cipher) cipher[this.#keys.cipherMethod](ba);
    sock.writeBytes(ba);
    sock.flush();
    return true;
  }

  /** Envía bytes ya formados ([len][header][datos]) al servidor, cifrados como lo haría el cliente. */
  sendRaw(bytes: Uint8Array): boolean {
    const ok = this.#writeRaw(bytes);
    if (ok) this.#log(HDirection.TOSERVER, new HPacket(bytes), null, { injected: true });
    return ok;
  }

  /** Entrega bytes ([len][header][datos]) al cliente como si vinieran del servidor. No pasan por interceptores. */
  receiveRaw(bytes: Uint8Array): boolean {
    const conn = this.#conn;
    if (!conn) return false;
    const pending = conn[this.#keys.inBuf] ? this.#toU8(conn[this.#keys.inBuf]) : new Uint8Array(0);
    // Delante de lo pendiente: lo pendiente es, como mucho, un paquete a medias.
    conn[this.#keys.inBuf] = this.#newBA(concat([bytes, pending]));
    this.#batchFlags = [{ injected: true }];
    try { this.#origProcess.call(conn); } finally { this.#flushIncomingLog(); }
    return true;
  }

  dispose() {
    if (this.#watch) this.win.clearInterval(this.#watch);
    if (this.#conn) { delete this.#conn.send; delete this.#conn.processReceivedData; }
    if (this.#codecHook) { delete this.#codecHook[0][this.#codecHook[1]]; this.#codecHook = undefined; }
    this.#handlers = [];
    delete this.win.__habbuiBridge;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
