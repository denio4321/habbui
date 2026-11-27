import { HDirection } from './hdirection';
import { HPacket } from './hpacket';

/** HMessage compatible con gnode-api: paquete + dirección + índice + bloqueado. */
export class HMessage {
  #packet: HPacket;
  #index: number;
  #direction: HDirection;
  #blocked = false;

  constructor(packet: HPacket, direction: HDirection, index: number);
  constructor(message: HMessage);
  constructor(a: HPacket | HMessage, direction?: HDirection, index?: number) {
    if (a instanceof HMessage) {
      this.#packet = new HPacket(a.getPacket()); this.#direction = a.getDestination(); this.#index = a.index; this.#blocked = a.blocked;
    } else if (a instanceof HPacket && (direction === 0 || direction === 1) && typeof index === 'number') {
      this.#packet = a; this.#direction = direction; this.#index = index;
    } else throw new Error('HMessage.constructor: Invalid constructor arguments');
  }

  get blocked(): boolean { return this.#blocked; }
  set blocked(v: boolean) { this.#blocked = !!v; }
  /** @deprecated como en gnode; usa `blocked`. */
  setBlocked(v: boolean) { this.#blocked = !!v; }
  /** @deprecated como en gnode; usa `blocked`. */
  isBlocked(): boolean { return this.#blocked; }
  get index(): number { return this.#index; }
  getIndex(): number { return this.#index; }
  getPacket(): HPacket { return this.#packet; }
  /** Sustituye el paquete entero (extra, no está en gnode). */
  setPacket(p: HPacket) { this.#packet = p; }
  getDestination(): HDirection { return this.#direction; }
  isCorrupted(): boolean { return this.#packet.isCorrupted(); }
  stringify(): string {
    return `${this.#blocked ? '1' : '0'}\t${this.#index}\t${this.#direction === HDirection.TOCLIENT ? 'TOCLIENT' : 'TOSERVER'}\t${this.#packet.stringify()}`;
  }
}
