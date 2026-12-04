// Lectura de la escena (HabboRoom.objects/object/sprites) con una escena falsa. Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HabboRoom } from 'habbui/client';

function make(specs) {
  const calls = { n: 0 };
  const node = (label, o = {}) => ({
    label, children: [], worldTransform: {}, parent: {}, destroyed: false, visible: true,
    getBounds() { calls.n++; if (o.throws) throw new Error('x'); return o.box ?? { x: 0, y: 0, width: 10, height: 10 }; }, ...o.node,
  });
  const pieces = specs.map((s, i) => {
    const name = 'p' + i;
    return { identifier: s.id, tag: s.tag ?? '', name, _px: node(name, s) };
  });
  const scene = { name: 'canvas_scene', children: pieces, _px: node('canvas_scene') };
  const cbs = new Set();
  const target = { beforeRender(cb) { cbs.add(cb); return () => cbs.delete(cb); } };
  const win = { __habboAirLauncher: { stage: { children: [scene] } } };
  const room = new HabboRoom(win, target);
  return { room, pieces, calls, frame: () => { for (const cb of [...cbs]) cb(); } };
}

test('objects() agrupa por identifier; kind y tags', () => {
  const { room } = make([
    { id: 'a', tag: 'avatar' }, { id: 'a', tag: 'avatar' }, { id: 'a', tag: '' }, { id: 'a', tag: 'shadow' },
    { id: 'r', tag: 'plane_floor' }, { id: 'f', tag: 'chair' },
  ]);
  const o = Object.fromEntries(room.objects().map((v) => [v.id, v]));
  assert.deepEqual(Object.keys(o).sort(), ['a', 'f', 'r']);
  assert.equal(o.a.kind, 'avatar'); assert.deepEqual(o.a.tags, ['avatar', 'shadow']); assert.equal(o.a.sprites.length, 4);
  assert.equal(o.r.kind, 'room');
  assert.equal(o.f.kind, 'object'); assert.deepEqual(o.f.tags, ['chair']);
  room.dispose();
});

test('bounds de un objeto: unión de las piezas visibles con ancho', () => {
  const { room } = make([
    { id: 'a', box: { x: 0, y: 0, width: 10, height: 10 } },
    { id: 'a', box: { x: 20, y: 5, width: 10, height: 10 } },
    { id: 'a', box: { x: 500, y: 500, width: 10, height: 10 }, node: { visible: false } },
    { id: 'a', box: { x: 900, y: 900, width: 0, height: 10 } },
  ]);
  assert.deepEqual({ ...room.object('a').bounds }, { x: 0, y: 0, width: 30, height: 15 });
  room.dispose();
});

test('getBounds es perezoso, se cachea por instancia y se repite en el siguiente fotograma', () => {
  const { room, calls, frame } = make([{ id: 'a' }]);
  room.objects(); room.sprites(); room.object('a');
  assert.equal(calls.n, 0);
  const s = room.sprites()[0];
  s.bounds; s.bounds;
  assert.equal(calls.n, 1);
  frame();
  room.sprites()[0].bounds;
  assert.equal(calls.n, 2);
  room.dispose();
});

test('las piezas destruidas o sin padre no se listan', () => {
  const { room } = make([{ id: 'a' }, { id: 'b', node: { destroyed: true } }, { id: 'c', node: { parent: null } }]);
  assert.deepEqual(room.sprites().map((s) => s.identifier), ['a']);
  room.dispose();
});

test('forma de sprite y vista: bounds en el prototipo, no propio', () => {
  const { room } = make([{ id: 'a', tag: 'avatar' }]);
  const s = room.sprites()[0], v = room.object('a');
  assert.ok('bounds' in s); assert.deepEqual(Object.keys(s), ['flash', 'pixi', 'identifier', 'tag']);
  assert.ok('bounds' in v); assert.deepEqual(Object.keys(v), ['id', 'kind', 'tags', 'sprites']);
  room.dispose();
});

test('si getBounds lanza, la caja es cero', () => {
  const { room } = make([{ id: 'a', throws: true }]);
  assert.deepEqual({ ...room.sprites()[0].bounds }, { x: 0, y: 0, width: 0, height: 0 });
  room.dispose();
});
