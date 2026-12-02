// Importar el SDK no envuelve ningún builtin: solo early.js / installEarlyCapture() pone el toque.
// Archivo aparte: node --test lanza cada archivo en su propio proceso, sin el toque de capture.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('importar habbui/client no toca Object.defineProperty', async () => {
  const native = Object.defineProperty;
  await import('habbui/client');
  assert.equal(Object.defineProperty, native);
  assert.equal(globalThis[Symbol.for('habbui.defineTap')], undefined);
});
