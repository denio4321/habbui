// Partes puras de transformObject. Se importan desde el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tilesToPx, offsetPx, mergeTransform, scaleAround, globalToLocalDelta, isIdentity, FrameUndo } from 'habbui/client';

test('baldosas a píxeles con zoom 1', () => {
  assert.deepEqual(tilesToPx({ x: 1 }), { x: 32, y: 16 });
  assert.deepEqual(tilesToPx({ y: 1 }), { x: -32, y: 16 });
  assert.deepEqual(tilesToPx({ x: 1, y: 1 }), { x: 0, y: 32 });
  assert.deepEqual(tilesToPx({ z: 1 }), { x: 0, y: -32 });
});

test('desplazamiento total con zoom 1 y 0.5', () => {
  const t = { dx: 10, dy: 4, tiles: { x: 2, y: 1, z: 1 } };
  assert.deepEqual(offsetPx(t, 1), { x: 10 + 32, y: 4 + 48 - 32 });
  assert.deepEqual(offsetPx(t, 0.5), { x: 21, y: 10 });
});

test('mezcla sin mutar y mezcla tiles por eje', () => {
  const a = { dx: 1, tiles: { x: 1, y: 2 } };
  const m = mergeTransform(a, { dy: 5, tiles: { y: 0, z: 1 } });
  assert.deepEqual(m, { dx: 1, dy: 5, tiles: { x: 1, y: 0, z: 1 } });
  assert.deepEqual(a, { dx: 1, tiles: { x: 1, y: 2 } });
  assert.deepEqual(mergeTransform(m, { dx: undefined, tiles: undefined }), { dy: 5 });
});

test('escala alrededor de un punto', () => {
  assert.deepEqual(scaleAround({ x: 10, y: 20 }, { x: 0, y: 20 }, 2), { x: 20, y: 20 });
  assert.deepEqual(scaleAround({ x: 4, y: 4 }, { x: 4, y: 4 }, 3), { x: 4, y: 4 });
  assert.deepEqual(scaleAround({ x: 10, y: 0 }, { x: 5, y: 10 }, 0.5), { x: 7.5, y: 5 });
});

test('vector global a local con padre escalado', () => {
  assert.deepEqual(globalToLocalDelta({ a: 2, b: 0, c: 0, d: 2 }, 10, 6), { x: 5, y: 3 });
  assert.deepEqual(globalToLocalDelta({ a: 0, b: 0, c: 0, d: 0 }, 10, 6), { x: 10, y: 6 });
});

test('identidad', () => {
  assert.equal(isIdentity({}), true);
  assert.equal(isIdentity({ alpha: 1, scale: 1, tiles: { x: 0 } }), true);
  assert.equal(isIdentity({ dx: 1 }), false);
  assert.equal(isIdentity({ hidden: true }), false);
});

const fake = (o = {}) => ({ scale: { x: 1, y: 1 }, alpha: 1, renderable: true, destroyed: false, ...o });
// Un "fotograma": deshacer lo anterior y aplicar de nuevo (como hace HabboRoom).
const frame = (u, px, t) => { u.undo(); if (t.scale) u.scale(px, t.scale); if (t.alpha !== undefined) u.alpha(px, t.alpha); if (t.hidden) u.hide(px); };

test('escala y alpha absolutos: 100 fotogramas no se acumulan', () => {
  const u = new FrameUndo(), px = fake({ scale: { x: 2, y: 3 }, alpha: 0.8 });
  for (let i = 0; i < 100; i++) frame(u, px, { scale: 1.5, alpha: 0.5 });
  assert.equal(px.scale.x, 3); assert.equal(px.scale.y, 4.5); assert.equal(px.alpha, 0.4);
  u.undo();
  assert.equal(px.scale.x, 2); assert.equal(px.scale.y, 3); assert.equal(px.alpha, 0.8);
});

test('hidden se restaura', () => {
  const u = new FrameUndo(), px = fake();
  frame(u, px, { hidden: true });
  assert.equal(px.renderable, false);
  u.undo();
  assert.equal(px.renderable, true);
});

test('un sprite reescrito por el cliente no se toca al deshacer', () => {
  const u = new FrameUndo(), px = fake();
  frame(u, px, { scale: 1.5, alpha: 0.5, hidden: true });
  px.scale.x = 7; px.scale.y = 7; px.alpha = 0.9; px.renderable = true;   // el cliente reutiliza el nodo
  u.undo();
  assert.equal(px.scale.x, 7); assert.equal(px.scale.y, 7); assert.equal(px.alpha, 0.9); assert.equal(px.renderable, true);
});
