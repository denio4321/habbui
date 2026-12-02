/**
 * Puente con el cliente HTML5 "classic-js" de Habbo (el cliente AIR pasado a JS, pintado con Pixi v8).
 *
 * Los nombres internos están ofuscados y su estado es privado (#x), así que el puente no lee el cliente:
 * se apoya en los ganchos de red de net-hooks.ts (habbui/early, en document_start), que ven el tráfico en
 * el WebSocket y en el codec del propio cliente.
 *
 *   entrantes: tramas completas del WebSocket -> interceptores -> el cliente recibe las tramas resultantes.
 *   salientes: bytes en claro que devuelve el encode del cliente -> interceptores -> el cliente los cifra.
 *   registro:  la estructura de los entrantes es la que lee el parser del cliente (exacta) o una suposición.
 */
import { HDirection } from '../protocol/hdirection';
import { HMessage } from '../protocol/hmessage';
import { HPacket } from '../protocol/hpacket';
import { PacketInfo, PacketInfoManager } from '../protocol/packetinfo';
import { clientRootOf } from './capture';
import { NET_KEY, type NetHub, type NetSink } from './net-hooks';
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

/** Entrante pendiente de loguear: espera a que el parser del cliente lo lea para conocer su estructura. */
interface Pending { bytes: Uint8Array; header: number; edited: boolean; injected: boolean; t: number; trace?: string[] }

const hubOf = (win: Any): NetHub | undefined => { try { return win?.[NET_KEY]; } catch { return undefined; } };
const EARLY = 'El puente de paquetes necesita habbui/early (installEarlyCapture) en document_start, antes del bundle del cliente.';

/** Ventana del cliente: la propia o un iframe del mismo origen que lo tenga. */
export function findClientWindow(win: Window = globalThis as Any): Window | null {
  const has = (w: Any) => !!hubOf(w) || !!clientRootOf(w);
  if (has(win)) return win;
  for (const f of Array.from(win.document?.querySelectorAll('iframe') ?? [])) {
    try { const w = (f as HTMLIFrameElement).contentWindow as Any; if (has(w)) return w; } catch { /* otro origen */ }
  }
  return null;
}

function scan(win: Any, start: unknown, pred: (o: Any) => boolean, maxNodes = 400000): Any | null {
  const seen = new WeakSet<object>(); const q: unknown[] = [start]; let n = 0;
  const isNode = (o: Any) => typeof win.Node === 'function' && o instanceof win.Node;
  for (let i = 0; i < q.length && n < maxNodes; i++) {
    const o = q[i] as Any;
    if (o === null || typeof o !== 'object' || seen.has(o)) continue;
    seen.add(o); n++;
    if (ArrayBuffer.isView(o) || o instanceof win.ArrayBuffer || isNode(o) || o === win) continue;
    try { if (pred(o)) return o; } catch { /* getters que lanzan */ }
    try {
      if (o instanceof win.Map) { for (const [k, v] of o) q.push(k, v); continue; }
      if (o instanceof win.Set || Array.isArray(o)) { for (const v of o) q.push(v); continue; }
      for (const k of Object.keys(o)) { let v; try { v = o[k]; } catch { continue; } if (v && typeof v === 'object') q.push(v); }
    } catch { /* proxies raros */ }
  }
  return null;
}

const isPlain = (o: Any) => !!o && typeof o === 'object' && Object.getPrototypeOf(o) === Object.prototype;
/** Mapa id -> clase: claves numéricas (≥50) y todos los valores funciones. */
function isIdMap(m: Any): boolean {
  let n = 0;
  for (const k of Object.keys(m)) { if (typeof m[k] !== 'function') return false; if (/^\d+$/.test(k)) n++; }
  return n >= 50;
}

/** ¿Los bytes ya leídos por el parser cubren exactamente el cuerpo del paquete? */
function fits(bytes: Uint8Array, trace: string[]): boolean {
  const st = trace.join('');
  if (!st) return bytes.length === 6;
  try { const p = new HPacket(bytes); p.read(st as Any); return p.isEOF() === 1; } catch { return false; }
}

export class HabboClientBridge {
  readonly win: Any;
  readonly packetInfo = new PacketInfoManager();
  info: ClientInfo = { host: '', port: 0, hotelVersion: '', clientIdentifier: '', client: 'HTML5' };

  #hub!: NetHub;
  #handlers: PacketHandler[] = [];
  #index = 0;
  #onConnectionChange: Array<() => void> = [];
  #logListeners: PacketLogListener[] = [];
  #fifo: Pending[] = [];                      // entrantes entregados al cliente y aún sin leer
  #outbox: Pending[] = [];                    // listos para loguear, en orden
  #traces = new WeakMap<object, Pending>();
  #flushQueued = false;
  #sweep?: Any;
  #tableTimer?: Any;
  #tableTries = 0;
  #wrapperSizes = new Map<Any, string>();     // constructor de envoltorio (short/byte/long) -> letra
  #warnedEdit = false;
  #sink: NetSink;

  private constructor(win: Any) {
    this.win = win;
    const self = this;
    this.#sink = {
      get tracing() { return self.#logListeners.length > 0; },
      onFrames: (_ws, frames) => self.#onFrames(frames),
      onWrapperStart: (w, id) => self.#onWrapperStart(w, id),
      onRead: (w, kind) => { self.#traces.get(w)?.trace?.push(kind); },
      onEncode: (ba, id, values) => self.#onEncode(ba, id, values),
      onSocket: () => self.#onSocket(),
    };
  }

  /** Registro de todos los paquetes (descifrados, formato G-Earth). Devuelve para darse de baja. */
  onLog(fn: PacketLogListener): () => void {
    this.#logListeners.push(fn);
    return () => { const i = this.#logListeners.indexOf(fn); if (i >= 0) this.#logListeners.splice(i, 1); };
  }

  /** Nombre conocido de un header (tabla cargada en packetInfo con name). */
  nameOf(direction: HDirection, headerId: number): string | null {
    return this.packetInfo.getAllPacketInfoFromHeaderId(direction, headerId).find((p) => p.name)?.name ?? null;
  }

  /** Diagnóstico de los ganchos de red: qué se encontró y qué se perdió. */
  get diagnostics(): readonly string[] { return this.#hub.diag; }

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

  /** Espera al cliente (hasta `timeout` ms) y se engancha al tráfico. Requiere habbui/early en document_start. */
  static async attach(win: Window = globalThis as Any, timeout = 120000): Promise<HabboClientBridge> {
    const t0 = Date.now();
    let cw: Any;
    while (!(cw = findClientWindow(win))) {
      if (Date.now() - t0 > timeout) throw new Error(`[habbui] No se encontró el cliente de Habbo. ${EARLY}`);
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
    const hub = hubOf(cw);
    if (!hub) throw new Error(`[habbui] ${EARLY}`);
    if (hub.v !== 1) throw new Error(`[habbui] Los ganchos de red son de otra versión (${String((hub as Any).v)}); actualiza habbui.`);
    const b = new HabboClientBridge(cw);
    b.#hub = hub;
    hub.ensureScan();
    while (!hub.current) {
      if (Date.now() - t0 > timeout) throw new Error('[habbui] No se encontró la conexión del cliente (¿aún no ha conectado?).');
      await new Promise((r) => setTimeout(r, 250));
      hub.ensureScan();
    }
    b.#readInfo();
    hub.sink = b.#sink;
    b.#sweep = cw.setInterval(() => b.#sweepOld(), 1000);
    b.#sweep?.unref?.();
    b.#tryTable();
    cw.__habbuiBridge = b;
    console.info(hub.summary());
    return b;
  }

  /** Todos los paquetes (entrantes y salientes) pasan por aquí, en orden de registro. */
  addHandler(h: PacketHandler): () => void { this.#handlers.push(h); return () => { const i = this.#handlers.indexOf(h); if (i >= 0) this.#handlers.splice(i, 1); }; }
  onConnectionChange(fn: () => void) { this.#onConnectionChange.push(fn); }

  // ---------- conexión e info ----------

  #onSocket() {
    this.#flushAll(); // lo pendiente era del socket anterior
    this.#readInfo();
    this.#tableTries = 0; this.#tryTable();
    for (const fn of [...this.#onConnectionChange]) { try { fn(); } catch (e) { console.error('[habbui] onConnectionChange', e); } }
  }

  #readInfo() {
    const ws = this.#hub.current?.ws;
    try { const u = new URL(ws.url); this.info.host = u.hostname; this.info.port = Number(u.port || 443); } catch { /* url rara */ }
    let src = '';
    try { src = Array.from(this.win.document.scripts as ArrayLike<HTMLScriptElement>).map((s) => s.src).find((s) => /classic-js/.test(s)) ?? ''; } catch { /* sin documento */ }
    this.info.hotelVersion = this.#hub.version || /\/(\d+_classic-js-[0-9a-f]+)\//.exec(src)?.[1] || '';
    this.info.clientIdentifier = 'classic-js';
  }

  // ---------- tabla de headers del cliente (mejor esfuerzo: nombres de clase ofuscados como "hash") ----------

  #tryTable() {
    if (this.#hasTable) return;
    clearTimeout(this.#tableTimer);
    let ok = false;
    try { ok = this.#loadTable(); } catch { /* nunca falla attach */ }
    if (ok) return;
    if (++this.#tableTries < 6) { this.#tableTimer = this.win.setTimeout(() => this.#tryTable(), 5000); this.#tableTimer?.unref?.(); }
    else this.#hub.diag.push('tabla del cliente: no encontrada (los nombres vienen de Sulek)');
  }
  #hasTable = false;

  #loadTable(): boolean {
    const root = clientRootOf(this.win);
    if (!root) return false;
    const holder = scan(this.win, root, (o) => {
      const ks = Object.keys(o);
      if (ks.length < 2) return false;
      let n = 0;
      for (const k of ks) if (isPlain(o[k]) && isIdMap(o[k])) n++;
      return n >= 2;
    });
    if (!holder) return false;
    const maps = Object.keys(holder).filter((k) => isPlain(holder[k]) && isIdMap(holder[k]));
    let events: Any = isPlain(holder.events) && isIdMap(holder.events) ? holder.events : null;
    let composers: Any = isPlain(holder.composers) && isIdMap(holder.composers) ? holder.composers : null;
    if (!events || !composers) {
      const msgKey = this.#hub.conn?.msgKey;
      const learned = this.#hub.learned;
      const isComp = (m: Any) => {
        const first = Object.values(m)[0] as Any;
        if (msgKey && first?.prototype && Object.prototype.hasOwnProperty.call(first.prototype, msgKey)) return true;
        return [...learned].some(([id, cls]) => m[id] === cls);
      };
      composers = maps.map((k) => holder[k]).find(isComp);
      events = maps.map((k) => holder[k]).find((m) => m !== composers);
    }
    if (!events || !composers) return false;
    for (const [dir, m] of [[HDirection.TOCLIENT, events], [HDirection.TOSERVER, composers]] as Array<[HDirection, Any]>) {
      for (const id of Object.keys(m)) if (/^\d+$/.test(id)) this.packetInfo.add(new PacketInfo(dir, Number(id), m[id].name, null, null, 'client'));
    }
    this.#hasTable = true;
    return true;
  }

  // ---------- flujo ----------

  #dispatch(msg: HMessage) {
    for (const h of [...this.#handlers]) {
      try { msg.getPacket().resetReadIndex(); h(msg); } catch (e) { console.error('[habbui] interceptor', e); }
    }
    msg.getPacket().resetReadIndex();
  }

  // ---------- entrantes ----------

  /** Tramas completas del servidor. null = el cliente recibe lo mismo; si no, las tramas que se le entregan. */
  #onFrames(frames: Uint8Array[]): Uint8Array[] | null {
    if (!this.#handlers.length) {
      for (const f of frames) this.#enqueue({ bytes: f.slice(), header: new DataView(f.buffer, f.byteOffset).getInt16(4), edited: false, injected: false, t: Date.now() });
      return null;
    }
    const out: Uint8Array[] = [];
    let changed = false;
    for (const f of frames) {
      const packet = new HPacket(f);
      const msg = new HMessage(packet, HDirection.TOCLIENT, this.#index++);
      this.#dispatch(msg);
      if (msg.blocked) { changed = true; this.#log(HDirection.TOCLIENT, new HPacket(f), null, { blocked: true }); continue; }
      const p = msg.getPacket();
      const edited = p !== packet || p.isReplaced(); // toda edición de HPacket marca isReplaced
      if (edited && p.isCorrupted()) {
        console.warn('[habbui] un interceptor dejó un paquete entrante con longitud inválida: se entrega el original');
      } else if (edited) {
        changed = true;
        const bytes = p.toBytes().slice();
        this.#enqueue({ bytes, header: p.headerId(), edited: true, injected: false, t: Date.now() });
        out.push(bytes);
        continue;
      }
      this.#enqueue({ bytes: f.slice(), header: packet.headerId(), edited: false, injected: false, t: Date.now() });
      out.push(f);
    }
    return changed ? out : null;
  }

  #enqueue(e: Pending) {
    if (!this.#logListeners.length) return;
    if (!this.#hub.wrapper) { this.#emit(e); return; } // sin trazado: estructura supuesta al momento
    this.#fifo.push(e);
  }

  /** El cliente empieza a leer un paquete: se empareja con el primero de la cola que tenga ese header. */
  #onWrapperStart(w: object, id: unknown) {
    const k = this.#fifo.findIndex((e) => e.header === Number(id));
    if (k < 0) return;
    this.#outbox.push(...this.#fifo.splice(0, k)); // los saltados no los leyó nadie: estructura supuesta
    const [e] = this.#fifo.splice(0, 1);
    e.trace = [];
    this.#traces.set(w, e);
    this.#outbox.push(e);
    this.#queueFlush();
  }

  #queueFlush() {
    if (this.#flushQueued) return;
    this.#flushQueued = true;
    queueMicrotask(() => this.#flush());
  }
  #flush() {
    this.#flushQueued = false;
    const list = this.#outbox; this.#outbox = [];
    for (const e of list) this.#emit(e);
  }
  #flushAll() {
    this.#outbox.push(...this.#fifo.splice(0));
    this.#flush();
  }
  #sweepOld() {
    const cut = Date.now() - 1500;
    let n = 0;
    while (n < this.#fifo.length && this.#fifo[n].t < cut) n++;
    if (n) { this.#outbox.push(...this.#fifo.splice(0, n)); this.#queueFlush(); }
  }

  #emit(e: Pending) {
    const exact = !!e.trace && fits(e.bytes, e.trace);
    this.#log(HDirection.TOCLIENT, new HPacket(e.bytes), exact ? e.trace!.join('') : null, { edited: e.edited, injected: e.injected });
  }

  // ---------- salientes ----------

  /** Estructura de un mensaje saliente a partir de sus valores, con los mismos tipos que usa el codificador. */
  #outgoingStructure(values: Any[]): string | null {
    const c = this.#hub.codec, hb = this.#hub.ba;
    if (!c || !hb) return null;
    let st = '';
    try {
      for (const v of values ?? []) {
        if (typeof v === 'string') st += 'S';
        else if (typeof v === 'number') { if (Number.isInteger(v)) st += 'i'; }
        else if (typeof v === 'boolean') st += 'B';
        else if (v && typeof v === 'object' && 'value' in v) {
          // Envoltorios de short / byte / long: se mide cuánto ocupan codificados (una vez por clase).
          let k = this.#wrapperSizes.get(v.constructor);
          if (!k) {
            const size = hb.toU8(c.origEncode.call(c.self, 0, [v]))!.length - 6;
            k = size === 1 ? 'b' : size === 2 ? 's' : size === 8 ? 'l' : '?';
            this.#wrapperSizes.set(v.constructor, k);
          }
          if (k === '?') return null;
          st += k;
        } else return null; // bytes u otro tipo raro: mejor adivinar
      }
    } catch { return null; }
    return st;
  }

  #onEncode(ba: Any, id: number, values: Any[]): Any {
    if (!this.#handlers.length && !this.#logListeners.length) return undefined;
    const hb = this.#hub.ba;
    if (!hb || typeof id !== 'number' || id < 0) return undefined;
    const raw = hb.toU8(ba);
    if (!raw) return undefined;
    const packet = new HPacket(raw);
    const msg = new HMessage(packet, HDirection.TOSERVER, this.#index++);
    this.#dispatch(msg);
    const p = msg.getPacket();
    const edited = p !== packet || p.isReplaced();
    if (this.#logListeners.length) {
      this.#log(HDirection.TOSERVER, msg.blocked ? new HPacket(raw) : p, edited ? null : this.#outgoingStructure(values), { blocked: msg.blocked, edited });
    }
    if (msg.blocked) return hb.empty();
    if (!edited) return undefined;
    if (!hb.canWrite || p.isCorrupted()) {
      if (!this.#warnedEdit) { this.#warnedEdit = true; console.warn('[habbui] no se puede editar este saliente: se envía el original'); }
      return undefined;
    }
    return hb.from(p.toBytes());
  }

  // ---------- inyección ----------

  /**
   * Envía bytes ya formados ([len][header][datos]) al servidor, cifrados como lo haría el cliente.
   * Pasa por el send del cliente: durante la autenticación se encola y devuelve false (se envía al terminar).
   */
  sendRaw(bytes: Uint8Array): boolean {
    if (this.#hub.validFrames(bytes)?.length !== 1) return false;
    const ok = this.#hub.toServer(bytes);
    if (ok) this.#log(HDirection.TOSERVER, new HPacket(bytes), null, { injected: true });
    return ok;
  }

  /**
   * Entrega bytes ([len][header][datos], una o varias tramas completas) al cliente como si vinieran del servidor.
   * No pasan por interceptores. Normalmente el cliente ya los ha procesado al volver; las excepciones son
   * llamarlo desde dentro de un interceptor de entrantes o del propio dispatch del cliente (justo tras el lote en
   * curso, en la misma tarea) y antes del primer paquete del servidor de la sesión (en el siguiente tick).
   */
  receiveRaw(bytes: Uint8Array): boolean {
    const frames = this.#hub.validFrames(bytes);
    if (!frames) return false;
    const mine: Pending[] = [];
    if (this.#logListeners.length) {
      for (const f of frames) mine.push({ bytes: f.slice(), header: new DataView(f.buffer, f.byteOffset).getInt16(4), edited: false, injected: true, t: Date.now() });
      if (this.#hub.wrapper) this.#fifo.push(...mine);
    }
    let ok = false;
    try { ok = this.#hub.toClient(bytes); } finally {
      if (!ok) this.#fifo = this.#fifo.filter((e) => !mine.includes(e));
      else if (!this.#hub.wrapper) for (const e of mine) this.#emit(e);
      this.#flush();
    }
    return ok;
  }

  dispose() {
    if (this.#hub?.sink === this.#sink) this.#hub.sink = null;
    if (this.#sweep) this.win.clearInterval(this.#sweep);
    clearTimeout(this.#tableTimer);
    this.#handlers = [];
    this.#fifo = []; this.#outbox = [];
    delete this.win.__habbuiBridge;
  }
}
