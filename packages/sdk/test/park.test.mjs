import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findParkPoint } from 'habbui/overlay';

const rect = { left: 0, top: 0, width: 1200, height: 800 };
const base = { rect, toGlobal: (x, y) => ({ x, y }), roomBoxes: [] };

test('sin covered solo valen los puntos que prefer acepta', () => {
  assert.equal(findParkPoint(base), null);
  assert.equal(findParkPoint(base, () => false), null);
  const p = findParkPoint(base, (x, y) => x > 1000 && y > 700);
  assert.ok(p.clientX > 1000 && p.clientY > 700);
});

test('orden: preferidos, luego bordes, luego el resto', () => {
  const asked = [];
  const p = findParkPoint({ ...base, covered: (g) => { asked.push(g); return true; } }, (x) => x > 1100);
  assert.equal(p, null);
  assert.ok(asked.slice(0, 8).every((g) => g.x > 1100));
  const q = findParkPoint({ ...base, covered: () => false });
  assert.deepEqual(q, { clientX: 4, clientY: 200 });   // sin preferidos: el primer borde
});

test('rechaza por cajas de la sala (con margen de 2 px) y por covered', () => {
  const edge = { x: 0, y: 150, width: 6, height: 100 };   // cubre el borde izquierdo al 25%
  const p = findParkPoint({ ...base, roomBoxes: [edge], covered: () => false });
  assert.deepEqual(p, { clientX: 1196, clientY: 200 });
  const near = findParkPoint({ ...base, roomBoxes: [{ x: 0, y: 150, width: 1, height: 100 }], covered: () => false });
  assert.deepEqual(near, { clientX: 4, clientY: 200 });   // el margen llega a x=3: el 4 queda fuera
});

test('covered se llama como mucho 8 veces', () => {
  let n = 0;
  assert.equal(findParkPoint({ ...base, covered: () => { n++; return true; } }), null);
  assert.equal(n, 8);
});

test('null con un canvas sin tamaño', () => {
  assert.equal(findParkPoint({ ...base, rect: { left: 0, top: 0, width: 0, height: 0 }, covered: () => false }, () => true), null);
});
