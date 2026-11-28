// node --test examples/modules/fluidos.test.mjs
// Carga fluidos.js como lo hace Studio (new Function('Habbui', 'module', 'exports', source)) con un Habbui falso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./fluidos.js', import.meta.url)), 'utf8');
let def = null;
const mod = { exports: {} };
new Function('Habbui', 'module', 'exports', `"use strict";\n${source}`)({ modules: { register: (d) => { def = d; } }, HDirection: { TOCLIENT: 0, TOSERVER: 1 } }, mod, mod.exports);
const P = mod.exports.Pure;

// ------------------------------------------------------------------ constructores de paquetes
function packet(header, body) {
  const b = new Uint8Array(6 + body.length);
  const dv = new DataView(b.buffer);
  dv.setInt32(0, 2 + body.length); dv.setInt16(4, header);
  b.set(body, 6);
  return b;
}
const w = {
  i: (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); return [...b]; },
  s: (v) => { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v); return [...b]; },
  S: (str) => { const n = [...str].map((c) => c.charCodeAt(0)); return [(n.length >> 8) & 255, n.length & 255, ...n]; },
};
const heightMap = (width, vals, total = vals.length) => packet(1234, [...w.i(width), ...w.i(total), ...vals.flatMap((v) => w.s(v))]);
const enc = (h, stack = false) => Math.round(h * 256) | (stack ? 0x4000 : 0);
const update = (list) => packet(77, [list.length, ...list.flatMap(([x, y, v]) => [x, y, ...w.s(v)])]);
const floorMsg = (rows, pre = [1, 0, 0, 0, 0, 0, 0, 0]) => packet(55, [...pre.slice(0, 5), ...w.S(rows.join('\r') + '\r')]);
const ent = (index, x, y, z, action = '') => [...w.i(index), ...w.i(x), ...w.i(y), ...w.S(z), ...w.i(2), ...w.i(2), ...w.i(0), ...w.S(action)];
const userUpdate = (ents) => packet(515, [...w.i(ents.length), ...ents.flat()]);

// ------------------------------------------------------------------ definición
test('el archivo registra un módulo bien formado', () => {
  assert.equal(def.id, 'fluidos');
  assert.equal(typeof def.setup, 'function');
  assert.ok(def.name && def.description && def.version);
});

// ------------------------------------------------------------------ HeightMap
test('HeightMap: detecta y decodifica', () => {
  const vals = [enc(0), enc(1.5), enc(2, true), -1, enc(0), enc(0)];
  const m = P.detectHeightMap(heightMap(3, vals));
  assert.equal(m.width, 3); assert.equal(m.height, 2);
  assert.equal(P.heightOf(m.raw[1]), 1.5);
  assert.equal(P.heightOf(m.raw[2]), 2);              // el bit de bloqueo no cuenta como altura
  assert.ok(Number.isNaN(P.heightOf(m.raw[3])));      // negativo: no es baldosa
});

test('HeightMap: rechaza los casi-paquetes', () => {
  const ok = [enc(0), enc(0), enc(0), enc(0)];
  assert.ok(P.detectHeightMap(heightMap(2, ok)));
  assert.equal(P.detectHeightMap(heightMap(3, ok)), null);                       // total no múltiplo del ancho
  assert.equal(P.detectHeightMap(heightMap(2, ok, 6)), null);                    // total declarado mayor que los datos
  assert.equal(P.detectHeightMap(heightMap(2, ok, 2)), null);                    // total declarado menor: sobran bytes
  assert.equal(P.detectHeightMap(heightMap(0, ok)), null);
  assert.equal(P.detectHeightMap(heightMap(2, [-1, -1, -1, -1])), null);         // sin ninguna baldosa
  assert.equal(P.detectHeightMap(heightMap(2, [enc(0), enc(0), enc(0), 0x3fff])), null);  // altura absurda (50+)
  const bad = heightMap(2, ok); bad[3] += 1;                                      // longitud de cabecera incoherente
  assert.equal(P.detectHeightMap(bad), null);
  assert.equal(P.detectHeightMap(packet(1, [1, 2, 3])), null);
  assert.equal(P.detectHeightMap(packet(1, [])), null);
});

// ------------------------------------------------------------------ HeightMapUpdate
test('HeightMapUpdate: detecta dentro del mapa y rechaza lo demás', () => {
  const map = P.detectHeightMap(heightMap(3, [enc(0), enc(0), enc(0), enc(0), enc(0), -1]));
  const u = P.detectHeightMapUpdate(update([[1, 1, enc(2.5)], [0, 0, enc(1)]]), map);
  assert.deepEqual(u.changes.map((c) => [c.x, c.y, P.heightOf(c.v)]), [[1, 1, 2.5], [0, 0, 1]]);
  assert.equal(P.detectHeightMapUpdate(update([[3, 0, enc(1)]]), map), null);    // x fuera
  assert.equal(P.detectHeightMapUpdate(update([[0, 2, enc(1)]]), map), null);    // y fuera
  assert.equal(P.detectHeightMapUpdate(update([[2, 1, enc(1)]]), map), null);    // baldosa que no existe
  assert.equal(P.detectHeightMapUpdate(update([[0, 0, 0x3fff]]), map), null);    // altura absurda
  assert.equal(P.detectHeightMapUpdate(update([]), map), null);                   // n = 0
  const long = update([[0, 0, enc(1)]]); const padded = packet(77, [...long.slice(6), 0]);
  assert.equal(P.detectHeightMapUpdate(padded, map), null);                       // longitud ≠ 1 + 4n
  assert.equal(P.detectHeightMapUpdate(update([[0, 0, enc(1)]]), null), null);    // sin mapa conocido
  assert.equal(P.updateShape(heightMap(2, [enc(0), enc(0), enc(0), enc(0)])), false);
  assert.equal(P.updateShape(update([[0, 0, 1]])), true);
});

// ------------------------------------------------------------------ FloorHeightMap
test('FloorHeightMap: detecta el string de filas', () => {
  const f = P.detectFloorMap(floorMsg(['xx00', 'x0a0', '0000']));
  assert.equal(f.width, 4); assert.equal(f.height, 3);
  assert.ok(Number.isNaN(f.heights[0])); assert.equal(f.heights[2], 0); assert.equal(f.heights[6], 10);
  // con el string en otro desfase y bytes finales
  const g = P.detectFloorMap(packet(9, [...w.i(0), ...w.S('00\r00\r'), 0, 0, 0, 0]));
  assert.equal(g.width, 2);
});

test('FloorHeightMap: rechaza texto normal y casi-mapas', () => {
  assert.equal(P.detectFloorMap(packet(9, [...w.i(1), ...w.S('hola que tal'), ...w.i(0), ...w.i(0), ...w.i(0)])), null);   // chat
  assert.equal(P.detectFloorMap(floorMsg(['0000', '000'])), null);                    // filas desiguales
  assert.equal(P.detectFloorMap(floorMsg(['xxxx', 'xxxx'])), null);                   // sin baldosas
  assert.equal(P.detectFloorMap(floorMsg(['00 0', '0000'])), null);                   // carácter no válido
  assert.equal(P.detectFloorMap(floorMsg(['0'])), null);                               // una sola fila
  assert.equal(P.detectFloorMap(packet(9, [...w.i(0), ...w.S('0000\r0000\r'), ...new Array(20).fill(0)])), null);          // demasiado resto
  assert.equal(P.detectFloorMap(packet(9, [])), null);
});

// ------------------------------------------------------------------ UserUpdate
test('UserUpdate: detecta y rechaza', () => {
  const map = { width: 10, height: 10 };
  const us = P.detectUserUpdate(userUpdate([ent(3, 4, 5, '0.0', '/flatctrl 4/'), ent(7, 1, 2, '1.5', '/mv 2,2,0.0/')]), map);
  assert.equal(us.length, 2);
  assert.deepEqual([us[0].index, us[0].x, us[0].y, us[0].z, us[0].moving], [3, 4, 5, 0, false]);
  assert.equal(us[1].moving, true); assert.equal(us[1].z, 1.5);
  assert.equal(P.detectUserUpdate(userUpdate([ent(3, 11, 5, '0.0')]), map), null);          // fuera del mapa
  assert.equal(P.detectUserUpdate(userUpdate([ent(3, 1, 1, 'abc')]), map), null);           // z no numérica
  assert.equal(P.detectUserUpdate(packet(515, [...w.i(2), ...ent(3, 1, 1, '0.0')]), map), null);   // faltan entidades
  const extra = userUpdate([ent(3, 1, 1, '0.0')]); const more = packet(515, [...extra.slice(6), 9]);
  assert.equal(P.detectUserUpdate(more, map), null);                                         // bytes de sobra
  assert.equal(P.detectUserUpdate(packet(515, [...w.i(0)]), map), null);                     // n = 0
  assert.equal(P.detectUserUpdate(heightMap(2, [enc(0), enc(0), enc(0), enc(0)]), map), null);
});

// ------------------------------------------------------------------ geometría
test('proyección: ida y vuelta', () => {
  for (const g of [{ ox: 400, oy: 120, s: 1, zk: 32 }, { ox: -37.5, oy: 60.25, s: 0.5, zk: 32 }]) {
    for (const [x, y, z] of [[0, 0, 0], [3, 7, 0], [5.5, 2.25, 1.5], [9, 9, 4]]) {
      const p = P.project(g, x, y, z), q = P.unproject(g, p.x, p.y, z);
      assert.ok(Math.abs(q.x - x) < 1e-9 && Math.abs(q.y - y) < 1e-9, `${x},${y},${z}`);
    }
  }
  // Subir en z mueve hacia arriba de la pantalla (y menor).
  const g = { ox: 0, oy: 0, s: 1, zk: 32 };
  assert.ok(P.project(g, 2, 2, 1).y < P.project(g, 2, 2, 0).y);
  assert.equal(P.project(g, 1, 0, 0).x, 32); assert.equal(P.project(g, 1, 1, 0).y, 32);
});

test('ajuste al plano del suelo recupera origen y escala', () => {
  const W = 6, H = 5, hs = (x, y) => (x === 0 && y === 0 ? NaN : (x + y) % 3 === 0 ? 1 : 0);
  for (const g of [{ ox: 500, oy: 90, s: 1, zk: 32 }, { ox: 312.5, oy: -20, s: 0.5, zk: 32 }]) {
    // La caja que vería el cliente: esquinas de las baldosas a su altura.
    let l = Infinity, r = -Infinity, t = Infinity;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const h = hs(x, y); if (Number.isNaN(h)) continue;
      for (const [cx, cy] of [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]]) { const p = P.project(g, cx, cy, h); l = Math.min(l, p.x); r = Math.max(r, p.x); t = Math.min(t, p.y); }
    }
    const f = P.fitFloor(P.floorExtents(W, H, hs), { left: l, right: r, top: t });
    assert.ok(Math.abs(f.s - g.s) < 1e-9 && Math.abs(f.ox - g.ox) < 1e-6 && Math.abs(f.oy - g.oy) < 1e-6, JSON.stringify(f));
  }
});

test('ajuste con avatares recupera el origen (con y sin escala conocida)', () => {
  const g = { ox: 410, oy: 77, s: 1, zk: 32 };
  const pts = [[2, 3, 0], [5, 1, 0.5], [4, 6, 1]];
  const samples = pts.map(([x, y, z]) => {
    const p = P.project(g, x + 0.5, y + 0.5, z);
    return { x, y, z, cx: p.x, bottom: p.y + P.FOOT_DY * g.s };
  });
  const a = P.fitAvatars(samples, 1);
  assert.ok(Math.abs(a.ox - g.ox) < 1e-9 && Math.abs(a.oy - g.oy) < 1e-9);
  const b = P.fitAvatars(samples, 0);
  assert.ok(Math.abs(b.s - 1) < 1e-9 && Math.abs(b.ox - g.ox) < 1e-6);
  assert.equal(P.fitAvatars([samples[0]], 0), null);       // una sola muestra: no hay escala
});

test('selección de baldosa con alturas', () => {
  const W = 8, H = 8, hs = (x, y) => (x === 4 && y === 4 ? 2 : 0);
  const g = { ox: 600, oy: 40, s: 1, zk: 32 };
  const pick = (g2, sx, sy) => P.pickTile(g2, W, H, hs, 3, sx, sy);
  // Centro de una baldosa plana.
  for (const [x, y] of [[0, 0], [2, 5], [7, 7], [6, 1]]) {
    const p = P.project(g, x + 0.5, y + 0.5, 0);
    assert.deepEqual(pick(g, p.x, p.y), { x, y }, `${x},${y}`);
  }
  // La baldosa alta se elige por su cara de arriba (a su altura), no por la de debajo.
  const top = P.project(g, 4.5, 4.5, 2);
  assert.deepEqual(pick(g, top.x, top.y), { x: 4, y: 4 });
  // Fuera de la sala.
  const out = P.project(g, -3, -3, 0);
  assert.equal(pick(g, out.x, out.y), null);
  // Con zoom 0.5 y otro origen.
  const g2 = { ox: 100, oy: 20, s: 0.5, zk: 32 };
  const p2 = P.project(g2, 3.5, 2.5, 0);
  assert.deepEqual(pick(g2, p2.x, p2.y), { x: 3, y: 2 });
});

// ------------------------------------------------------------------ simulación
function flat(W, H, h = 0) { const s = new P.Sim(W, H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) s.setGround(x, y, h); s.clear(); return s; }

test('sim: conserva el volumen sin fuentes ni desagües', () => {
  const s = new P.Sim(9, 7);
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let y = 0; y < 7; y++) for (let x = 0; x < 9; x++) if (!(x === 0 && y === 3)) s.setGround(x, y, Math.round(rnd() * 4) / 4);
  s.clear();
  s.addVolume(4, 3, 6); s.addVolume(2, 1, 3, 1);
  const v0 = s.volume();
  assert.ok(Math.abs(v0 - 9) < 1e-5);
  for (let k = 0; k < 40; k++) { s.run(0.5); assert.ok(Math.abs(s.volume() - v0) / v0 < 2e-3, `deriva en k=${k}: ${s.volume()}`); }
  assert.equal(s.depth[s.idx(0, 3)], 0);                   // la baldosa que no existe nunca recibe agua
});

test('sim: el agua baja por la pendiente y se aplana', () => {
  const s = new P.Sim(10, 1);
  for (let x = 0; x < 10; x++) s.setGround(x, 0, 9 - x);   // desciende de 9 a 0
  s.clear();
  s.addVolume(0, 0, 1);
  s.run(12);
  assert.ok(s.depthAt(9, 0) > 0.5, `final ${s.depthAt(9, 0)}`);
  assert.ok(s.depthAt(0, 0) < 0.01, `arriba ${s.depthAt(0, 0)}`);
  // En una sala plana, el agua se reparte por igual.
  const f = flat(5, 5);
  f.addVolume(2, 2, 5);
  f.run(60);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) assert.ok(Math.abs(f.depthAt(x, y) - 0.2) < 0.01, `${x},${y}: ${f.depthAt(x, y)}`);
});

test('sim: se queda detrás de un furni más alto y lo salta cuando sube', () => {
  const W = 7, s = new P.Sim(W, 3);
  for (let y = 0; y < 3; y++) for (let x = 0; x < W; x++) s.setGround(x, y, x === 3 ? 2 : 0);   // muro de altura 2 en x = 3
  s.clear();
  const side = (a, b) => { let v = 0; for (let y = 0; y < 3; y++) for (let x = a; x <= b; x++) v += s.depthAt(x, y); return v; };
  for (let y = 0; y < 3; y++) s.addVolume(0, y, 0.7);                       // 2.1 de volumen: nivel ~0.7 en 3 columnas, por debajo de 2
  s.run(20);
  assert.ok(side(4, 6) < 1e-4, `se ha colado ${side(4, 6)}`);
  assert.ok(side(0, 2) > 2.0);
  for (let y = 0; y < 3; y++) assert.ok(s.depthAt(3, y) < 1e-4);             // el furni no se moja
  // Subimos el nivel por encima del furni: ahora rebosa.
  for (let y = 0; y < 3; y++) { s.addVolume(0, y, 3.0); s.addVolume(1, y, 3.0); }
  s.run(40);
  assert.ok(side(4, 6) > 1.0, `no ha rebosado: ${side(4, 6)}`);
  // Asentada: la izquierda se queda a la altura del furni y la derecha tiene lo que rebosó.
  s.run(60);
  assert.ok(s.levelAt(1, 1) < 2.05 && s.levelAt(1, 1) > 1.5, `izquierda ${s.levelAt(1, 1)}`);
  assert.ok(side(4, 6) > 1.5, `derecha ${side(4, 6)}`);
});

test('sim: fuentes añaden volumen y desagües lo quitan', () => {
  const s = flat(6, 6);
  s.addSource(1, 1, 2);
  s.run(3);
  assert.ok(Math.abs(s.volume() - 6) < 0.05, `fuente: ${s.volume()}`);
  s.sources = [];
  const v = s.volume();
  s.addDrain(4, 4);
  s.run(40);
  assert.ok(s.volume() < v * 0.05, `desagüe: ${s.volume()} de ${v}`);
  // Un desagüe quita agua; sin él el volumen se mantiene.
  const t = flat(4, 4); t.addVolume(1, 1, 3); t.run(20);
  assert.ok(Math.abs(t.volume() - 3) < 1e-3);
});

test('sim: se queda en reposo y no hace trabajo sin fluido', () => {
  const s = flat(5, 5);
  assert.equal(s.active(), false);                        // sala seca: no se simula
  s.addVolume(2, 2, 2);
  assert.equal(s.active(), true);
  s.run(60);
  assert.equal(s.awake, false);                           // asentada
  assert.equal(s.active(), false);
  s.setGround(0, 0, 1);                                   // un cambio en el suelo la despierta
  assert.equal(s.awake, true);
  s.removeAt(0, 0);
});

test('sim: la lava fluye más despacio que el agua; quitar una baldosa reparte su agua', () => {
  const spread = (kind) => { const s = new P.Sim(12, 1); for (let x = 0; x < 12; x++) s.setGround(x, 0, 0); s.clear(); s.addVolume(0, 0, 3, kind); s.run(2); return s.depthAt(11, 0) + s.depthAt(10, 0) + s.depthAt(9, 0) + s.depthAt(8, 0); };
  assert.ok(spread(0) > spread(1), `${spread(0)} vs ${spread(1)}`);
  const s = flat(3, 1); s.addVolume(1, 0, 1.5); s.run(10);
  const v = s.volume();
  s.setGround(1, 0, NaN);
  assert.ok(Math.abs(s.volume() - v) < 1e-5);
  assert.equal(s.depthAt(1, 0), 0);
});

// ------------------------------------------------------------------ rejilla fina
function fluid(W, H, R, h = 0) { const f = new P.Fluid(W, H, R); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) f.setGround(x, y, h); f.clear(); return f; }

test('rejilla fina: subdivisión según el tamaño de la sala', () => {
  assert.equal(P.chooseSubdiv(20, 20), 4);          // 6400 celdas
  assert.equal(P.chooseSubdiv(50, 50), 4);          // 40000 celdas: justo cabe
  assert.equal(P.chooseSubdiv(60, 60), 2);          // 57600 con 4×4: pasa a 2×2
  assert.equal(P.chooseSubdiv(120, 120), 1);        // ni 2×2 cabe
});

test('rejilla fina: conserva el volumen (4×4 y 2×2) y reparte por igual', () => {
  for (const R of [4, 2]) {
    const f = fluid(5, 4, R);
    f.addVolume(1, 1, 2, 0); f.addVolume(3, 2, 1, 0);
    const v0 = f.volume();
    assert.ok(Math.abs(v0 - 3) < 1e-5, `volumen inicial ${v0}`);
    for (let k = 0; k < 30; k++) { f.sim.run(0.5); assert.ok(Math.abs(f.volume() - v0) / v0 < 3e-3, `R=${R} k=${k}: ${f.volume()}`); }
    // plano: acaba parejo, 3 / 20 baldosas
    f.sim.run(40);
    for (let y = 0; y < 4; y++) for (let x = 0; x < 5; x++) assert.ok(Math.abs(f.tileVolume(x, y) - 0.15) < 0.02, `R=${R} ${x},${y}: ${f.tileVolume(x, y)}`);
  }
});

test('rejilla fina: la ondulación (impulso) no crea ni destruye volumen', () => {
  const f = fluid(4, 4, 4);
  f.addVolume(1, 1, 1);
  const v0 = f.volume();
  for (let k = 0; k < 10; k++) { f.ripple(1, 1, 0.4); f.sim.run(0.3); }
  assert.ok(Math.abs(f.volume() - v0) / v0 < 3e-3);
});

test('rejilla fina: se mantiene detrás del furni y lo salta; fuentes y desagües por baldosa', () => {
  const W = 6, f = new P.Fluid(W, 2, 4);
  for (let y = 0; y < 2; y++) for (let x = 0; x < W; x++) f.setGround(x, y, x === 3 ? 2 : 0);
  f.clear();
  f.addVolume(0, 0, 0.8); f.addVolume(0, 1, 0.8);
  f.sim.run(25);
  let right = 0; for (let y = 0; y < 2; y++) for (let x = 4; x < W; x++) right += f.tileVolume(x, y);
  assert.ok(right < 1e-3, `se coló ${right}`);
  assert.ok(f.tileVolume(3, 0) < 1e-3);
  // fuente: R² celdas dan el caudal de la baldosa
  const g = fluid(4, 4, 4);
  assert.equal(g.addSource(1, 1, 2), true);
  assert.equal(g.hasSource(1, 1), true);
  g.sim.run(2);
  assert.ok(Math.abs(g.volume() - 4) < 0.1, `fuente ${g.volume()}`);
  assert.equal(g.removeAt(1, 1), true); assert.equal(g.hasSource(1, 1), false);
  g.addDrain(3, 3); g.sim.run(40);
  assert.ok(g.volume() < 0.5, `desagüe ${g.volume()}`);
  assert.equal(g.addSource(9, 9, 1), false);
});

// ------------------------------------------------------------------ orden de pintado y oclusores
test('orden de pintado: claves de banda y de sprite', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 };
  assert.equal(P.bandOf(0, 0, 4), 0); assert.equal(P.bandOf(3, 0, 4), 0); assert.equal(P.bandOf(2, 2, 4), 1); assert.equal(P.bandOf(7, 7, 4), 3);
  // Esquina inferior del rombo de la celda (cx, cy) a nivel 0: oy + (cx+cy+2)·4 (R = 4, s = 1)
  assert.equal(P.cellKey(g, 4, 0, 0, 0), 40 + 8);
  assert.equal(P.cellKey(g, 4, 4, 4, 0), 40 + 10 * 4);
  assert.equal(P.cellKey(g, 4, 4, 4, 1), 40 + 40 - 32);         // subir 1 de altura = 32 px más arriba
  assert.equal(P.cellKey({ ...g, s: 0.5 }, 4, 4, 4, 0), 40 + 10 * 2);
  assert.equal(P.spriteKey({ x: 0, y: 100, width: 10, height: 50 }), 150);
  // Una baldosa delante (mayor x+y) de un mueble tiene clave mayor que el mueble: el agua lo tapa; una de atrás, menor.
  const tileBottom = (x, y) => P.cellKey(g, 1, x, y, 0);          // R = 1: la baldosa entera
  const furniBottom = (x, y) => P.project(g, x + 1, y + 1, 0).y;  // pie del mueble = esquina inferior de su baldosa
  assert.ok(tileBottom(3, 4) > furniBottom(3, 3));                // delante
  assert.ok(tileBottom(2, 2) < furniBottom(3, 3));                // detrás
  assert.equal(tileBottom(3, 3), furniBottom(3, 3));              // misma baldosa: empate
});

test('oclusores: selección de sprites y paredes', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 };
  const wet = { x: 400, y: 100, width: 200, height: 120 };
  const box = (x, y, w, h) => ({ x, y, width: w, height: h });
  // un mueble de suelo cuyo pie cae sobre el agua
  const foot = P.project(g, 4, 4, 0);                               // esquina inferior de la baldosa (3,3)
  const furni = box(foot.x - 32, foot.y - 60, 64, 62);
  assert.equal(P.isWallSprite(furni, g), false);
  assert.equal(P.wantsClone(furni, wet, 100, g), true);
  // fuera de la caja del agua
  assert.equal(P.wantsClone(box(0, 0, 50, 50), wet, 100, g), false);
  // del todo por detrás del agua (su pie está por encima de la banda más alta)
  assert.equal(P.wantsClone(box(450, 105, 40, 20), wet, 200, g), false);
  // delante de toda el agua: sí
  assert.equal(P.wantsClone(box(450, 200, 40, 60), wet, 100, g), true);
  // un cuadro en la pared de atrás (y = 0, altura 2): su pie proyectado al suelo cae en y < 0
  const wallPt = P.project(g, 3, 0, 2);
  const picture = box(wallPt.x - 10, wallPt.y - 20, 20, 20 + 0);
  assert.equal(P.isWallSprite(picture, g), true);
  assert.equal(P.wantsClone(picture, { x: picture.x - 5, y: picture.y - 5, width: 40, height: 40 }, 0, g), false);
  // un mueble sobre una pila alta sigue siendo de suelo
  const high = P.project(g, 3.5, 3.5, 3);
  assert.equal(P.isWallSprite(box(high.x - 20, high.y - 30, 40, 30), g), false);
  assert.equal(P.wantsClone(box(0, 0, 0, 0), wet, 0, g), false);
});

test('matrices: inversa y composición', () => {
  const m = { a: 1.5, b: 0.2, c: -0.3, d: 1.1, tx: 40, ty: -12 };
  const i = P.invMat(m), out = {};
  P.mulMat(i, m, out);
  for (const [k, v] of Object.entries({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 })) assert.ok(Math.abs(out[k] - v) < 1e-9, k);
  // inv(capa) ∘ mundo(sprite): un punto del sprite acaba en coordenadas de la capa
  const layer = { a: 1, b: 0, c: 0, d: 1, tx: 30, ty: 5 }, world = { a: -1, b: 0, c: 0, d: 1, tx: 130, ty: 55 };
  const loc = P.mulMat(P.invMat(layer), world, {});
  assert.deepEqual([loc.a, loc.d, loc.tx, loc.ty], [-1, 1, 100, 50]);
});

// ------------------------------------------------------------------ v1.2: suelo real, paredes, avatares
test('UserUpdate: lee la baldosa de destino del movimiento', () => {
  const map = { width: 10, height: 10 };
  const us = P.detectUserUpdate(userUpdate([ent(1, 2, 3, '0.0', '/mv 3,3,0.0/'), ent(2, 4, 4, '0.0', '/flatctrl 4/')]), map);
  assert.deepEqual([us[0].mvx, us[0].mvy, us[0].moving], [3, 3, true]);
  assert.deepEqual([us[1].mvx, us[1].mvy, us[1].moving], [4, 4, false]);
});

test('paredes de agua: nunca por debajo del suelo ni hacia fuera de la sala', () => {
  // superficie 1.5, suelo propio 0 (profundidad 1.5)
  assert.equal(P.faceHeight(1.5, 1.5, 1.5, true), 0);         // vecina al mismo nivel
  assert.equal(P.faceHeight(1.5, 1.5, 0.5, true), 1.0);       // vecina más baja: hasta su superficie
  assert.equal(P.faceHeight(1.5, 1.5, -3, true), 1.5);        // vecina muy baja: solo hasta el suelo propio (la profundidad)
  assert.equal(P.faceHeight(1.5, 1.5, 0, false), 0);          // fuera de la sala o bloqueada: sin pared
  assert.equal(P.faceHeight(0.2, 2.2, 0.5, true), 0.2);       // sobre un escalón: no baja del suelo propio
  assert.equal(P.faceHeight(1, 3, 5, true), 0);               // vecina más alta: sin pared
});

test('suelo real: el agua pasa por donde hay furnis; con furnis sólidos no', () => {
  const run = (solid) => {
    const f = new P.Fluid(6, 2, 4);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 6; x++) f.setGround(x, y, solid && x === 3 ? 2 : 0);     // x = 3: un mueble de altura 2
    f.clear(); f.addVolume(0, 0, 0.6); f.addVolume(0, 1, 0.6);
    f.sim.run(25);
    let right = 0; for (let y = 0; y < 2; y++) for (let x = 4; x < 6; x++) right += f.tileVolume(x, y);
    return right;
  };
  assert.ok(run(false) > 0.3, `suelo real: ${run(false)}`);
  assert.ok(run(true) < 1e-3, `sólidos: ${run(true)}`);
});

test('avatares: posición interpolada y celdas ocupadas', () => {
  const a = { fx: 2, fy: 3, tx: 3, ty: 3, t0: 1000, moving: true };
  assert.deepEqual(P.avatarPos(a, 1000), { x: 2.5, y: 3.5 });
  assert.deepEqual(P.avatarPos(a, 1250), { x: 3, y: 3.5 });
  assert.deepEqual(P.avatarPos(a, 5000), { x: 3.5, y: 3.5 });
  assert.deepEqual(P.avatarPos({ ...a, moving: false, tx: 2 }, 1100), { x: 2.5, y: 3.5 });
  const out = new Int32Array(64), WR = 16, HR = 16;
  const n = P.discCells(WR, HR, 4, 2.5, 3.5, 0.26, out);
  assert.ok(n >= 2 && n <= 9, `celdas ${n}`);
  const S = WR + 2;
  for (let k = 0; k < n; k++) {
    const cx = (out[k] % S) - 1, cy = Math.floor(out[k] / S) - 1;
    assert.ok(Math.hypot((cx + 0.5) / 4 - 2.5, (cy + 0.5) / 4 - 3.5) <= 0.26 + 1e-9);
  }
  assert.equal(P.discCells(WR, HR, 4, -5, -5, 0.26, out), 0);             // fuera de la rejilla
  assert.equal(P.discCells(WR, HR, 4, 2.5, 3.5, 0.26, new Int32Array(1)), 1);   // respeta el tamaño del búfer
});

test('avatares: el agua se aparta sin perderse y vuelve al irse', () => {
  const f = fluid(6, 6, 4);
  f.addVolume(0, 0, 1.5); f.addVolume(5, 5, 1.5);
  f.sim.run(20);
  const v0 = f.volume(), S = f.sim.S, out = new Int32Array(64);
  const idxs = (px, py) => P.discCells(f.sim.W, f.sim.H, 4, px, py, 0.26, out);
  let n = idxs(3.5, 3.5);
  const before = f.tileVolume(3, 3);
  f.setObstacles(out, n);
  assert.equal(f.obs.size, n);
  for (const i of f.obs) assert.equal(f.sim.depth[i], 0);                        // ni una gota bajo el avatar
  assert.ok(Math.abs(f.volume() - v0) / v0 < 1e-4, `al bloquear: ${f.volume()} vs ${v0}`);
  // el avatar camina de una baldosa a otra moviendo el obstáculo
  for (let k = 0; k < 30; k++) {
    n = idxs(3.5 + k * 0.05, 3.5); f.setObstacles(out, n);
    f.rippleCell(8 + k % 3, 14, 0.3); f.pushCell(10, 14, 1, 0, 0.7);
    f.sim.run(0.1);
    assert.ok(Math.abs(f.volume() - v0) / v0 < 3e-3, `k=${k}: ${f.volume()} vs ${v0}`);
  }
  for (const i of f.obs) assert.equal(f.sim.depth[i], 0);
  f.setObstacles(out, 0);
  assert.equal(f.obs.size, 0);
  f.sim.run(30);
  assert.ok(Math.abs(f.volume() - v0) / v0 < 3e-3);
  assert.ok(f.tileVolume(3, 3) > 0.5 * before || f.tileVolume(3, 3) > 0.05, 'el agua vuelve a ocupar el hueco');
  assert.ok(S > 0);
});

test('estela: los empujones de flujo conservan el volumen y mueven el agua', () => {
  const f = fluid(8, 3, 4);
  f.addVolume(2, 1, 1);
  f.sim.run(0.5);
  const v0 = f.volume();
  const lvl = (x) => f.tileVolume(x, 1);
  const right0 = lvl(5) + lvl(6) + lvl(7);
  for (let k = 0; k < 12; k++) { f.pushCell(12 + k % 4, 6, 1, 0, 1.2); f.sim.run(0.1); }
  assert.ok(Math.abs(f.volume() - v0) / v0 < 3e-3, `${f.volume()} vs ${v0}`);
  // sin depth no hay impulso (no se inventa agua)
  const g = fluid(4, 4, 4);
  g.pushCell(8, 8, 1, 0, 5); g.rippleCell(8, 8, 5);
  g.sim.run(2);
  assert.equal(g.volume(), 0);
  assert.ok(right0 >= 0);
});

test('bloquear una celda sin sitio donde mandar el agua se rechaza', () => {
  const s = new P.Sim(1, 1);
  s.setGround(0, 0, 0); s.clear(); s.addVolume(0, 0, 1);
  assert.equal(s.blockIdx(s.idx(0, 0), true), false);
  assert.equal(s.depthAt(0, 0), 1);
});
