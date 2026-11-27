/**
 * Extension con la API de gnode-api, pero corriendo dentro del cliente (sin G-Earth ni sockets).
 * Para portar una extensión de gnode basta con cambiar el import:
 *   import { Extension, HDirection, HPacket, HEntity } from 'gnode-api'
 *   -> const { Extension, HDirection, HPacket, HEntity } = Habbui
 * Varias extensiones comparten el mismo puente y se encadenan como en G-Earth.
 */
import { Emitter } from '../protocol/emitter';
import { HDirection } from '../protocol/hdirection';
import { HMessage } from '../protocol/hmessage';
import { HPacket } from '../protocol/hpacket';
import { PacketInfoManager, type PacketInfoJSON } from '../protocol/packetinfo';
import { loadSulekPacketInfo, type TextFetch } from './remote-names';
import { HabboClientBridge } from './bridge';

export interface ExtensionInfo { name: string; description: string; version: string; author: string }
export interface ExtensionOptions {
  /** Ventana donde buscar el cliente (por defecto la actual; también mira sus iframes). */
  window?: Window;
  /** Nombres de paquetes ('Users', 'Chat'…) para interceptByNameOrHash. */
  packetNames?: PacketInfoJSON[] | PacketInfoManager;
  /**
   * Nombres de Sulek por la versión del cliente, como G-Earth. Por defecto true. Pasa una función para descargar
   * tú el JSON (Sulek no tiene CORS; Habbui Studio lo hace desde su service worker). Los de `packetNames` mandan.
   */
  remotePacketInfo?: boolean | TextFetch;
}

type Listener = (msg: HMessage) => void;
type Key = number | string;

export class Extension extends Emitter {
  readonly extensionInfo: ExtensionInfo;
  #opts: ExtensionOptions;
  #bridge?: HabboClientBridge;
  #names?: PacketInfoManager;
  #remote?: PacketInfoManager;
  #listeners: [Map<Key, Listener[]>, Map<Key, Listener[]>] = [new Map(), new Map()];

  constructor(extensionInfo: ExtensionInfo, opts: ExtensionOptions | string[] = {}) {
    super();
    if (!extensionInfo || !['name', 'description', 'version', 'author'].every((k) => k in extensionInfo)) {
      throw new Error('Extension.constructor: extensionInfo object requires name, description, version and author');
    }
    this.extensionInfo = extensionInfo;
    // gnode recibe process.argv como 2º argumento: se ignora si llega un array.
    this.#opts = Array.isArray(opts) ? {} : opts;
    const n = this.#opts.packetNames;
    if (n) this.#names = n instanceof PacketInfoManager ? n : PacketInfoManager.fromJSON(n);
  }

  #offs: Array<() => void> = [];
  #disposed = false;

  async run(): Promise<void> {
    const b = await HabboClientBridge.attach(this.#opts.window ?? (globalThis as any));
    if (this.#disposed) return;
    this.#bridge = b;
    this.#offs.push(b.addHandler((m) => this.#modify(m)));
    this.emit('init');
    const i = b.info;
    this.emit('connect', i.host, i.port, i.hotelVersion, i.clientIdentifier, i.client);
    this.emit('start');
    this.#loadRemote(i.hotelVersion);
    b.onConnectionChange(() => { this.emit('end'); this.emit('connect', i.host, i.port, i.hotelVersion, i.clientIdentifier, i.client); this.emit('start'); });
    this.writeToConsole(`Extension "${this.extensionInfo.name}" successfully initialized`, 'green');
  }

  async #loadRemote(version: string) {
    const r = this.#opts.remotePacketInfo ?? true;
    if (!r || !version) return;
    const entries = await loadSulekPacketInfo(version, typeof r === 'function' ? { fetch: r } : {});
    if (this.#disposed || !entries.length) return;
    this.#remote = PacketInfoManager.fromJSON(entries, 'Sulek');
    this.emit('packetinfo', entries.length);
  }

  /** Nombre del paquete (de `packetNames` o de Sulek), o null si no se conoce. */
  packetName(d: HDirection, headerId: number): string | null {
    for (const pim of [this.#names, this.#remote]) {
      const n = pim?.getPacketInfoFromHeaderId(d, headerId)?.name;
      if (n) return n;
    }
    return null;
  }

  #modify(msg: HMessage) {
    const d = msg.getDestination();
    const map = this.#listeners[d];
    const id = msg.getPacket().headerId();
    const out: Listener[] = [];
    const add = (k: Key) => { const l = map.get(k); if (l) for (let i = l.length - 1; i >= 0; i--) out.push(l[i]); };
    add(-1);
    add(id);
    for (const pim of [this.#names, this.#remote, this.#bridge?.packetInfo]) {
      if (!pim) continue;
      for (const p of pim.getAllPacketInfoFromHeaderId(d, id)) { if (p.name) add(p.name); if (p.hash) add(p.hash); }
    }
    for (const fn of out) { msg.getPacket().resetReadIndex(); fn(msg); }
  }

  #add(d: HDirection, k: Key, fn: Listener) {
    if (!(d === HDirection.TOCLIENT || d === HDirection.TOSERVER) || typeof fn !== 'function') throw new Error('Invalid arguments passed');
    const m = this.#listeners[d];
    (m.get(k) ?? m.set(k, []).get(k)!).push(fn);
  }
  interceptAll(d: HDirection, fn: Listener) { this.#add(d, -1, fn); }
  interceptByHeaderId(d: HDirection, headerId: number, fn: Listener) { this.#add(d, headerId, fn); }
  interceptByNameOrHash(d: HDirection, nameOrHash: string, fn: Listener) {
    if (this.#bridge && !this.#resolve(d, nameOrHash)) console.warn(`[habbui] "${nameOrHash}" no está en la tabla de nombres: el interceptor no saltará.`);
    this.#add(d, nameOrHash, fn);
  }
  intercept(d: HDirection, key: number | string, fn: Listener) {
    typeof key === 'number' ? this.interceptByHeaderId(d, key, fn) : this.interceptByNameOrHash(d, key, fn);
  }

  #resolve(d: HDirection, name: string) {
    return this.#names?.getPacketInfoFromName(d, name) ?? this.#names?.getPacketInfoFromHash(d, name)
      ?? this.#remote?.getPacketInfoFromName(d, name)
      ?? this.#bridge?.packetInfo.getPacketInfoFromHash(d, name) ?? null;
  }
  #complete(p: HPacket, d: HDirection): HPacket | null {
    if (p.isCorrupted()) return null;
    if (!p.isPacketComplete()) {
      const pi = this.#resolve(d, p.identifier);
      if (!pi) return null;
      p = new HPacket(p); p.completePacket(new PacketInfoManager([pi]));
    }
    return p;
  }

  sendToServer(packet: HPacket): boolean {
    if (!(packet instanceof HPacket)) throw new Error('Extension.sendToServer: packet must be an instance of HPacket');
    const p = this.#complete(packet, HDirection.TOSERVER);
    return !!p && !!this.#bridge?.sendRaw(p.toBytes());
  }
  sendToClient(packet: HPacket): boolean {
    if (!(packet instanceof HPacket)) throw new Error('Extension.sendToClient: packet must be an instance of HPacket');
    const p = this.#complete(packet, HDirection.TOCLIENT);
    return !!p && !!this.#bridge?.receiveRaw(p.toBytes());
  }

  writeToConsole(s: string, colorClass = 'inherit') {
    console.log(`%c[${this.extensionInfo.name}] ${s}`, `color:${colorClass}`);
  }
  requestFlags(cb: (flags: string[]) => void): boolean { cb([]); return true; }
  getPacketInfoManager(): PacketInfoManager | undefined { return this.#names ?? this.#bridge?.packetInfo; }
  getHostInfo() { return { packetlogger: 'habbui', version: '0.1.0', attributes: new Map<string, string>() }; }
  /** Registro de todos los paquetes descifrados en formato G-Earth (extra). Llamar tras run(). */
  onPacketLog(fn: import('./bridge').PacketLogListener): () => void {
    if (!this.#bridge) throw new Error('Extension.onPacketLog: llama a run() primero');
    const off = this.#bridge.onLog(fn);
    this.#offs.push(off);
    return off;
  }

  /** Se desengancha del cliente: deja de interceptar y de recibir el registro. No está en gnode. */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const off of this.#offs.splice(0)) off();
    this.#listeners = [new Map(), new Map()];
    this.emit('end');
    this.removeAllListeners();
  }
  /** Acceso al puente (extra). */
  get bridge(): HabboClientBridge | undefined { return this.#bridge; }
}
