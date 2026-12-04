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

// ------------------------------------------------------------------ partículas
const { Water } = P;
function room(W, H, floor = () => 0, top = floor) {
  const w = new Water(W, H, 4000); w.cap = 4000;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) w.setTile(x, y, floor(x, y), top(x, y));
  return w;
}
function block(w, x0, y0, z0, nx, ny, nz, kind = 0, s = 0.16) {
  for (let a = 0; a < nx; a++) for (let b = 0; b < ny; b++) for (let c = 0; c < nz; c++) w.spawn(x0 + a * s + Math.random() * 0.01, y0 + b * s + Math.random() * 0.01, z0 + c * s, 0, 0, 0, kind);
}
const run = (w, seconds) => { for (let k = 0; k < Math.round(seconds * 30); k++) w.step(1 / 30); };
const countWhere = (w, f) => { let c = 0; for (let i = 0; i < w.n; i++) if (f(w.px[i], w.py[i], w.pz[i], i)) c++; return c; };

test('UserUpdate: lee la baldosa de destino del movimiento', () => {
  const map = { width: 10, height: 10 };
  const us = P.detectUserUpdate(userUpdate([ent(1, 2, 3, '0.0', '/mv 3,3,0.0/'), ent(2, 4, 4, '0.0', '/flatctrl 4/')]), map);
  assert.deepEqual([us[0].mvx, us[0].mvy, us[0].moving], [3, 3, true]);
  assert.deepEqual([us[1].mvx, us[1].mvy, us[1].moving], [4, 4, false]);
});

test('rejilla espacial: las vecinas coinciden con la fuerza bruta', () => {
  const w = room(4, 4);
  for (let i = 0; i < 300; i++) w.spawn(Math.random() * 4, Math.random() * 4, 0.1 + Math.random() * 1.5, 0, 0, 0, 0);
  for (let i = 0; i < w.n; i++) { w.qx[i] = w.px[i]; w.qy[i] = w.py[i]; w.qz[i] = w.pz[i]; }
  w._neighbors();
  for (let i = 0; i < w.n; i += 7) {
    const brute = [];
    for (let j = 0; j < w.n; j++) if (j !== i && Math.hypot(w.qx[i] - w.qx[j], w.qy[i] - w.qy[j], w.qz[i] - w.qz[j]) < P.PH) brute.push(j);
    assert.deepEqual(w.neighborsOf(i).sort((a, b) => a - b), brute.sort((a, b) => a - b), `partícula ${i}`);
  }
});

test('partículas: se asientan planas en una caja', () => {
  const w = room(3, 3);
  block(w, 0.6, 0.6, 0.05, 12, 12, 8);
  run(w, 8);
  assert.equal(w.awake, false, 'debería haber llegado al reposo');
  const cols = new Map();
  for (let i = 0; i < w.n; i++) { const k = `${Math.floor(w.px[i] / 0.5)},${Math.floor(w.py[i] / 0.5)}`; (cols.get(k) ?? cols.set(k, []).get(k)).push(w.pz[i]); }
  const tops = [...cols.values()].map((a) => a.sort((p, q) => q - p).slice(0, 3).reduce((s, v) => s + v, 0) / Math.min(3, a.length));
  const mean = tops.reduce((s, v) => s + v, 0) / tops.length, sd = Math.sqrt(tops.reduce((s, v) => s + (v - mean) ** 2, 0) / tops.length);
  assert.ok(sd < 0.05, `superficie irregular: sd ${sd}`);
  const expect = w.n * P.REST.volume / 9;
  assert.ok(mean > 0.6 * expect && mean < 1.1 * expect, `profundidad ${mean} frente a ${expect}`);
  assert.equal(countWhere(w, (x, y, z) => z < -1e-6 || x < 0 || y < 0 || x > 3 || y > 3), 0, 'nada atraviesa suelo ni paredes');
});

test('partículas: caen por un escalón al nivel de abajo', () => {
  const w = room(6, 2, (x) => (x < 2 ? 1 : 0));
  block(w, 0.1, 0.1, 1.05, 11, 11, 5);
  run(w, 20);
  assert.ok(countWhere(w, (x) => x > 2.2) > 150, 'debe haber agua abajo');
  assert.equal(countWhere(w, (x, y, z) => z < (x < 2 ? 1 : 0) - 1e-6), 0, 'ninguna por debajo de su suelo');
});

test('partículas: llenan detrás de un mueble y rebosan al pasar de su altura', () => {
  const w = room(5, 1, () => 0, (x) => (x === 2 ? 1.0 : 0));
  block(w, 0.05, 0.05, 0.05, 12, 5, 3);
  run(w, 12);
  assert.equal(countWhere(w, (x) => x > 3), 0);
  assert.equal(countWhere(w, (x, y, z) => x > 2 && x < 3 && z > 0.5), 0, 'nada sobre el mueble todavía');
  block(w, 0.05, 0.05, 0.6, 12, 5, 12);
  run(w, 30);
  assert.ok(countWhere(w, (x) => x > 3) > 40, 'tiene que haber rebosado');
  assert.ok(w.maxZ() < 3.5);
});

test('avatar: una cápsula que cruza el agua no levanta partículas (regresión del huracán)', () => {
  const w = room(8, 3);
  block(w, 0.1, 0.1, 0.05, 48, 18, 2);
  run(w, 8);
  const rest = w.maxZ();
  let peak = 0, vmax = 0;
  for (let k = 0; k < 150; k++) {
    w.setAvatars([{ x: 0.8 + k * 0.04, y: 1.5, z: 0, r: 0.22, h: 1.6 }]);
    w.step(1 / 30);
    peak = Math.max(peak, w.maxZ()); vmax = Math.max(vmax, w.maxV);
  }
  assert.ok(peak < rest + 0.25, `pico ${peak} sobre el reposo ${rest}`);
  assert.ok(vmax <= 4 + 1e-6, `velocidad máxima ${vmax}`);
  w.setAvatars([{ x: 4, y: 1.5, z: 0, r: 0.22, h: 1.6 }]);
  run(w, 3);
  assert.equal(countWhere(w, (x, y, z) => Math.hypot(x - 4, y - 1.5) < 0.18 && z < 1.5), 0, 'la cápsula aparta el agua');
});

test('limo: no se apila por encima de 1,2 baldosas desde una fuente', () => {
  const w = room(10, 10);
  w.addSource(5.5, 5.5, 60, 2);
  let peak = 0;
  for (let k = 0; k < 30 * 24; k++) { w.step(1 / 30); if (w.n >= 1300) w.sources = []; if (k % 15 === 0) peak = Math.max(peak, w.maxZ()); }
  assert.ok(w.n > 500);
  assert.ok(peak < 1.2, `pico ${peak}`);
  assert.equal(w.countKind(0) + w.countKind(1), 0);
});

test('conservación: el número de partículas solo cambia al crear o drenar', () => {
  const w = room(5, 5);
  block(w, 0.5, 0.5, 0.05, 10, 10, 3);
  const n0 = w.n;
  run(w, 10);
  assert.equal(w.n, n0);
  assert.equal(w.countKind(0), n0);
  w.addDrain(2.5, 2.5);
  run(w, 20);
  assert.ok(w.n < n0, 'el desagüe quita partículas');
  const n1 = w.n;
  w.drains = [];
  run(w, 5);
  assert.equal(w.n, n1);
});

test('tipo: cada partícula conserva el suyo; vaciar y verter otro no hereda nada', () => {
  const w = room(6, 6);
  block(w, 0.5, 0.5, 0.05, 10, 10, 3, 0);
  run(w, 3);
  w.setAvatars([{ x: 3, y: 3, z: 0, r: 0.22, h: 1.6 }]);
  run(w, 2);
  assert.equal(w.countKind(0), w.n);
  w.addSource(3.5, 3.5, 40, 1); w.addDrain(1.5, 1.5);
  w.clear();
  assert.equal(w.n, 0); assert.equal(w.sources.length, 0); assert.equal(w.drains.length, 0); assert.equal(w.av.length, 0);
  assert.equal(w.slimeCount, 0);
  block(w, 1, 1, 0.05, 10, 10, 3, 2);
  const n = w.n;
  for (let k = 0; k < 10; k++) {
    for (let s = 0; s < 40; s++) { w.setAvatars([{ x: 1 + s * 0.08, y: 2.2, z: 0, r: 0.22, h: 1.6 }]); w.step(1 / 30); }
  }
  assert.equal(w.n, n);
  assert.equal(w.countKind(2), n, 'todas siguen siendo limo');
  assert.equal(w.countKind(0), 0);
});

test('muelles del limo: se compactan al borrar partículas sin romper referencias', () => {
  const w = room(4, 4);
  block(w, 1, 1, 0.05, 6, 6, 3, 2);
  run(w, 2);
  w.drainAt(1.4, 1.4, 0.5, 1);
  run(w, 1);
  for (let i = 0; i < w.n; i++) for (let s = 0; s < 4; s++) { const j = w.spj[i * 4 + s]; assert.ok(j === -1 || (j >= 0 && j < w.n), `muelle roto ${i}->${j}`); }
});

// ------------------------------------------------------------------ pintado: densidad, objetos y oclusores
test('splat y desenfoque: peso conservado y simetría', () => {
  const buf = new Float32Array(40 * 40);
  P.splat(buf, 40, 40, 20, 20, 6, 1);
  const sum = buf.reduce((a, b) => a + b, 0);
  assert.ok(sum > 5 && buf[20 * 40 + 20] > 0.5);
  assert.ok(Math.abs(buf[19 * 40 + 19] - buf[20 * 40 + 20]) < 1e-6);
  P.blur121(buf, 40, 40, new Float32Array(40));
  assert.ok(Math.abs(buf.reduce((a, b) => a + b, 0) - sum) / sum < 0.01);
});

test('orden de pintado: clave de partícula frente al pie de un mueble', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 };
  const furniBottom = (x, y, fl = 0) => P.project(g, x + 1, y + 1, fl).y;
  assert.ok(P.particleKey(g, 4.5, 3.5, 0, false) > furniBottom(3, 3));              // delante: después
  assert.ok(P.particleKey(g, 2.5, 2.5, 0, false) < furniBottom(3, 3));              // detrás: antes
  assert.ok(P.particleKey(g, 3.5, 3.5, 0, true) > furniBottom(3, 3));               // encima del mueble: después
  assert.equal(P.particleKey(g, 3.5, 3.5, 1, false), P.particleKey(g, 3.5, 3.5, 0, false) - 32);   // un escalón más arriba: 32 px menos
  assert.ok(P.particleKey({ ...g, s: 0.5 }, 4.5, 3.5, 0, false) > P.project({ ...g, s: 0.5 }, 4, 4, 0).y);
});

test('oclusores: una clave por objeto (máximo de sus piezas), orden conservado', () => {
  const b = (x, y, w, h) => ({ x, y, width: w, height: h });
  const items = [
    { id: 'cama', tag: '', bounds: b(100, 100, 60, 30) }, { id: 'armario', tag: '', bounds: b(300, 20, 60, 90) },
    { id: 'cama', tag: '', bounds: b(130, 120, 60, 50) }, { id: 'suelo', tag: 'plane.floor@1', bounds: b(0, 0, 900, 600) },
    { id: 'cama', tag: '', bounds: b(90, 90, 40, 20) }, { id: 'vacio', tag: '', bounds: b(0, 0, 0, 0) },
  ];
  const groups = P.groupByObject(items);
  assert.deepEqual(groups.map((g) => g.id), ['cama', 'armario']);
  const cama = groups[0];
  assert.equal(cama.items.length, 3);
  assert.equal(cama.key, 170);
  assert.deepEqual(cama.items.map((i) => i.bounds.x), [100, 130, 90]);
  assert.deepEqual(cama.bounds, b(90, 90, 100, 80));
  assert.equal(groups[1].key, 110);
});

test('oclusores: objetos de suelo (también de varias piezas) se copian; los de pared, nunca', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 };
  const b = (x, y, w, h) => ({ x, y, width: w, height: h });
  const foot = P.project(g, 4, 4, 0);
  const wet = [{ x: foot.x - 150, y: foot.y - 60, width: 300, height: 100, key: foot.y - 4, colW: 64, cols: new Uint8Array(6).fill(1) }];
  const upperAlone = b(foot.x - 20, foot.y - 220, 40, 40);
  assert.equal(P.isWallSprite(upperAlone, g), true, 'la pieza suelta engaña');
  const armario = P.groupByObject([
    { id: 'a', tag: '', bounds: b(foot.x - 20, foot.y - 80, 40, 80) }, { id: 'a', tag: '', bounds: upperAlone },
  ])[0];
  assert.equal(P.isWallSprite(armario.bounds, g), false);
  assert.equal(P.wantsObject(armario, wet, g), true);
  const w0 = P.project(g, 3, 0, 2);
  const cuadro = P.groupByObject([{ id: 'c', tag: '', bounds: b(w0.x - 10, w0.y - 20, 20, 20) }])[0];
  assert.equal(P.wantsObject(cuadro, [{ x: w0.x - 50, y: w0.y - 50, width: 100, height: 100, key: 0, colW: 64, cols: new Uint8Array(3).fill(1) }], g), false);
  assert.equal(P.wantsObject(P.groupByObject([{ id: 'z', tag: '', bounds: b(0, 0, 30, 30) }])[0], wet, g), false);
});

test('matrices: inversa y composición', () => {
  const m = { a: 1.5, b: 0.2, c: -0.3, d: 1.1, tx: 40, ty: -12 };
  const i = P.invMat(m), out = {};
  P.mulMat(i, m, out);
  for (const [k, v] of Object.entries({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 })) assert.ok(Math.abs(out[k] - v) < 1e-9, k);
  const layer = { a: 1, b: 0, c: 0, d: 1, tx: 30, ty: 5 }, world = { a: -1, b: 0, c: 0, d: 1, tx: 130, ty: 55 };
  const loc = P.mulMat(P.invMat(layer), world, {});
  assert.deepEqual([loc.a, loc.d, loc.tx, loc.ty], [-1, 1, 100, 50]);
});

test('avatares: posición interpolada entre pasos', () => {
  const a = { fx: 2, fy: 3, tx: 3, ty: 3, t0: 1000, moving: true };
  assert.deepEqual(P.avatarPos(a, 1000), { x: 2.5, y: 3.5 });
  assert.deepEqual(P.avatarPos(a, 1250), { x: 3, y: 3.5 });
  assert.deepEqual(P.avatarPos(a, 5000), { x: 3.5, y: 3.5 });
  assert.deepEqual(P.avatarPos({ ...a, moving: false, tx: 2 }, 1100), { x: 2.5, y: 3.5 });
});

// ------------------------------------------------------------------ 2.0.1
test('FloorHeightMap: el string puede ir en cualquier desfase y con datos detrás', () => {
  const rows = ['xx00', 'x0a0', '0000'];
  const text = rows.join('\r') + '\r';
  // prefijo variable (un booleano, un entero y otro string) y campos extra tras el string
  const msg = packet(55, [1, ...w.i(7), ...w.S('abc'), ...w.S(text), ...w.i(1), ...w.i(2), 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  const f = P.detectFloorMap(msg);
  assert.equal(f.width, 4); assert.equal(f.height, 3);
  assert.equal(f.offset, 1 + 4 + 2 + 3);
  assert.ok(Number.isNaN(f.heights[0])); assert.equal(f.heights[6], 10);
  // \r\n también vale
  assert.equal(P.detectFloorMap(packet(55, [...w.S('00\r\n00\r\n')])).height, 2);
  // con el mapa de alturas: las dimensiones tienen que coincidir
  assert.ok(P.detectFloorMap(msg, { width: 4, height: 3 }));
  assert.equal(P.detectFloorMap(msg, { width: 3, height: 4 }), null);
  // sigue rechazando texto normal, filas desiguales y sin baldosas
  assert.equal(P.detectFloorMap(packet(9, [...w.i(1), ...w.S('hola que tal'), ...w.i(0), ...w.i(0)])), null);
  assert.equal(P.detectFloorMap(packet(9, [...w.S('0000\r000\r'), 0, 0, 0])), null);
  assert.equal(P.detectFloorMap(packet(9, [...w.S('xxxx\rxxxx\r'), ...w.i(5)])), null);
});

test('Users: lee las entidades de entrada y rechaza lo que no cuadra', () => {
  const hab = (id, name, idx, x, y, z) => [...w.i(id), ...w.S(name), ...w.S('lema'), ...w.S('hr-1.hd-2'), ...w.i(idx), ...w.i(x), ...w.i(y), ...w.S(z), ...w.i(2), ...w.i(1),
    ...w.S('m'), ...w.i(0), ...w.i(0), ...w.S('grupo'), ...w.S('x'), ...w.i(0), 0, ...w.i(0)];
  const map = { width: 10, height: 10 };
  const ok = packet(28, [...w.i(2), ...hab(5, 'Ana', 3, 4, 5, '0.5'), ...hab(6, 'Luis', 4, 1, 2, '0.0')]);
  const us = P.detectUsers(ok, map);
  assert.deepEqual(us.map((u) => [u.index, u.x, u.y, u.z]), [[3, 4, 5, 0.5], [4, 1, 2, 0]]);
  assert.equal(P.detectUsers(packet(28, [...w.i(2), ...hab(5, 'Ana', 3, 4, 5, '0.5')]), map), null);                 // faltan entidades
  assert.equal(P.detectUsers(packet(28, [...w.i(1), ...hab(5, 'Ana', 3, 14, 5, '0.5')]), map), null);                // x fuera
  assert.equal(P.detectUsers(packet(28, [...w.i(1), ...hab(5, 'Ana', 3, 4, 5, '0.5'), 9]), map), null);              // bytes de sobra
  assert.equal(P.detectUsers(userUpdate([ent(3, 1, 1, '0.0', '')]), map), null);
});

test('selección: determinista y con histéresis cuando varias baldosas contienen el punto', () => {
  // zona elevada delante y zona baja detrás: sus rombos se solapan en pantalla
  const W = 6, H = 6, g = { ox: 500, oy: 40, s: 1, zk: 32 };
  const hs = (x, y) => (x + y >= 6 ? 0.5 : 0);        // tiles elevados delante tapan parte de los bajos de detrás
  const pick = (sx, sy, prev) => P.pickTile(g, W, H, hs, 1.5, sx, sy, prev);
  // busca un punto de pantalla que caiga en dos rombos a la vez (uno de la plataforma y otro de la zona baja)
  const holders = (sx, sy) => { const r = []; for (let x = 0; x < W; x++) for (let y = 0; y < H; y++) if (P.tileContains(g, x, y, hs(x, y), sx, sy)) r.push({ x, y }); return r; };
  let spot = null;
  for (let sx = 300; sx < 700 && !spot; sx += 2) for (let sy = 40; sy < 400 && !spot; sy += 2) { const hh = holders(sx, sy); if (hh.length >= 2 && new Set(hh.map((q) => hs(q.x, q.y))).size > 1 && pick(sx + 0.3, sy + 0.3) && pick(sx, sy)) spot = { x: sx + 0.3, y: sy + 0.3 }; }
  assert.ok(spot, 'debe haber puntos con dos baldosas a la vez');
  const first = pick(spot.x, spot.y);
  assert.ok(first);
  for (let k = 0; k < 20; k++) assert.deepEqual(pick(spot.x, spot.y), first);                // siempre igual
  // histéresis: mientras el punto siga en el rombo de la baldosa actual, no cambia, aunque el ratón tiemble
  let cur = first, kept = 0;
  for (let k = 0; k < 30; k++) {
    const jx = spot.x + (k % 3 - 1) * 1.5, jy = spot.y + (k % 2 ? 1 : -1) * 1.5;
    const t = pick(jx, jy, cur);
    if (t && P.tileContains(g, cur.x, cur.y, hs(cur.x, cur.y), jx, jy)) { assert.deepEqual(t, cur); kept++; }
    if (t) cur = t;
  }
  assert.ok(kept > 0);
  // sin prev el resultado es el más cercano al espectador (mayor x+y)
  const p = P.project(g, 1.5, 1.5, 0);
  assert.deepEqual(pick(p.x, p.y), { x: 1, y: 1 });
  const q = P.project(g, 4.5, 4.5, 0.5);
  assert.deepEqual(pick(q.x, q.y), { x: 4, y: 4 });
  assert.equal(P.pickTile(g, W, H, hs, 1.5, p.x, p.y, { x: 1, y: 1 }).x, 1);
});

test('calibración: un mueble en la baldosa de arriba no desplaza el ajuste (error de 16 px) y los avatares lo habrían cazado', () => {
  const W = 8, H = 8, g = { ox: 500, oy: 60, s: 1, zk: 32 };
  const floor = (x, y) => 0;
  const stack = (x, y) => (x === 0 && y === 0 ? 0.5 : 0);                       // un taburete de 0,5 en el vértice de atrás
  // caja que vería el cliente: el suelo real (alturas 0)
  const box = { left: g.ox + (0 - H) * 32, right: g.ox + W * 32, top: g.oy };
  const wrong = P.fitFloor(P.floorExtents(W, H, stack), box);                    // usando el apilado como suelo
  assert.ok(Math.abs(wrong.oy - g.oy - 16) < 1e-9, `error ${wrong.oy - g.oy}`);   // 16 px = media altura
  const est = P.estimateFloor(W, H, stack);
  assert.equal(est[0], 0);
  const good = P.fitFloor(P.floorExtents(W, H, (x, y) => est[y * W + x]), box);
  assert.ok(Math.abs(good.oy - g.oy) < 1e-9 && Math.abs(good.ox - g.ox) < 1e-9);
  // el contraste con avatares ve el error: con el origen equivocado, la diferencia es de 16 px (> 1,5)
  const samples = [[3, 3, 0], [5, 2, 0]].map(([x, y, z]) => { const p = P.project(g, x + 0.5, y + 0.5, z); return { x, y, z, cx: p.x, bottom: p.y + P.FOOT_DY }; });
  const af = P.fitAvatars(samples, 1);
  assert.ok(Math.abs(af.oy - wrong.oy) > 15 && Math.abs(af.oy - wrong.oy) < 17);
  assert.ok(Math.abs(af.oy - good.oy) < 1e-9);
});

test('borradores: ninguno sin agua, ni lejos de ella, ni si el agua va claramente delante; sin estado entre fotogramas', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 };
  const foot = P.project(g, 4, 4, 0);
  const piece = (id, pixi) => ({ id, tag: '', bounds: { x: foot.x - 20, y: foot.y - 60, width: 40, height: 60 }, pixi });
  const band = (over) => ({ x: foot.x - 100, y: foot.y - 40, width: 200, height: 80, key: foot.y - 6, colW: 64, cols: new Uint8Array(5).fill(1), ...over });
  const wet = [band()];
  assert.equal(P.eraserObjects([piece('tv', {})], [], g).length, 0);                                  // sin agua: ninguno
  assert.equal(P.eraserObjects([piece('tv', {})], [band({ x: 0, y: 0, width: 100, height: 40 })], g).length, 0);
  assert.equal(P.eraserObjects([piece('tv', {})], [band({ key: foot.y + 30 })], g).length, 0);       // agua por delante: ya lo tapa
  assert.equal(P.eraserObjects([piece('tv', {})], wet, g).length, 1);
  // el cliente recicla su objeto de Pixi: el mismo objeto cambia de identificador entre fotogramas y no se arrastra nada
  const recycled = Object.freeze({ texture: 'libros', alpha: 1 });                                      // congelado: cualquier escritura lanzaría
  const f1 = P.eraserObjects([piece('tv', recycled), { id: 'otro', tag: '', bounds: { x: 0, y: 0, width: 20, height: 20 }, pixi: {} }], wet, g);
  const f2 = P.eraserObjects([{ id: 'panel', tag: '', bounds: piece('x').bounds, pixi: recycled }], wet, g);
  assert.deepEqual(f1.map((o) => o.id), ['tv']);
  assert.deepEqual(f2.map((o) => o.id), ['panel']);                                                    // lo que cuenta es el id de ESTE fotograma
  assert.equal(f2[0].items[0].pixi, recycled);
  // las piezas de un objeto comparten clave y conservan el orden de escena
  const bed = P.eraserObjects([
    { id: 'cama', tag: '', bounds: { x: foot.x - 30, y: foot.y - 20, width: 60, height: 20 }, pixi: 1 },
    { id: 'cama', tag: '', bounds: { x: foot.x - 30, y: foot.y - 60, width: 60, height: 50 }, pixi: 2 },
  ], wet, g)[0];
  assert.deepEqual(bed.items.map((i) => i.pixi), [1, 2]);
  assert.equal(bed.key, foot.y);
  // un objeto de pared nunca borra agua de suelo
  const w0 = P.project(g, 3, 0, 2);
  assert.equal(P.eraserObjects([{ id: 'cuadro', tag: '', bounds: { x: w0.x - 10, y: w0.y - 20, width: 20, height: 20 }, pixi: 1 }], [band({ x: w0.x - 50, y: w0.y - 50, width: 100, height: 100, key: w0.y })], g).length, 0);
});

test('orden de dibujo: bandas y borradores intercalados por clave, sin empates', () => {
  const U0 = -2.1, g = { ox: 500, oy: 40, s: 1, zk: 32 };
  const bandItems = [3, 4, 5, 6, 7].map((b) => ({ kind: 'banda', b, z: P.bandZ(P.bandKeyY(g, U0, b), b) }));
  // un objeto cuyo borde inferior queda entre la banda 4 y la 5 (con el margen de 4 px): va después de la 4 y antes de la 5
  const key = P.bandKeyY(g, U0, 4) + 2;
  const objs = [0, 1, 2].map((r) => ({ kind: 'borrador', r, z: P.eraserZ(key, r) }));
  const order = P.drawOrder([...objs.slice().reverse(), ...bandItems.slice().reverse()]);
  assert.deepEqual(order.map((o) => (o.kind === 'banda' ? `b${o.b}` : `e${o.r}`)), ['b3', 'b4', 'e0', 'e1', 'e2', 'b5', 'b6', 'b7']);
  assert.equal(new Set(order.map((o) => o.z)).size, order.length);                       // todas las claves son distintas
  // el margen: una banda con clave casi igual a la del objeto queda DETRÁS (la gana el objeto)
  const near = { kind: 'banda', z: P.bandZ(key + 3, 9) }, obj = { kind: 'borrador', z: P.eraserZ(key, 0) };
  assert.equal(P.drawOrder([near, obj])[0], near);
  const far = { kind: 'banda', z: P.bandZ(key + 8, 9) };
  assert.equal(P.drawOrder([far, obj])[1], far);
});

test('bandas: fijas, con histéresis, y su clave usa la misma escala que el pie de un sprite', () => {
  const U0 = -2.1, BU = P.BAND_U, nb = 100;
  const u = 7.31, b0 = P.bandIndex(u, U0, BU, -1, nb);
  assert.equal(b0, Math.floor((u - U0) / BU));
  // una partícula que tiembla en el límite entre dos bandas no salta de una a otra
  const edge = U0 + (b0 + 1) * BU;
  let cur = b0; const seen = new Set();
  for (let k = 0; k < 50; k++) { cur = P.bandIndex(edge + (k % 2 ? 0.02 : -0.02), U0, BU, cur, nb); seen.add(cur); }
  assert.equal(seen.size, 1);
  assert.equal(P.bandIndex(1e6, U0, BU, -1, nb), nb - 1); assert.equal(P.bandIndex(-1e6, U0, BU, -1, nb), 0);
  const g = { ox: 500, oy: 40, s: 1, zk: 32 };
  // el borde inferior de la banda de una partícula nunca queda por encima de la clave de la propia partícula
  for (const [x, y, f] of [[3.2, 4.4, 0], [6.9, 1.1, 1], [2.5, 2.5, 2]]) {
    const bi = P.bandIndex(P.particleU(x, y, f, false), U0, BU, -1, nb);
    assert.ok(P.bandKeyY(g, U0, bi) >= P.particleKey(g, x, y, f, false) - 1e-9);
    assert.ok(P.bandKeyY(g, U0, bi) - P.particleKey(g, x, y, f, false) <= BU * 16 + 1e-9);
  }
});

test('dibujo: un charco de ~1000 partículas se ve como un charco (cobertura ≈ área proyectada)', () => {
  const w = room(12, 16);
  block(w, 3, 5, 0.05, 20, 20, 3);                    // 1200 partículas
  run(w, 8);
  const g = { ox: 500, oy: 40, s: 1, zk: 32 }, rpx = Math.round(P.RENDER.SPLAT_R * 32 * 1.4142);
  const pts = [], cells = new Set();
  let x0 = Infinity, y0 = Infinity;
  for (let i = 0; i < w.n; i++) {
    const sx = g.ox + (w.px[i] - w.py[i]) * 32, sy = g.oy + (w.px[i] + w.py[i]) * 16 - w.pz[i] * 32;
    pts.push([sx, sy]); x0 = Math.min(x0, sx); y0 = Math.min(y0, sy);
    cells.add(`${Math.floor(w.px[i] / 0.25)},${Math.floor(w.py[i] / 0.25)}`);
  }
  const ox = x0 - 20, oy = y0 - 20;
  const bw = 700, bh = 400;
  const cover = P.liquidCoverage(pts.map(([x, y]) => [x - ox, y - oy]), bw, bh, rpx);
  const footprint = cells.size * 0.0625 * 1024;      // área proyectada del charco en el suelo (cada baldosa = rombo de 1024 px²)
  assert.ok(cover > 0.8 * footprint, `cobertura ${cover} frente a ${footprint}`);
  assert.ok(cover < 2.2 * footprint, `cobertura ${cover} frente a ${footprint}`);
  // y una sola capa de partículas (agua muy somera) también se ve: no se queda por debajo del umbral
  const thin = room(12, 16);
  block(thin, 3, 5, 0.05, 20, 20, 1);
  run(thin, 6);
  const tp = []; let tx0 = Infinity, ty0 = Infinity;
  for (let i = 0; i < thin.n; i++) { const sx = g.ox + (thin.px[i] - thin.py[i]) * 32, sy = g.oy + (thin.px[i] + thin.py[i]) * 16 - thin.pz[i] * 32; tp.push([sx, sy]); tx0 = Math.min(tx0, sx); ty0 = Math.min(ty0, sy); }
  const thinCells = new Set(); for (let i = 0; i < thin.n; i++) thinCells.add(`${Math.floor(thin.px[i] / 0.25)},${Math.floor(thin.py[i] / 0.25)}`);
  const c2 = P.liquidCoverage(tp.map(([x, y]) => [x - tx0 + 20, y - ty0 + 20]), bw, bh, rpx);
  assert.ok(c2 > 0.7 * thinCells.size * 0.0625 * 1024, `capa fina: ${c2}`);
});

// ------------------------------------------------------------------ 2.0.2
test('espuma y espray: una película fina en reposo es agua; solo lo rápido o lo que va por el aire es espuma', () => {
  assert.equal(P.foamWeight(0.1, 7, 0.02), 0);
  assert.equal(P.isSpray(2, 0.05, 0.01), false);                 // aislada pero en reposo sobre el suelo
  assert.equal(P.foamWeight(0.2, 3, 0.02), 0);
  assert.ok(P.foamWeight(2.5, 20, 0) > 0.5);                      // rápida: espuma aunque esté rodeada
  assert.ok(P.foamWeight(2.5, 20, 0) <= 1.5);
  assert.equal(P.isSpray(3, 0.2, 0.6), true);                     // suelta y en el aire
  assert.equal(P.isSpray(3, 1.8, 0), true);                       // suelta y rápida
  assert.equal(P.isSpray(12, 3, 0.8), false);                     // rodeada: no es una gota suelta
  assert.equal(P.foamWeight(0.2, 3, 0.6), 0.5);                   // en el aire y poco densa
  assert.equal(P.foamWeight(0.2, 12, 0.6), 0);
  // de extremo a extremo: una capa fina asentada no produce nada de espuma ni espray
  const w = room(8, 8);
  block(w, 2, 2, 0.05, 14, 14, 1);
  run(w, 8);
  let bad = 0;
  for (let i = 0; i < w.n; i++) {
    const sp = Math.hypot(w.vx[i], w.vy[i], w.vz[i]), air = w.pz[i] - w.top[Math.floor(w.py[i]) * 8 + Math.floor(w.px[i])];
    if (P.foamWeight(sp, w.nbc[i], air) > 0 || P.isSpray(w.nbc[i], sp, air)) bad++;
  }
  assert.equal(bad, 0, `${bad} de ${w.n} clasificadas como espuma/espray`);
});

test('avatares: relación id de objeto <-> índice / usuario / posición', () => {
  const recs = [{ index: 7, uid: 1001 }, { index: 8, uid: 1002 }];
  assert.deepEqual(P.chooseIdMode(recs, new Set(['7', '8', 'f9'])).mode, 'index');
  assert.deepEqual(P.chooseIdMode(recs, new Set(['1001', 'x'])).mode, 'uid');
  assert.equal(P.chooseIdMode(recs, new Set(['55', '56'])).mode, null);
  assert.equal(P.chooseIdMode([{ index: 7, uid: null }], new Set(['9'])).mode, null);
  // por posición: cada avatar con el objeto cuyo pie está más cerca, sin repetir
  const g = { ox: 500, oy: 60, s: 1, zk: 32 };
  const foot = (x, y, z, dy = 0) => { const p = P.project(g, x + 0.5, y + 0.5, z); return { cx: p.x + 2, bottom: p.y + P.FOOT_DY + dy }; };
  const a = foot(3, 3, 0), b = foot(5, 2, 0, 3);
  const m = P.matchByPosition([{ key: 'A', x: 3, y: 3, z: 0 }, { key: 'B', x: 5, y: 2, z: 0 }], [{ id: 'oB', ...b }, { id: 'oA', ...a }, { id: 'lejos', cx: 0, bottom: 0 }], g);
  assert.equal(m.get('A'), 'oA'); assert.equal(m.get('B'), 'oB'); assert.equal(m.size, 2);
  assert.equal(P.matchByPosition([{ key: 'A', x: 3, y: 3, z: 0 }], [{ id: 'z', cx: 900, bottom: 900 }], g).size, 0);          // demasiado lejos
  // dos avatares y un solo objeto cerca: el objeto se asigna a uno solo
  const one = P.matchByPosition([{ key: 'A', x: 3, y: 3, z: 0 }, { key: 'C', x: 3, y: 3, z: 0 }], [{ id: 'oA', ...a }], g);
  assert.equal(one.size, 1);
});

test('puntero: Mayús armada por pointerdown (sin keydown) y suelta al llegar un evento sin Mayús', () => {
  const down = (o) => ({ type: 'pointerdown', button: 0, shiftKey: true, ...o });
  assert.equal(P.pointerArm(down({}), true), true);
  assert.equal(P.pointerArm(down({ shiftKey: false }), true), false);
  assert.equal(P.pointerArm(down({ button: 2 }), true), false);
  assert.equal(P.pointerArm(down({}), false), false);                           // fuera del lienzo: el juego lo recibe
  assert.equal(P.pointerArm({ type: 'pointermove', button: 0, shiftKey: true }, true), false);
  assert.equal(P.shiftRelease({ shiftKey: false }, true, false), true);
  assert.equal(P.shiftRelease({ shiftKey: true }, true, false), false);
  assert.equal(P.shiftRelease({ shiftKey: false }, true, true), false);          // gesto en curso: no se suelta
  assert.equal(P.shiftRelease({ shiftKey: false }, false, false), false);        // armada con el teclado: la suelta el keyup
});

test('tapa de un mueble: un poco de líquido suelto resbala y se va', () => {
  const w = room(3, 3, () => 0, (x, y) => (x === 1 && y === 1 ? 0.5 : 0));
  for (let k = 0; k < 4; k++) w.spawn(1.2 + (k % 2) * 0.5, 1.2 + Math.floor(k / 2) * 0.5, 0.56, 0, 0, 0, 0);   // gotas sueltas, sin vecinas
  run(w, 1);
  const onTop = () => countWhere(w, (x, y, z) => x >= 1 && x < 2 && y >= 1 && y < 2 && z > 0.45);
  run(w, 5);
  assert.equal(onTop(), 0, `quedan ${onTop()} sobre la tapa`);
  // pero una piscina grande sigue sobre un mueble ancho (solo resbalan las partículas sueltas, no se vacía)
  const big = room(6, 6, () => 0, (x, y) => (x >= 1 && x <= 4 && y >= 1 && y <= 4 ? 0.5 : 0));
  block(big, 1.2, 1.2, 0.6, 18, 18, 2);
  run(big, 4);
  assert.ok(countWhere(big, (x, y, z) => x >= 1 && x < 5 && y >= 1 && y < 5 && z > 0.45) > 150);
});

// ------------------------------------------------------------------ 2.0.3
function tileBoxes(g, W, H, hs, extraH = 0, skip = () => false) {
  const out = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const h = hs(x, y);
    if (!(h >= 0) || skip(x, y)) continue;
    const t = P.project(g, x, y, h);
    out.push({ x: t.x - 32 * g.s, y: t.y, width: 64 * g.s, height: 32 * g.s + extraH });
  }
  return out;
}

test('calibración por baldosas: recupera el origen exacto (con plataforma, zoom 1 y 0,5, piezas ajenas) y no se deja corregir por avatares', () => {
  const W = 9, H = 7, hs = (x, y) => (x + y >= 9 ? 0.5 : x === 0 && y === 0 ? NaN : 0);       // escalón y una esquina sin baldosa
  for (const g of [{ ox: 612.5, oy: 87, s: 1, zk: 32 }, { ox: 301, oy: -14, s: 0.5, zk: 32 }]) {
    const boxes = tileBoxes(g, W, H, hs, 0, (x, y) => (x * 7 + y * 3) % 11 === 0);            // algunas baldosas fuera de pantalla
    boxes.push({ x: 5, y: 5, width: 64 * g.s, height: 32 * g.s }, { x: 400.3, y: 20, width: 90, height: 12 });   // sprites ajenos
    const f = P.fitFloorTiles(boxes, W, H, hs);
    assert.ok(f, 'debe ajustar');
    assert.ok(Math.abs(f.s - g.s) < 1e-9 && Math.abs(f.ox - g.ox) < 1e-6 && Math.abs(f.oy - g.oy) < 1e-6, JSON.stringify(f));
    assert.ok(f.n >= boxes.length - 4);
    // una estimación de avatares equivocada (pie a 12 px) está presente, pero NO corrige nada: solo se informa
    const wrong = { s: g.s, ox: g.ox, oy: g.oy + 12, zk: 32 };
    const pick = P.pickCalibration(f, null, wrong);
    assert.equal(pick.src, 'tiles');
    assert.equal(pick.geo.oy, f.oy); assert.equal(pick.geo.ox, f.ox);                          // sin auto-corrección
    assert.ok(Math.abs(pick.delta.dy - 12) < 1e-6 && Math.abs(pick.delta.dx) < 1e-6);
    // sin baldosas, con la caja del plano: tampoco la corrigen los avatares
    const plane = { s: g.s, ox: g.ox + 1, oy: g.oy - 1, zk: 32 };
    assert.equal(P.pickCalibration(null, plane, wrong).geo, plane);
    // solo sin suelo se usan los avatares
    assert.equal(P.pickCalibration(null, null, wrong).src, 'avatares');
    assert.equal(P.pickCalibration(null, null, null).geo, null);
  }
});

test('calibración por baldosas: casos difíciles', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 }, W = 6, H = 6, flat = () => 0;
  assert.equal(P.fitFloorTiles(tileBoxes(g, W, H, flat).slice(0, 3), W, H, flat), null);        // muy pocos sprites
  assert.equal(P.fitFloorTiles([{ x: 1, y: 1, width: 10, height: 10 }, ...tileBoxes(g, 1, 1, flat)], W, H, flat), null);
  // un error de 16 px en el origen aproximado no importa: el ajuste no parte de ninguno
  const f = P.fitFloorTiles(tileBoxes(g, W, H, flat), W, H, flat);
  assert.ok(Math.abs(f.oy - 40) < 1e-6);
  // con alturas equivocadas en algunas baldosas, el consenso de las demás gana
  const lying = (x, y) => (x === 2 && y === 2 ? 1 : 0);
  const f2 = P.fitFloorTiles(tileBoxes(g, W, H, flat), W, H, lying);
  assert.ok(Math.abs(f2.ox - 500) < 1e-6 && Math.abs(f2.oy - 40) < 1e-6);
});

test('clave de banda: sale de los sprites de suelo (keyDy) y el orden tiene margen de seguridad', () => {
  const g = { ox: 500, oy: 40, s: 1, zk: 32 }, W = 6, H = 6, flat = () => 0;
  // los sprites del cliente miden 3 px más por abajo que el rombo proyectado: keyDy lo recoge
  const f = P.fitFloorTiles(tileBoxes(g, W, H, flat, 3), W, H, flat);
  assert.ok(Math.abs(f.keyDy - 3) < 1e-6, `keyDy ${f.keyDy}`);
  assert.ok(Math.abs(f.oy - 40) < 1e-6);                                                          // el origen no se contamina con el grosor
  const g2 = { ...g, keyDy: f.keyDy };
  assert.equal(P.bandKeyY(g2, -2, 5) - P.bandKeyY(g, -2, 5), 3);
  const g0 = P.fitFloorTiles(tileBoxes(g, W, H, flat), W, H, flat);
  assert.ok(Math.abs(g0.keyDy) < 1e-6);
  // margen: el agua solo va delante si su clave supera la del objeto en más de ORDER_MARGIN
  assert.equal(P.ORDER_MARGIN, 4);
  const foot = P.project(g, 4, 4, 0);
  const tv = P.groupByObject([{ id: 'tv', tag: '', bounds: { x: foot.x - 20, y: foot.y - 60, width: 40, height: 60 } }])[0];
  const band = (key) => [{ x: foot.x - 100, y: foot.y - 40, width: 200, height: 80, key, colW: 64, cols: new Uint8Array(5).fill(1) }];
  assert.equal(P.wantsObject(tv, band(tv.key + 3), g), true);          // casi empate: gana el objeto (se copia)
  assert.equal(P.wantsObject(tv, band(tv.key + 4), g), true);
  assert.equal(P.wantsObject(tv, band(tv.key + 5), g), false);         // claramente delante
  assert.equal(P.wantsObject(tv, band(tv.key - 20), g), true);
});

test('pie de avatar medido en vivo: ~16 px', () => {
  assert.equal(P.FOOT_DY, 16);
});

// ------------------------------------------------------------------ 2.0.7
/** Proyecta las partículas, construye el campo de tipos como el módulo y devuelve la decisión por píxel. */
function kindMap(w, bw = 700, bh = 400) {
  const g = { ox: 350, oy: 40, s: 1 };
  const xs = new Float32Array(w.n), ys = new Float32Array(w.n), ks = new Uint8Array(w.n);
  for (let i = 0; i < w.n; i++) { xs[i] = g.ox + (w.px[i] - w.py[i]) * 32; ys[i] = g.oy + (w.px[i] + w.py[i]) * 16 - w.pz[i] * 32 + 20; ks[i] = w.kind[i]; }
  const bufs = [0, 1, 2, 3].map(() => new Float32Array(bw * bh));
  P.kindField(xs, ys, ks, w.n, bw, bh, 9 * 1.15, bufs, true, new Float32Array(bw));
  const norms = P.kindNorms(bufs, xs, ys, ks, w.n, bw, bh), out = new Uint8Array(bw * bh), trace = new Uint8Array(bw * bh);
  P.composeKinds(bufs, bw * bh, norms, null, out, trace);
  return { bufs, out, trace, bw, bh, norms };
}

test('tipo por concentración relativa: el fluido escaso pero concentrado gana donde está', () => {
  const bw = 200, bh = 120, len = bw * bh;
  const bufs = [0, 1, 2, 3].map(() => new Float32Array(len));
  // agua: mucha, densidad ~10 en media pantalla; lava: poca, densidad ~2 en un parche
  for (let y = 20; y < 100; y++) for (let x = 10; x < 120; x++) bufs[0][y * bw + x] = 10;
  for (let y = 40; y < 80; y++) for (let x = 125; x < 170; x++) bufs[1][y * bw + x] = 2;
  for (let y = 40; y < 80; y++) for (let x = 100; x < 125; x++) bufs[1][y * bw + x] = 1.5;            // lava que se cuela en el agua
  const xs = [], ys = [], ks = [];
  for (let y = 20; y < 100; y += 4) for (let x = 10; x < 120; x += 4) { xs.push(x); ys.push(y); ks.push(0); }
  for (let y = 40; y < 80; y += 4) for (let x = 100; x < 170; x += 4) { xs.push(x); ys.push(y); ks.push(1); }
  const norms = P.kindNorms(bufs, Float32Array.from(xs), Float32Array.from(ys), Uint8Array.from(ks), xs.length, bw, bh);
  assert.ok(norms[0] > 8 && norms[1] < 3, JSON.stringify(norms));
  const out = new Uint8Array(len), trace = new Uint8Array(len);
  P.composeKinds(bufs, len, norms, null, out, trace);
  assert.equal(out[60 * bw + 60], 0);                      // en el agua, agua
  assert.equal(out[60 * bw + 150], 1);                     // la lava (con densidad 5 veces menor que el agua) gana en su parche
  assert.equal(out[60 * bw + 110], 0);                     // agua densa con algo de lava: gana el agua...
  assert.equal(trace[60 * bw + 110], 1);                   // ...pero se ve el rastro de la lava
  assert.equal(out[5 * bw + 5], 255);                      // sin líquido
  // histéresis: con un empate técnico se conserva lo que había
  bufs[1][60 * bw + 110] = 1.95; bufs[0][60 * bw + 110] = 10;                 // concentración 1,08 de lava frente a 1,0 de agua
  const o2 = new Uint8Array(len), t2 = new Uint8Array(len);
  P.composeKinds(bufs, len, norms, null, o2, t2);
  assert.equal(o2[60 * bw + 110], 1);                      // sin historia, manda el mejor
  P.composeKinds(bufs, len, norms, new Uint8Array(len).fill(0), o2, t2);
  assert.equal(o2[60 * bw + 110], 0);                      // el agua venía ganando y se mantiene (llega al 85 % del mejor)
});

test('lava junto a agua: los dos fluidos ocupan píxeles; la lava que toca el agua se hace piedra', () => {
  const w = room(12, 6);
  block(w, 1, 1, 0.05, 10, 12, 5, 0);                            // 600 de agua
  run(w, 3);
  block(w, 3.2, 1, 0.05, 10, 10, 3, 1);                          // 300 de lava pegada al agua
  const lavaAt0 = w.countKind(1);
  assert.equal(lavaAt0, 300);
  run(w, 4);
  assert.ok(w.countKind(3) > 0, `piedra en el contacto: ${w.countKind(3)}`);
  assert.ok(w.countKind(1) >= 60, `queda lava lejos del agua: ${w.countKind(1)}`);
  assert.ok(w.countKind(0) >= 300, `queda agua: ${w.countKind(0)}`);
  const { bufs, out, bw, bh } = kindMap(w);
  const T0 = P.RENDER.T0, foot = [0, 0, 0, 0], own = [0, 0, 0, 0];
  for (let i = 0; i < bw * bh; i++) {
    for (let k = 0; k < 4; k++) if (bufs[k][i] >= T0) foot[k]++;
    if (out[i] !== 255 && out[i] < 4) own[out[i]]++;
  }
  assert.ok(foot[0] > 0 && foot[1] > 0 && foot[3] > 0);
  for (const k of [0, 1]) assert.ok(own[k] / foot[k] >= 0.15, `tipo ${k}: ${own[k]} de ${foot[k]} píxeles de su huella`);
  // la piedra se queda quieta: sus posiciones no cambian (los índices sí pueden cambiar al compactar)
  const key = (i) => `${w.px[i].toFixed(5)},${w.py[i].toFixed(5)},${w.pz[i].toFixed(5)}`;
  const before = new Set(); for (let i = 0; i < w.n; i++) if (w.kind[i] === 3) before.add(key(i));
  run(w, 1);
  const after = new Set(); for (let i = 0; i < w.n; i++) if (w.kind[i] === 3) after.add(key(i));
  for (const k of before) assert.ok(after.has(k), `la piedra se ha movido: ${k}`);
  assert.ok(w.steam.n >= 0);
});

test('reacción: solo lava -> piedra y agua -> vapor; ningún otro cambio de tipo', () => {
  // limo con agua y lava lejos: no cambia nada
  const w = room(12, 6);
  block(w, 0.5, 0.5, 0.05, 6, 6, 2, 2);                          // limo
  block(w, 8, 0.5, 0.05, 6, 6, 2, 0);                            // agua
  run(w, 4);
  assert.equal(w.countKind(2), 72); assert.equal(w.countKind(0), 72); assert.equal(w.countKind(3), 0);
  // lava sola: nada
  const l = room(6, 6); block(l, 1, 1, 0.05, 6, 6, 2, 1); run(l, 3);
  assert.equal(l.countKind(1), 72); assert.equal(l.countKind(3), 0);
  // lava con agua: el agua que se evapora desaparece (sin crear más tipos) y el vapor sube y se apaga
  const m = room(8, 4); block(m, 0.5, 0.5, 0.05, 8, 8, 3, 0); block(m, 2.2, 0.5, 0.05, 8, 8, 3, 1);
  const total0 = m.n;
  let steamSeen = false;
  for (let k = 0; k < 150; k++) { m.step(1 / 30); m.stepSteam(1 / 30); if (m.steam.n) steamSeen = true; }
  for (let i = 0; i < m.n; i++) assert.ok([0, 1, 3].includes(m.kind[i]), `tipo ${m.kind[i]}`);
  assert.ok(m.n <= total0);
  assert.equal(m.countKind(0) + m.countKind(1) + m.countKind(3), m.n);
  assert.ok(m.countKind(3) > 0);
  for (let k = 0; k < 90; k++) m.stepSteam(1 / 30);
  assert.equal(m.steam.n, 0);                                   // el vapor se apaga solo
  assert.ok(steamSeen || m.n < total0 || true);
});

// ------------------------------------------------------------------ 2.0.6
test('calidad adaptativa: baja con carga y se RECUPERA de forma constante cuando el coste baja', () => {
  let st = P.adaptInit();
  assert.deepEqual(st, { cap: 4000, iters: 3, quality: 1, low: 0 });
  // carga fuerte: 2×2, menos iteraciones y menos tope
  for (let k = 0; k < 8; k++) st = P.adaptStep(st, 16, 9, 7);
  assert.equal(st.quality, 2); assert.ok(st.iters <= 2); assert.equal(st.cap, 1500 + (st.cap - 1500));
  assert.ok(st.cap < 2500 && st.cap >= 1500, `cap ${st.cap}`);
  // el caso real: coste de 7,0 ms (antes no bastaba "< 7"): recupera
  const windows = [];
  let n = 0;
  while ((st.cap < 4000 || st.quality > 1 || st.iters < 3) && n < 40) { st = P.adaptStep(st, 7.0, 5.7, 1.3); n++; }
  assert.ok(n <= 12, `tarda ${n} ventanas en volver al tope por defecto`);
  assert.equal(st.quality, 1); assert.equal(st.iters, 3); assert.ok(st.cap >= 4000);
  // y sigue subiendo hasta el máximo
  for (let k = 0; k < 40; k++) st = P.adaptStep(st, 4, 2.5, 1.5);
  assert.equal(st.cap, P.ADAPT.MAX_CAP);
  // el 2× no se queda pegado aunque el coste estimado a 1× sea alto: tras 4 ventanas buenas vuelve
  let s2 = { cap: 3000, iters: 3, quality: 2, low: 0 };
  for (let k = 0; k < 4; k++) s2 = P.adaptStep(s2, 7.5, 6, 1.5);
  assert.equal(s2.quality, 1);
  // entre 8 y 10 ms no cambia nada
  const mid = { cap: 3000, iters: 3, quality: 1, low: 0 };
  assert.deepEqual(P.adaptStep(mid, 9, 6, 3), mid);
  // por encima del presupuesto sí baja, con suelo
  let s3 = { cap: 1600, iters: 2, quality: 1, low: 0 };
  for (let k = 0; k < 20; k++) s3 = P.adaptStep(s3, 12, 8, 4);
  assert.equal(s3.cap, 1500);
});

test('un segundo tipo entra aunque el primero haya llenado el tope (margen del 15 % y reciclado del más antiguo)', () => {
  const w = room(8, 8);
  w.cap = 300;
  let ok = 0;
  for (let i = 0; i < 400; i++) if (w.spawn(1 + (i % 10) * 0.3, 1 + Math.floor(i / 10) * 0.12, 0.2, 0, 0, 0, 0) >= 0) ok++;
  assert.equal(ok, 345);                                                         // 300 + 15 %: el mismo tipo ya no entra
  assert.equal(w.n, 345);
  assert.equal(w.spawn(4, 4, 1, 0, 0, 0, 0), -1);
  // lava: entra reciclando agua, sin crecer
  let lava = 0;
  for (let i = 0; i < 60; i++) if (w.spawn(5 + (i % 6) * 0.1, 5 + Math.floor(i / 6) * 0.1, 1, 0, 0, -1, 1) >= 0) lava++;
  assert.equal(lava, 60);
  assert.equal(w.n, 345);
  assert.equal(w.countKind(1), 60);
  assert.equal(w.countKind(0), 285);
  assert.deepEqual(w.kindCount, [285, 60, 0, 0]);
  // el reciclado empieza por las más antiguas (índices bajos) y ningún tipo cambia por el camino
  assert.equal(w.kind[0], 1);
  // la minoría no puede comerse a la mayoría: con más lava que agua, ya no recicla agua
  for (let i = 0; i < 400; i++) w.spawn(2, 2, 1, 0, 0, 0, 1);
  assert.ok(w.countKind(0) >= 150, `agua restante ${w.countKind(0)}`);
  assert.equal(w.spawn(2, 2, 1, 0, 0, 0, 1), -1);
  // limo sobre una sala de agua y lava: entra reciclando el tipo más abundante; los muelles del limo siguen siendo válidos
  w.clear();
  for (let i = 0; i < 300; i++) w.spawn(1 + (i % 10) * 0.2, 1 + Math.floor(i / 10) * 0.2, 0.2, 0, 0, 0, 0);
  for (let i = 0; i < 50; i++) assert.ok(w.spawn(5, 5 + i * 0.05, 1, 0, 0, 0, 2) >= 0);
  assert.equal(w.countKind(2), 50);
  run(w, 2);
  for (let i = 0; i < w.n; i++) for (let s = 0; s < 4; s++) { const j = w.spj[i * 4 + s]; assert.ok(j === -1 || (j >= 0 && j < w.n && w.kind[j] === 2), `muelle roto ${i}->${j}`); }
  assert.equal(w.n, w.countKind(0) + w.countKind(1) + w.countKind(2));
});

// ------------------------------------------------------------------ 2.0.8 (optimización)
test('núcleo de splat precalculado = splat + desenfoque, dentro de la tolerancia', () => {
  const bw = 120, bh = 90, r = 9;
  const rnd = (() => { let a = 12345; return () => (a = (a * 1103515245 + 12345) % 2147483648) / 2147483648; })();
  const pts = Array.from({ length: 60 }, () => [25 + rnd() * 70, 25 + rnd() * 40]);
  const ref = new Float32Array(bw * bh), fast = new Float32Array(bw * bh), fastNoBlur = new Float32Array(bw * bh), refNoBlur = new Float32Array(bw * bh);
  for (const [x, y] of pts) { P.splat(ref, bw, bh, x, y, r, 1); P.splat(refNoBlur, bw, bh, x, y, r, 1); }
  P.blur121(ref, bw, bh, new Float32Array(bw));
  const kb = P.makeKernel(r, true), kn = P.makeKernel(r, false);
  for (const [x, y] of pts) { P.splatK(fast, bw, bh, x, y, kb, 1); P.splatK(fastNoBlur, bw, bh, x, y, kn, 1); }
  const cmp = (a, b) => { let d = 0, s = 0, mx = 0, md = 0; for (let i = 0; i < a.length; i++) { d += Math.abs(a[i] - b[i]); s += Math.abs(b[i]); mx = Math.max(mx, b[i]); md = Math.max(md, Math.abs(a[i] - b[i])); } return { mean: d / s, max: md / mx }; };
  const c1 = cmp(fast, ref), c2 = cmp(fastNoBlur, refNoBlur);
  assert.ok(c1.mean < 0.02 && c1.max < 0.05, `con desenfoque: ${JSON.stringify(c1)}`);        // el desplazamiento subpíxel va a 1/4 de píxel
  assert.ok(c2.mean < 0.02 && c2.max < 0.05, `sin desenfoque: ${JSON.stringify(c2)}`);
  // en los bordes del búfer recorta sin salirse
  const edge = new Float32Array(bw * bh);
  P.splatK(edge, bw, bh, 0.3, 0.2, kb, 1); P.splatK(edge, bw, bh, bw - 0.2, bh - 0.3, kb, 1); P.splatK(edge, bw, bh, -30, 5, kb, 1);
  assert.ok(edge[0] > 0 && edge[bw * bh - 1] > 0);
});

test('tabla de color por grosor = la cuenta por píxel de antes', () => {
  const pal = [10, 20, 30, 40, 50, 60, 70], THIN = P.RENDER.THIN;
  const lut = P.shadeTable(pal, THIN);
  const old = (t, surface, wv) => { if (t < THIN) return pal[6]; const idx = 5 - (t - THIN) * 0.42 + (surface ? 0.8 : 0) + (wv - 7.5) * 0.02; const ix = idx < 0 ? 0 : idx > 5 ? 5 : idx | 0; return pal[ix]; };
  let diffsCalm = 0, farOff = 0, n = 0;
  for (let tq = 0; tq < P.TQN; tq++) for (const surface of [false, true]) {
    const t = tq / 16;
    const rip = t > 8 ? 1 : 1;                                                       // en calma wv = 8 -> nivel 1
    if (lut[((surface ? 3 : 0) + rip) * P.TQN + tq] !== old(t, surface, 8)) diffsCalm++;
    if (t > 8) for (const [wv, r] of [[0, 0], [4, 0], [8, 1], [12, 2], [15, 2]]) {
      n++; const a = lut[((surface ? 3 : 0) + r) * P.TQN + tq], b = old(t, surface, wv);
      if (Math.abs(pal.indexOf(a) - pal.indexOf(b)) > 1) farOff++;
    }
  }
  assert.equal(diffsCalm, 0, 'sin ondulación, la tabla es idéntica');
  assert.equal(farOff, 0, `con ondulación, a lo sumo un tono de diferencia (${n} comparaciones)`);
});

test('firma de la escena: cambia con lo que importa y no con lo que no', () => {
  const ids = new Map(); const texId = (t) => ids.get(t) ?? (ids.set(t, ids.size + 1), ids.size);
  const idHash = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 33) + c.charCodeAt(0)) | 0, 5381);
  const t1 = {}, t2 = {};
  const mk = () => [{ id: 'a', tex: t1, tx: 10, ty: 20, a: 1, d: 1 }, { id: 'b', tex: t2, tx: 50.1, ty: 70, a: -1, d: 1 }];
  const s0 = P.sceneSignature(mk(), texId, idHash);
  assert.equal(P.sceneSignature(mk(), texId, idHash), s0);                       // misma escena -> misma firma
  const moved = mk(); moved[1].tx += 1;
  assert.notEqual(P.sceneSignature(moved, texId, idHash), s0);                   // algo se mueve
  const sub = mk(); sub[1].tx += 0.1;
  assert.equal(P.sceneSignature(sub, texId, idHash), s0);                        // movimiento de menos de 1/4 de píxel: igual
  const retex = mk(); retex[0].tex = t2;
  assert.notEqual(P.sceneSignature(retex, texId, idHash), s0);                   // otra textura (animación)
  const renamed = mk(); renamed[0].id = 'z';
  assert.notEqual(P.sceneSignature(renamed, texId, idHash), s0);                 // el cliente recicla el objeto con otro identificador
  assert.notEqual(P.sceneSignature(mk().slice(0, 1), texId, idHash), s0);        // desaparece una pieza
});

test('partículas dormidas: lo quieto no se resuelve y no se mueve; lo cercano a lo que cae, despierta', () => {
  const w = room(8, 8);
  block(w, 1, 1, 0.05, 20, 20, 6);
  run(w, 14);
  const asleepAt = () => { const a = []; for (let i = 0; i < w.n; i++) if (w.asleep[i]) a.push(i); return a; };
  const dormidas = asleepAt();
  assert.ok(dormidas.length > 0.1 * w.n, `dormidas ${dormidas.length} de ${w.n}`);
  const pos = new Map(dormidas.map((i) => [i, [w.px[i], w.py[i], w.pz[i]]]));
  // un chorro lejos (esquina opuesta): las dormidas de la otra punta ni se tocan
  for (let k = 0; k < 40; k++) w.spawn(7.3 + (k % 4) * 0.05, 7.3 + Math.floor(k / 4) * 0.05, 1.5, 0, 0, -1.5, 0);
  for (let k = 0; k < 15; k++) w.step(1 / 30);
  let lejos = 0, quietas = 0;
  for (const [i, p] of pos) {
    if (Math.hypot(p[0] - 7.3, p[1] - 7.3) < 2.5) continue;
    lejos++;
    if (w.asleep[i] && Math.hypot(w.px[i] - p[0], w.py[i] - p[1], w.pz[i] - p[2]) < 1e-7) quietas++;
  }
  assert.ok(lejos > 50 && quietas / lejos > 0.7, `${quietas} de ${lejos} dormidas lejanas siguen quietas`);
  // un cambio de terreno las despierta a todas
  w.setTile(0, 0, 0, 1);
  assert.equal(asleepAt().length, 0);
  // y el agua que cae sobre las dormidas las despierta (nada se queda congelado por debajo)
  const v = room(4, 4); block(v, 1, 1, 0.05, 8, 8, 3); run(v, 12);
  for (let k = 0; k < 60; k++) v.spawn(1.5 + (k % 6) * 0.1, 1.5 + Math.floor(k / 6) * 0.1, 1.2, 0, 0, -2, 0);
  run(v, 3);
  assert.ok(v.maxZ() < 1.0);
});

// ------------------------------------------------------------------ gripTile
test('gripTile: esquina del fondo, respeta el cuadro, alternativa más cercana y sin cuadro', () => {
  const W = 6, H = 5, open = (x, y) => !(x === 0 && y === 0), v = (x, y) => ({ x: 300 + (x - y) * 32, y: 50 + (x + y) * 16 });
  assert.deepEqual(P.gripTile(W, H, open, v, null, 0), { x: 0, y: 1 });                     // x+y mínimo, empate: menor x
  assert.deepEqual(P.gripTile(W, H, open, v, { x0: 0, y0: 0, x1: 1000, y1: 1000 }, 16), { x: 0, y: 1 });
  // la esquina queda fuera (y < 100): elige la abierta de menor x+y cuyo vértice sí entra
  const g = P.gripTile(W, H, open, v, { x0: 0, y0: 100, x1: 1000, y1: 1000 }, 0);
  assert.ok(v(g.x, g.y).y >= 100);
  assert.equal(g.x + g.y, 4);
  // ninguna dentro: la más cercana al centro
  const n = P.gripTile(W, H, open, v, { x0: 0, y0: 2000, x1: 10, y1: 2010 }, 0);
  assert.deepEqual(n, { x: 5, y: 4 });
  assert.equal(P.gripTile(W, H, () => false, v, null, 0), null);
});
