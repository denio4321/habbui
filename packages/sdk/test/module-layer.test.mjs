// Capa Pixi de un módulo (ctx.ui.layer). Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Container } from 'pixi.js';
import { createModuleLayer } from 'habbui/modules/core';

const mk = () => { const shared = new Container(); return { shared, make: (l) => createModuleLayer(() => shared, Container, l) }; };

test('la capa es hija de la compartida; dos capas mantienen el orden de creación', () => {
  const { shared, make } = mk(); const a = make('a'), b = make('b');
  assert.equal(a.container.parent, shared);
  assert.deepEqual(shared.children.map((c) => c.label), ['a', 'b']);
  assert.equal(a.container.eventMode, 'passive');
});

test('raise sube la capa una vez; el segundo raise no toca la escena', () => {
  const { shared, make } = mk(); const a = make('a'); make('b');
  a.raise(); assert.deepEqual(shared.children.map((c) => c.label), ['b', 'a']);
  let n = 0; const add = shared.addChild.bind(shared); shared.addChild = (...x) => { n++; return add(...x); };
  a.raise(); assert.equal(n, 0);
});

test('destroy libera el contenedor y sus hijos; es idempotente y raise después no hace nada', () => {
  const { shared, make } = mk(); const a = make('a'); const kid = new Container(); a.container.addChild(kid);
  a.destroy(); assert.ok(a.container.destroyed && kid.destroyed); assert.equal(shared.children.length, 0);
  assert.doesNotThrow(() => { a.destroy(); a.raise(); });
  assert.equal(shared.children.length, 0);
});
