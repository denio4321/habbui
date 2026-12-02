// Captura temprana (define-tap). Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installEarlyCapture, clientRootOf } from 'habbui/early';

const REG = Symbol.for('habbui.registry');
installEarlyCapture();

test('HabboAir: initialize sigue devolviendo su valor y se captura la raíz', () => {
  const rne = Object.defineProperty;
  const n = (a, e) => rne(a, 'name', { value: e, configurable: true });
  class HabboAir { static { n(this, 'HabboAir'); } initialize(x) { return 42; } }
  const inst = new HabboAir();
  assert.equal(inst.initialize(1), 42);
  assert.equal(clientRootOf(globalThis), inst);
});

test('una app Pixi falsa se registra al definirse ticker', () => {
  const app = { stage: {}, renderer: { render() {}, runners: {}, canvas: null } };
  Object.defineProperty(app, 'ticker', { configurable: true, get() {} });
  assert.ok(globalThis[REG].apps.has(app));
});

test('_Application.render registra la instancia y conserva el retorno', () => {
  const rne = Object.defineProperty;
  class _App { render(a) { return a + 1; } }
  rne(_App, 'name', { value: '_Application', configurable: true });
  const app = new _App();
  app.stage = {}; app.renderer = { render() {}, runners: {}, canvas: null };
  assert.equal(app.render(1), 2);
  assert.ok(globalThis[REG].apps.has(app));
});

test('defineProperty conserva su comportamiento nativo', () => {
  assert.throws(() => Object.defineProperty(1, 'x', {}), TypeError);
  const o = {};
  assert.equal(Object.defineProperty(o, 'x', { value: 1 }), o);
  assert.equal(Object.defineProperty.name, 'defineProperty');
  assert.equal(Object.defineProperty.length, 3);
});

test('instalar dos veces no envuelve de nuevo', () => {
  const f = Object.defineProperty;
  installEarlyCapture();
  assert.equal(Object.defineProperty, f);
});
