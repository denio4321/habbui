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
  const wet = { x: 400, y: 100, width: 300, height: 200 };
  const b = (x, y, w, h) => ({ x, y, width: w, height: h });
  const foot = P.project(g, 4, 4, 0);
  const upperAlone = b(foot.x - 20, foot.y - 220, 40, 40);
  assert.equal(P.isWallSprite(upperAlone, g), true, 'la pieza suelta engaña');
  const armario = P.groupByObject([
    { id: 'a', tag: '', bounds: b(foot.x - 20, foot.y - 80, 40, 80) }, { id: 'a', tag: '', bounds: upperAlone },
  ])[0];
  assert.equal(P.isWallSprite(armario.bounds, g), false);
  assert.equal(P.wantsObject(armario, wet, g), true);
  const w0 = P.project(g, 3, 0, 2);
  const cuadro = P.groupByObject([{ id: 'c', tag: '', bounds: b(w0.x - 10, w0.y - 20, 20, 20) }])[0];
  assert.equal(P.wantsObject(cuadro, { x: w0.x - 50, y: w0.y - 50, width: 100, height: 100 }, g), false);
  assert.equal(P.wantsObject(P.groupByObject([{ id: 'z', tag: '', bounds: b(0, 0, 30, 30) }])[0], wet, g), false);
  assert.equal(P.wantsObject(armario, { x: 0, y: 0, width: 0, height: 0 }, g), false);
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
