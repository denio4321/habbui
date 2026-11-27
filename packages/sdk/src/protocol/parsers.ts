/**
 * Parsers de entidades portados de gnode-api (HPoint, HEntity, HEntityUpdate y enums).
 * Misma estructura de lectura; validar contra el cliente nuevo antes de fiarse.
 */
import { HPacket } from './hpacket';

const enumOf = <T extends Record<string, string | number>>(o: T) =>
  Object.freeze({ ...o, identify(v: unknown) { return (Object.keys(o) as (keyof T)[]).find((k) => o[k] === v); } });

export const HEntityType = enumOf({ HABBO: 1, PET: 2, OLD_BOT: 3, BOT: 4 });
export const HGender = enumOf({ Unisex: 'U', Male: 'M', Female: 'F' });
export const HFacing = enumOf({ North: 0, NorthEast: 1, East: 2, SouthEast: 3, South: 4, SouthWest: 5, West: 6, NorthWest: 7 });
export const HStance = enumOf({ Stand: 0, Sit: 1, Lay: 2 });
export const HAction = enumOf({ None: 0, Move: 1, Sit: 2, Lay: 3, Sign: 4 });
export const HSign = enumOf({
  Zero: 0, One: 1, Two: 2, Three: 3, Four: 4, Five: 5, Six: 6, Seven: 7, Eight: 8, Nine: 9, Ten: 10, Heart: 11,
  Skull: 12, Exclamation: 13, Soccerball: 14, Smiley: 15, Redcard: 16, Yellowcard: 17, Invisible: 18,
});

export class HPoint {
  constructor(public x: number, public y: number, public z = 0) {}
  equals(p: HPoint) { return p.x === this.x && p.y === this.y && p.z === this.z; }
  toString() { return `(${this.x}, ${this.y}, ${this.z})`; }
}

export class HEntityUpdate {
  index: number;
  tile: HPoint;
  headFacing: number;
  bodyFacing: number;
  /** Entero entre la orientación y el estado; gnode-api lo llama así. */
  jumpingPower: number;
  action = HAction.None as number;
  stance = HStance.Stand as number;
  sign: number | null = null;
  movingTo: HPoint | null = null;
  isController = false;
  rawAction: string;

  constructor(packet: HPacket) {
    this.index = packet.readInteger();
    this.tile = new HPoint(packet.readInteger(), packet.readInteger(), Number.parseFloat(packet.readString()));
    // Comprobado contra el cliente HTML5 (build 114): índice, x, y, z, cabeza, cuerpo, entero, estado.
    [this.headFacing, this.bodyFacing, this.jumpingPower] = packet.read('iii');
    this.rawAction = packet.readString();
    for (const info of this.rawAction.split('/')) {
      const [key, value] = info.split(' ');
      if (!key || value === undefined) continue;
      switch (key) {
        case 'flatctrl': this.isController = true; break;
        case 'mv': {
          const v = value.split(',');
          if (v.length >= 3) this.movingTo = new HPoint(parseInt(v[0]), parseInt(v[1]), parseFloat(v[2]));
          this.action = HAction.Move; break;
        }
        case 'sit': this.action = HAction.Sit; this.stance = HStance.Sit; break;
        case 'lay': this.action = HAction.Lay; this.stance = HStance.Lay; break;
        case 'sign': this.sign = parseInt(value); this.action = HAction.Sign; break;
      }
    }
  }

  static parse(packet: HPacket): HEntityUpdate[] {
    const n = packet.readInteger();
    return Array.from({ length: n }, () => new HEntityUpdate(packet));
  }
}

export class HEntity {
  id: number;
  name: string;
  motto: string;
  figureId: string;
  index: number;
  tile: HPoint;
  bodyFacing: number;
  headFacing: number;
  entityType: number;
  gender: string | null = null;
  favoriteGroup: string | null = null;
  lastUpdate: HEntityUpdate | null = null;
  stuff: unknown[] = [];

  constructor(packet: HPacket) {
    [this.id, this.name, this.motto, this.figureId, this.index] = packet.read('iSSSi');
    this.tile = new HPoint(packet.readInteger(), packet.readInteger(), Number.parseFloat(packet.readString()));
    [this.bodyFacing, this.entityType] = packet.read('ii');
    this.headFacing = this.bodyFacing;
    switch (this.entityType) {
      case HEntityType.HABBO:
        this.gender = packet.readString().toUpperCase();
        this.stuff.push(...packet.read('ii'));
        this.favoriteGroup = packet.readString();
        this.stuff.push(...packet.read('SiBi'));
        break;
      case HEntityType.PET:
        this.stuff.push(...packet.read('iiSiBBBBBBiS'));
        break;
      case HEntityType.BOT: {
        this.stuff.push(...packet.read('SiS'));
        const n = packet.readInteger();
        this.stuff.push(Array.from({ length: n }, () => packet.readShort()));
        break;
      }
    }
  }

  static parse(packet: HPacket): HEntity[] {
    const n = packet.readInteger();
    return Array.from({ length: n }, () => new HEntity(packet));
  }

  tryUpdate(u: HEntityUpdate): boolean {
    if (u.index !== this.index) return false;
    this.tile = u.tile; this.lastUpdate = u; return true;
  }

  appendToPacket(p: HPacket): void {
    p.append('iSSSiiiSii', this.id, this.name, this.motto, this.figureId, this.index, this.tile.x, this.tile.y, `${this.tile.z}`, this.bodyFacing, this.entityType);
    const s = this.stuff as any[];
    switch (this.entityType) {
      // Misma forma que la lectura: S ii S SiBi. (gnode-api escribe SiiSSiB y pierde el último entero.)
      case HEntityType.HABBO: p.append('SiiSSiBi', (this.gender ?? 'm').toLowerCase(), s[0], s[1], this.favoriteGroup ?? '', s[2], s[3], s[4], s[5] ?? 0); break;
      case HEntityType.PET: p.append('iiSiBBBBBBiS', ...s); break;
      case HEntityType.BOT: p.append('SiSi', s[0], s[1], s[2], s[3].length); for (const v of s[3]) p.appendShort(v); break;
    }
  }

  static constructPacket(entities: HEntity[], headerId: number): HPacket {
    const p = new HPacket(headerId).appendInt(entities.length);
    entities.forEach((e) => e.appendToPacket(p));
    return p;
  }
}
