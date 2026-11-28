// node --test examples/modules/mover.test.mjs
// Carga mover.js como lo hace Studio (new Function('Habbui', 'module', 'exports', source)) con un Habbui falso.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./mover.js', import.meta.url)), 'utf8');
let def = null;
const mod = { exports: {} };
new Function('Habbui', 'module', 'exports', `"use strict";\n${source}`)({ modules: { register: (d) => { def = d; } } }, mod, mod.exports);
const P = mod.exports.Pure;

test('el archivo registra un módulo bien formado', () => {
  assert.equal(def.id, 'mover');
  assert.equal(typeof def.setup, 'function');
  assert.ok(def.name && def.description && def.version);
});

test('snap a medias baldosas isométricas', () => {
  assert.deepEqual(P.snapOffset(0, 0), { dx: 0, dy: 0 });
  assert.deepEqual(P.snapOffset(16, 8), { dx: 16, dy: 8 });         // medio paso en x de la sala
  assert.deepEqual(P.snapOffset(-15, 9), { dx: -16, dy: 8 });       // medio paso en y de la sala
  assert.deepEqual(P.snapOffset(33, 15), { dx: 32, dy: 16 });       // una baldosa
  assert.deepEqual(P.snapOffset(3, 1), { dx: 0, dy: 0 });
  const s = P.snapOffset(50, -20);
  assert.deepEqual(P.snapOffset(s.dx, s.dy), s);                    // idempotente
});

const box = (x, y, w, h) => ({ x, y, width: w, height: h });
test('hit-test: el último en orden de escena gana, sin suelo ni piezas ocultas', () => {
  const sprites = [
    { identifier: 'floor', tag: 'plane.floor@1', bounds: box(0, 0, 500, 500), visible: true },
    { identifier: '1', tag: '', bounds: box(10, 10, 100, 100), visible: true },
    { identifier: '2', tag: 'avatar', bounds: box(50, 50, 100, 100), visible: true },
    { identifier: '3', tag: '', bounds: box(60, 60, 20, 20), visible: false },
  ];
  assert.equal(P.pickTop(sprites, 70, 70), '2');      // 3 oculto; 2 está delante de 1
  assert.equal(P.pickTop(sprites, 20, 20), '1');
  assert.equal(P.pickTop(sprites, 300, 300), null);   // solo suelo
  assert.equal(P.pickTop([], 0, 0), null);
});

test('firma de sala: no depende del orden y cambia con los ids', () => {
  assert.equal(P.roomSignature(['3', '10', '2']), P.roomSignature(['10', '2', '3']));
  assert.notEqual(P.roomSignature(['1', '2']), P.roomSignature(['1', '3']));
  assert.match(P.roomSignature(['1', '2']), /^2:/);
});

test('almacenamiento: formato, ida y vuelta y limpieza', () => {
  let store = P.storeRoom(null, 'a', { 5: { dx: 16, dy: 8 }, 6: { dx: 0, dy: 0 } });
  assert.deepEqual(store, { v: 1, rooms: { a: { 5: [16, 8] } } });
  store = P.storeRoom(store, 'b', { 7: { dx: -1, dy: 2 } });
  assert.deepEqual(P.loadRoom(store, 'a'), { 5: { dx: 16, dy: 8 } });
  assert.deepEqual(P.loadRoom(store, 'zzz'), {});
  store = P.storeRoom(store, 'a', {});
  assert.deepEqual(Object.keys(store.rooms), ['b']);
  assert.deepEqual(P.parseStore('basura'), { v: 1, rooms: {} });
  assert.deepEqual(P.parseStore({ v: 1, rooms: { a: { 1: [1, 'x'], 2: [3, 4] }, b: 5 } }), { v: 1, rooms: { a: { 2: [3, 4] } } });
});

test('solape de ids', () => {
  assert.equal(P.overlap(['1', '2', '3', '4'], ['1', '2', '9']), 0.5);
  assert.equal(P.overlap([], ['1']), 0);
});
