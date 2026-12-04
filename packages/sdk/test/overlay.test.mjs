// Overlays con draw: modos de redibujado y liberación de gráficos. Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Container, Graphics, GraphicsContext } from 'pixi.js';
import { OverlayImpl } from 'habbui/client';
import { destroyTree } from 'habbui/overlay';

function setup(opts = {}, drawFn) {
  const t = { bounds: { x: 10, y: 20, width: 30, height: 40 } };
  const room = { target: { containerClass: () => Container, classes: () => ({ Container, Graphics }) }, _forget() {}, _resolver: (x) => () => x };
  const layer = new Container();
  const calls = [];
  const draw = drawFn ? (ctx) => { calls.push(ctx); drawFn(ctx); } : (ctx) => { calls.push(ctx); };
  const o = new OverlayImpl(room, () => t, { draw }, opts);
  const f = { layer, scale: { x: 1, y: 1 }, zoom: 1 };
  return { t, o, f, calls, update: () => o.update(f) };
}

test('por defecto dibuja una vez y redibuja al cambiar el tamaño', () => {
  const { t, calls, update } = setup();
  update(); assert.equal(calls.length, 1);
  update(); assert.equal(calls.length, 1);
  t.bounds.width = 50; update(); assert.equal(calls.length, 2);
  t.bounds.height = 60; update(); assert.equal(calls.length, 3);
  assert.equal(calls[2].width, 50); assert.equal(calls[2].height, 60);
});

test("redraw 'manual': no redibuja por tamaño, sigue la posición, redraw() y follow() sí", () => {
  const { t, o, calls, update } = setup({ redraw: 'manual' });
  update(); assert.equal(calls.length, 1);
  t.bounds.width = 99; t.bounds.height = 99; t.bounds.x = 100; update();
  assert.equal(calls.length, 1);
  assert.equal(o.container.position.x, 100);
  o.redraw(); update(); assert.equal(calls.length, 2);
  assert.equal(calls[1].width, 99);
  update(); assert.equal(calls.length, 2);
  o.follow(t); update(); assert.equal(calls.length, 3);
});

test("redraw 'frame': dibuja en cada actualización", () => {
  const { calls, update } = setup({ redraw: 'frame' });
  update(); update(); update();
  assert.equal(calls.length, 3);
});

test('al redibujar y destruir se libera lo propio y se respeta el contexto compartido', () => {
  const shared = new GraphicsContext().rect(0, 0, 5, 5).fill(0xffffff);
  const made = [], ctxs = [];
  const { o, update, t } = setup({}, (ctx) => {
    const own = new Graphics().rect(0, 0, 4, 4).fill(0xff0000);
    const sh = new Graphics(shared);
    made.push(own, sh); ctxs.push(own.context);
    ctx.container.addChild(own, sh);
  });
  update();
  t.bounds.width = 77; update();
  assert.equal(made.length, 4);
  assert.ok(made[0].destroyed && made[1].destroyed);
  assert.equal(ctxs[0].instructions, null);
  assert.ok(Array.isArray(shared.instructions));
  const own2 = made[2].context;
  o.destroy();
  assert.ok(made[2].destroyed && made[3].destroyed);
  assert.equal(own2.instructions, null);
  assert.ok(Array.isArray(shared.instructions));
});

test('destroyTree recorre un árbol anidado', () => {
  const shared = new GraphicsContext().rect(0, 0, 5, 5).fill(0xffffff);
  const root = new Container(), mid = new Container();
  const own = new Graphics().rect(0, 0, 4, 4).fill(0xff0000), sh = new Graphics(shared);
  mid.addChild(own, sh); root.addChild(mid);
  const ownCtx = own.context;
  destroyTree(root);
  for (const n of [root, mid, own, sh]) assert.ok(n.destroyed);
  assert.equal(ownCtx.instructions, null);
  assert.ok(Array.isArray(shared.instructions));
});
