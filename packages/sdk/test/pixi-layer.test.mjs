// PixiLayer: las capas que se mantienen encima no se pelean. Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Container } from 'pixi.js';
import { PixiLayer } from 'habbui/overlay';

function setup() {
  const stage = new Container(); stage.enableRenderGroup();
  const cbs = new Set();
  const target = { stage, containerClass: () => Container, beforeRender(cb) { cbs.add(cb); return () => cbs.delete(cb); } };
  const frame = () => { for (const cb of [...cbs]) cb(); };
  const dirty = (n = 5) => { let d = 0; for (let i = 0; i < n; i++) { stage.renderGroup.structureDidChange = false; frame(); if (stage.renderGroup.structureDidChange) d++; } return d; };
  const order = () => stage.children.map((c) => c.label);
  return { stage, target, frame, dirty, order };
}

test('una capa: no toca la escena en cada fotograma', () => {
  const s = setup(); new PixiLayer(s.target, { label: 'A' });
  assert.equal(s.dirty(), 0);
});

test('dos capas: no se pelean', () => {
  const s = setup(); new PixiLayer(s.target, { label: 'A' }); new PixiLayer(s.target, { label: 'B' });
  s.frame();
  assert.equal(s.dirty(), 0); assert.deepEqual(s.order(), ['A', 'B']);
});

test('la app añade algo encima: las capas suben una vez', () => {
  const s = setup(); new PixiLayer(s.target, { label: 'A' }); new PixiLayer(s.target, { label: 'B' });
  const x = new Container(); x.label = 'X'; s.stage.addChild(x);
  s.stage.renderGroup.structureDidChange = false; s.frame();
  assert.equal(s.stage.renderGroup.structureDidChange, true);
  assert.deepEqual(s.order(), ['X', 'A', 'B']);
  assert.equal(s.dirty(), 0);
});

test('keepOnTop false: se queda donde está, pero se reañade si la quitan', () => {
  const s = setup(); const l = new PixiLayer(s.target, { label: 'A', keepOnTop: false });
  const x = new Container(); x.label = 'X'; s.stage.addChild(x);
  assert.equal(s.dirty(), 0); assert.deepEqual(s.order(), ['A', 'X']);
  s.stage.removeChild(l.container); s.frame();
  assert.equal(l.container.parent, s.stage);
});

test('destroy: la otra capa sigue última y limpia', () => {
  const s = setup(); const a = new PixiLayer(s.target, { label: 'A' }); const b = new PixiLayer(s.target, { label: 'B' });
  b.destroy();
  assert.equal(s.dirty(), 0); assert.deepEqual(s.order(), ['A']);
  a.destroy(); assert.equal(s.stage.children.length, 0);
});
