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
import { PacketInfo, PacketInfoManager, type PacketInfoJSON, type PacketStructureJSON } from '../protocol/packetinfo';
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
   * tú el JSON (Sulek no tiene CORS; Habbui Studio lo hace desde su service worker). Una vez cargados mandan sobre
   * `packetNames`: una entrada de esa tabla cuyo nombre Sulek conoce con otro id es de otra build y se ignora. Las de
   * nombre que Sulek no conoce (alias tuyos) y las que coinciden se mantienen. Antes de cargar, o si falla, manda `packetNames`.
   */
  remotePacketInfo?: boolean | TextFetch;
  /** Estructuras ('iSi'…) por dirección y nombre, sin ids: valen para la tabla que resuelva ese nombre. */
  packetStructures?: PacketStructureJSON[];
}

type Listener = (msg: HMessage) => void;
type Key = number | string;

export class Extension extends Emitter {
  readonly extensionInfo: ExtensionInfo;
  #opts: ExtensionOptions;
  #bridge?: HabboClientBridge;
  #names?: PacketInfoManager;
  #remote?: PacketInfoManager;
  #static: PacketInfo[] = [];
  #remoteList?: PacketInfo[];
  #settled = false;
  #unknown: Array<[HDirection, string]> = [];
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
    if (n) {
      this.#names = n instanceof PacketInfoManager ? n : PacketInfoManager.fromJSON(n);
      this.#static = [...this.#names.getPacketInfoList()];
    }
    if (this.#opts.packetStructures?.length) this.#rebuild();
  }

  /** Recompone las tablas: quita lo obsoleto de `packetNames` y reparte las estructuras (de la tabla estática y de `packetStructures`). */
  #rebuild() {
    const key = (d: HDirection, name: string) => d + ':' + name;
    const hints = new Map<string, string>();
    for (const h of this.#opts.packetStructures ?? []) {
      if (h && h.name && h.structure != null) hints.set(key(h.direction === 'in' ? 0 : 1, h.name), h.structure);
    }
    const remote = this.#remoteList;
    const ids = new Map<string, Set<number>>();
    for (const p of remote ?? []) {
      if (!p.name) continue;
      const k = key(p.destination, p.name);
      if (!ids.has(k)) ids.set(k, new Set());
      ids.get(k)!.add(p.headerId);
    }
    const stale = (p: PacketInfo) => { const s = p.name != null ? ids.get(key(p.destination, p.name)) : undefined; return !!s && !s.has(p.headerId); };
    const carried = new Map<string, string>();
    for (const p of this.#static) if (p.name && p.structure != null && !carried.has(key(p.destination, p.name))) carried.set(key(p.destination, p.name), p.structure);
    const withStructure = (p: PacketInfo) => {
      if (p.structure != null || !p.name) return p;
      const st = carried.get(key(p.destination, p.name)) ?? hints.get(key(p.destination, p.name));
      return st == null ? p : new PacketInfo(p.destination, p.headerId, p.hash, p.name, st, p.source);
    };
    if (this.#static.length) {
      const keep = this.#static.filter((p) => !stale(p)).map(withStructure);
      if (keep.length !== this.#static.length || keep.some((p, i) => p !== this.#static[i])) this.#names = keep.length ? new PacketInfoManager(keep) : undefined;
    }
    if (remote) this.#remote = new PacketInfoManager(remote.map(withStructure));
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
    try {
      if (!r || !version) return;
      const entries = await loadSulekPacketInfo(version, typeof r === 'function' ? { fetch: r } : {});
      if (this.#disposed || !entries.length) return;
      this.#remoteList = [...PacketInfoManager.fromJSON(entries, 'Sulek').getPacketInfoList()];
      this.#rebuild();
      this.emit('packetinfo', entries.length);
    } finally {
      this.#settled = true;
      // los interceptores por nombre registrados mientras llegaban los nombres se avisan ahora, si siguen sin tabla
      const pending = this.#unknown.splice(0);
      if (!this.#disposed) for (const [d, n] of pending) this.#warnUnknown(d, n);
    }
  }
  #warnUnknown(d: HDirection, name: string) {
    if (!this.#resolve(d, name)) console.warn(`[habbui] "${name}" no está en la tabla de nombres: el interceptor no saltará.`);
  }

  /** Nombre del paquete (de `packetNames` o de Sulek), o null si no se conoce. */
  packetName(d: HDirection, headerId: number): string | null {
    for (const pim of [this.#names, this.#remote]) {
      const n = pim?.getPacketInfoFromHeaderId(d, headerId)?.name;
      if (n) return n;
    }
    return null;
  }

  /** Estructura ('iSi'…) conocida para un header, de la misma tabla que da su nombre, o null. */
  packetStructure(d: HDirection, headerId: number): string | null {
    for (const pim of [this.#names, this.#remote]) {
      const p = pim?.getPacketInfoFromHeaderId(d, headerId);
      if (p?.name) return p.structure;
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
    if (this.#bridge) { if (this.#settled) this.#warnUnknown(d, nameOrHash); else this.#unknown.push([d, nameOrHash]); }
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
