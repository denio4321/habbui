// The demo's room, assembled from packets: no recording, so no other player, furni owner or name
// ever shows up. Each packet is written with the SDK's HPacket in the structure the AIR client reads
// (braindance/core/src/decode.ts and engine/src/communication) and handed to the engine as a
// G-Braindance line, by the name G-Earth gives it. The engine matches packets by name, so the
// header ids below only have to be unique; UserUpdate uses build 114's (packet-names.ts).
import { HPacket } from '../../../packages/sdk/src/protocol/hpacket';

export const HEADERS = {
  OpenConnection: 3001,
  RoomReady: 3002,
  RoomProperty: 3003,
  HeightMap: 3004,
  FloorHeightMap: 3005,
  RoomVisualizationSettings: 3006,
  Users: 3007,
  Objects: 3008,
  Items: 3009,
  UserUpdate: 515,
  UserChange: 3010,
  Expression: 3604,
} as const;
type Name = keyof typeof HEADERS;

const ROOM_ID = 4321;
export const ME = { index: 0, id: 1, name: '.Denio' };
// .Denio's look, as the hotel sent it in his own recording
export const DENIO_FIGURE = 'hr-828-61.hd-6045-10.ch-5596-1334.lg-3023-64.sh-3016-1334.ha-3690-110.ea-1402.fa-3296.ca-3175-1408.wa-3263-1334-1334.cc-3420-110';
export const WALLPAPER = '201';
export const FLOOR = '301';
export const START: [number, number, number] = [4, 4, 4];

// The floor: '0' a tile at height 0, 'x' none. Row 0 and column 0 are where the walls stand
export const PLAN = [
  'xxxxxxx',
  'x000000',
  'x000000',
  'x000000',
  'x000000',
  'x000000',
];

export interface Furni {
  id: number;
  type: number; // furnidata id (habbo.es)
  cls: string;
  x: number;
  y: number;
  dir: number;
  w: number; // tiles along x at this direction
  l: number; // tiles along y
  height: number;
  state: string;
  walk?: boolean; // rugs
  sit?: number; // seats: the sitting height
}

// Furnidata ids of habbo.es (frozen in demo/data); the class names are what demo/freeze.mjs keeps
export const FURNI: Furni[] = [
  { id: 701, type: 1628, cls: 'rare_dragonlamp*1', x: 1, y: 1, dir: 2, w: 1, l: 1, height: 1.6, state: '1' },
  { id: 702, type: 1876, cls: 'sofa_silo*6', x: 1, y: 3, dir: 2, w: 1, l: 2, height: 1.0, state: '0', sit: 1.0 },
  { id: 703, type: 1868, cls: 'table_silo_med*6', x: 2, y: 3, dir: 2, w: 2, l: 2, height: 0.7, state: '0' },
  { id: 704, type: 1836, cls: 'sofachair_silo*6', x: 4, y: 3, dir: 6, w: 1, l: 1, height: 1.0, state: '0', sit: 1.0 },
  { id: 705, type: 1796, cls: 'shelves_norja*6', x: 2, y: 1, dir: 4, w: 1, l: 1, height: 1.0, state: '0' },
  { id: 706, type: 1796, cls: 'shelves_norja*6', x: 3, y: 1, dir: 4, w: 1, l: 1, height: 1.0, state: '0' },
  { id: 707, type: 165, cls: 'plant_yukka', x: 6, y: 1, dir: 0, w: 1, l: 1, height: 1.0, state: '0' },
  { id: 708, type: 164, cls: 'plant_big_cactus', x: 1, y: 5, dir: 0, w: 1, l: 1, height: 1.0, state: '0' },
];

export interface WallFurni {
  id: number;
  type: number;
  cls: string;
  location: string; // ":w=x,y l=ox,oy r|l", as the hotel sends it
  state: string;
}

export const WALL: WallFurni[] = [
  { id: 801, type: 4033, cls: 'window_double_default', location: ':w=4,0 l=0,58 r', state: '0' },
  { id: 802, type: 4003, cls: 'hc_wall_lamp', location: ':w=0,2 l=14,46 l', state: '1' },
];

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

const z = (n: number) => (Number.isInteger(n) ? n.toFixed(1) : String(n));

/** One G-Braindance line for a packet the hotel sends at `t`. */
export const line = (t: number, p: HPacket) => JSON.stringify({ k: 'p', t, d: 'c', h: p.headerId(), b: b64(p.toBytes()) });

export const packet = (name: Name) => new HPacket(HEADERS[name]);

// Floor, rugs and seats can be walked on (in Habbo you walk over chairs and sofas)
export const walkable = (x: number, y: number): boolean => {
  if (y < 0 || y >= PLAN.length || x < 0 || x >= PLAN[y].length || PLAN[y][x] !== '0') return false;
  const f = furniAt(x, y);
  return !f || !!f.walk || f.sit !== undefined;
};

export const furniAt = (x: number, y: number) => FURNI.find((f) => x >= f.x && x < f.x + f.w && y >= f.y && y < f.y + f.l);

const userStatus = (p: HPacket, x: number, y: number, h: number, dir: number, status: string) =>
  p.appendInt(ME.index).appendInt(x).appendInt(y).appendString(z(h)).appendInt(dir).appendInt(dir).appendInt(0).appendString(status);

/** UserUpdate for .Denio: where he is, which way he looks and his statuses ("mv x,y,z", "sit h 1"). */
export const userUpdate = (x: number, y: number, h: number, dir: number, statuses: string[] = []) =>
  userStatus(packet('UserUpdate').appendInt(1), x, y, h, dir, `/${statuses.map((s) => s + '/').join('')}/`);

/** The packets the hotel sends when you enter the room, all at `t`. */
export function roomLines(t: number, figure: string, gender: string, look = { wallpaper: WALLPAPER, floor: FLOOR }): string[] {
  const out: HPacket[] = [];
  out.push(packet('OpenConnection').appendInt(ROOM_ID));
  out.push(packet('RoomReady').appendString('model_habbui').appendInt(ROOM_ID));
  out.push(packet('RoomProperty').appendString('wallpaper').appendString(look.wallpaper));
  out.push(packet('RoomProperty').appendString('floor').appendString(look.floor));
  out.push(packet('RoomProperty').appendString('landscape').appendString('0.0'));
  const width = PLAN[0].length;
  const heights = packet('HeightMap').appendInt(width).appendInt(width * PLAN.length);
  for (let y = 0; y < PLAN.length; y++)
    for (let x = 0; x < width; x++) {
      if (PLAN[y][x] !== '0') { heights.appendShort(-1); continue; }
      const f = furniAt(x, y);
      heights.appendShort(f ? Math.round(f.height * 256) | (f.walk ? 0 : 16384) : 0);
    }
  out.push(heights);
  out.push(packet('FloorHeightMap').appendBoolean(false).appendInt(-1).appendString(PLAN.join('\r') + '\r')
    .appendInt(0).appendInt(START[0]).appendInt(START[1]).appendFloat(0));
  out.push(packet('RoomVisualizationSettings').appendBoolean(false).appendInt(0).appendInt(0));
  out.push(usersPacket(figure, gender));
  const objects = packet('Objects').appendInt(1).appendInt(ME.id).appendString(ME.name).appendInt(FURNI.length);
  for (const f of FURNI) {
    objects.appendInt(f.id).appendInt(f.type).appendInt(f.x).appendInt(f.y).appendInt(f.dir)
      .appendString('0.0').appendString(z(f.height)).appendInt(0).appendInt(0).appendString(f.state)
      .appendInt(-1).appendInt(0).appendInt(ME.id);
  }
  out.push(objects);
  const items = packet('Items').appendInt(1).appendInt(ME.id).appendString(ME.name).appendInt(WALL.length);
  for (const w of WALL) items.appendString(String(w.id)).appendInt(w.type).appendString(w.location).appendString(w.state).appendInt(-1).appendInt(0).appendInt(ME.id);
  out.push(items);
  out.push(userUpdate(START[0], START[1], 0, START[2]));
  return out.map((p) => line(t, p));
}

export const usersPacket = (figure: string, gender: string) =>
  packet('Users').appendInt(1)
    .appendInt(ME.id).appendString(ME.name).appendString('').appendString(figure)
    .appendInt(ME.index).appendInt(START[0]).appendInt(START[1]).appendString('0.0').appendInt(START[2]).appendInt(1)
    .appendString(gender).appendInt(-1).appendInt(-1).appendString('').appendString('').appendInt(0).appendBoolean(false).appendInt(0);

/** A new look for .Denio (what the hotel sends when someone changes clothes). */
export const userChange = (figure: string, gender: string) =>
  packet('UserChange').appendInt(ME.index).appendString(figure).appendString(gender).appendString('').appendInt(0);

/** The header lines every G-Braindance recording starts with. */
export function headerLines(t: number): string[] {
  return [
    JSON.stringify({ k: 'meta', format: 'fam-braindance', v: 1, id: 'habbui-demo', event: '', startedAt: t, recorder: 'Habbui demo' }),
    JSON.stringify({ k: 'conn', t, host: 'game-es.habbo.com', hotel: 'habbo.es', hotelVersion: 'demo', client: 'FLASH31', clientType: '1' }),
    JSON.stringify({ k: 'info', t, packets: Object.entries(HEADERS).map(([name, id]) => ['c', id, name, 'NULL', 'NULL']) }),
  ];
}

// Habbo's directions: 0 is up the screen's right (−y), clockwise in steps of 45°
export const dirTo = (dx: number, dy: number) => {
  const sx = Math.sign(dx), sy = Math.sign(dy);
  return ({ '0,-1': 0, '1,-1': 1, '1,0': 2, '1,1': 3, '0,1': 4, '-1,1': 5, '-1,0': 6, '-1,-1': 7 } as Record<string, number>)[`${sx},${sy}`] ?? 4;
};

/**
 * The shortest walk from (x0, y0) to (x1, y1) over free tiles, diagonals included (not through a
 * corner), as the server's pathfinder would give it. Without the start.
 */
export function findPath(x0: number, y0: number, x1: number, y1: number): [number, number][] | null {
  if (x0 === x1 && y0 === y1) return [];
  if (!walkable(x1, y1)) return null;
  const key = (x: number, y: number) => y * 64 + x;
  const prev = new Map<number, number>([[key(x0, y0), -1]]);
  let frontier: [number, number][] = [[x0, y0]];
  // Straight steps first, so paths look like the hotel's (no zigzag when a straight line exists)
  const moves = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  while (frontier.length) {
    const next: [number, number][] = [];
    for (const [x, y] of frontier) {
      for (const [dx, dy] of moves) {
        const nx = x + dx, ny = y + dy;
        if (prev.has(key(nx, ny)) || !walkable(nx, ny)) continue;
        if (dx && dy && (!walkable(x + dx, y) || !walkable(x, y + dy))) continue;
        prev.set(key(nx, ny), key(x, y));
        if (nx === x1 && ny === y1) {
          const path: [number, number][] = [];
          for (let k = key(nx, ny); k !== key(x0, y0); k = prev.get(k)!) path.unshift([k % 64, Math.floor(k / 64)]);
          return path;
        }
        next.push([nx, ny]);
      }
    }
    frontier = next;
  }
  return null;
}
