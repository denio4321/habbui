/**
 * PacketInfo / PacketInfoManager con la misma API que gnode-api.
 * Fuentes: la tabla del propio cliente (headers reales; sus nombres de clase están ofuscados)
 * y, encima, una tabla de nombres que cargues tú (fromJSON / merge) para usar 'Users', 'Chat'…
 */
import { HDirection } from './hdirection';

export class PacketInfo {
  constructor(
    readonly destination: HDirection,
    readonly headerId: number,
    readonly hash: string | null,
    readonly name: string | null,
    readonly structure: string | null,
    readonly source: string,
  ) {}
}

export interface PacketInfoJSON {
  direction: 'in' | 'out' | 'TOCLIENT' | 'TOSERVER' | HDirection;
  id: number;
  name?: string | null;
  hash?: string | null;
  structure?: string | null;
}

/** Estructura de un paquete por dirección y nombre, sin id (vale para cualquier build). */
export interface PacketStructureJSON {
  direction: 'in' | 'out';
  name: string;
  structure: string;
}

export class PacketInfoManager {
  #byId = [new Map<number, PacketInfo[]>(), new Map<number, PacketInfo[]>()];
  #byName = [new Map<string, PacketInfo[]>(), new Map<string, PacketInfo[]>()];
  #byHash = [new Map<string, PacketInfo[]>(), new Map<string, PacketInfo[]>()];
  #list: PacketInfo[] = [];

  constructor(list: PacketInfo[] = []) { list.forEach((p) => this.add(p)); }

  add(p: PacketInfo): void {
    this.#list.push(p);
    const push = <K>(m: Map<K, PacketInfo[]>, k: K) => { if (!m.has(k)) m.set(k, []); m.get(k)!.push(p); };
    push(this.#byId[p.destination], p.headerId);
    if (p.name != null) push(this.#byName[p.destination], p.name);
    if (p.hash != null) push(this.#byHash[p.destination], p.hash);
  }

  /** Añade una tabla de nombres. Acepta direction 'in'/'out', 'TOCLIENT'/'TOSERVER' o 0/1. */
  merge(entries: PacketInfoJSON[], source = 'json'): this {
    for (const e of entries) {
      const d = e.direction === 'in' || e.direction === 'TOCLIENT' || e.direction === 0 ? HDirection.TOCLIENT : HDirection.TOSERVER;
      this.add(new PacketInfo(d, e.id, e.hash ?? null, e.name ?? null, e.structure ?? null, source));
    }
    return this;
  }

  static fromJSON(entries: PacketInfoJSON[], source = 'json'): PacketInfoManager {
    return new PacketInfoManager().merge(entries, source);
  }

  get packetInfoList(): PacketInfo[] { return this.#list; }
  getPacketInfoList(): PacketInfo[] { return this.#list; }

  getAllPacketInfoFromHeaderId(d: HDirection, id: number): PacketInfo[] { return this.#byId[d].get(id) ?? []; }
  getAllPacketInfoFromName(d: HDirection, name: string): PacketInfo[] { return this.#byName[d].get(name) ?? []; }
  getAllPacketInfoFromHash(d: HDirection, hash: string): PacketInfo[] { return this.#byHash[d].get(hash) ?? []; }
  getPacketInfoFromHeaderId(d: HDirection, id: number): PacketInfo | null { return this.getAllPacketInfoFromHeaderId(d, id)[0] ?? null; }
  getPacketInfoFromName(d: HDirection, name: string): PacketInfo | null { return this.getAllPacketInfoFromName(d, name)[0] ?? null; }
  getPacketInfoFromHash(d: HDirection, hash: string): PacketInfo | null { return this.getAllPacketInfoFromHash(d, hash)[0] ?? null; }
}
