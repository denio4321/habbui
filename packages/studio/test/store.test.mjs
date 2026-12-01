// Reglas puras del almacenamiento por módulo: remitente, forma del mensaje, límites y migración.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load.mjs';

const P = await loadTs('lib/policy.ts');
const PAGE = { url: 'https://www.habbo.es/client/x', origin: 'https://www.habbo.es', tab: { id: 1 } };

test('isHabboPageSender: solo páginas https de Habbo con pestaña y sin id de extensión', () => {
  assert.equal(P.isHabboPageSender(PAGE), true);
  assert.equal(P.isHabboPageSender({ ...PAGE, id: 'ext' }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, tab: undefined }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, tab: {} }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, origin: 'https://evil.example' }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, url: 'https://evil.example/' }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, origin: 'http://www.habbo.es' }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, origin: undefined }), false);
  assert.equal(P.isHabboPageSender({ ...PAGE, url: 'https://www.habbo.es.evil.example/' }), false);
  assert.equal(P.isHabboPageSender(undefined), false);
});

test('parseStoreMessage: fija la forma y lanza forbidden si no cuadra', () => {
  const base = { type: 'habbui:store', id: 'm', cap: 'c' };
  const ok = (m) => P.parseStoreMessage({ ...base, ...m });
  assert.deepEqual(ok({ op: 'write', args: [{ a: '1', b: null }] }), { op: 'write', id: 'm', cap: 'c', entries: { a: '1', b: null } });
  assert.deepEqual(ok({ op: 'load', args: [{}] }), { op: 'load', id: 'm', cap: 'c', legacy: undefined });
  assert.deepEqual(ok({ op: 'load', args: [{ legacy: { a: '1' } }] }).legacy, { a: '1' });
  assert.equal(ok({ op: 'load', args: [] }).legacy, undefined);
  const bad = [
    { op: 'borrar', args: [] }, { op: 'load', args: {} }, { op: 'load', id: '', args: [] }, { op: 'load', cap: 1, args: [] },
    { type: 'otro', op: 'load', args: [] }, { op: 'write', args: [] }, { op: 'write', args: [[]] },
    { op: 'write', args: [{ a: 1 }] }, { op: 'write', args: [{ a: {} }] },
    { op: 'load', args: [{ legacy: { a: 1 } }] }, { op: 'load', args: [{ legacy: [] }] },
  ];
  for (const b of bad) assert.throws(() => ok(b), /forbidden/, JSON.stringify(b));
  for (const b of [null, 'x', 5]) assert.throws(() => P.parseStoreMessage(b), /forbidden/);
});

test('capEquals: iguales solo si son cadenas idénticas', () => {
  assert.equal(P.capEquals('abc', 'abc'), true);
  assert.equal(P.capEquals('abc', 'abd'), false);
  assert.equal(P.capEquals('abc', 'ab'), false);
  assert.equal(P.capEquals(undefined, 'abc'), false);
  assert.equal(P.capEquals('abc', 5), false);
});

test('applyStoreWrite: límites, null borra y es atómico', () => {
  const cur = { a: '1' };
  assert.deepEqual(P.applyStoreWrite(cur, { b: '2', a: null }).next, { b: '2' });
  assert.deepEqual(cur, { a: '1' }, 'no muta lo recibido');
  assert.throws(() => P.applyStoreWrite(cur, { ok: '1', ['k'.repeat(129)]: '1' }), /quota/);
  assert.throws(() => P.applyStoreWrite(cur, { v: 'x'.repeat(64 * 1024 + 1) }), /quota/);
  assert.doesNotThrow(() => P.applyStoreWrite(cur, { ['k'.repeat(128)]: 'x'.repeat(64 * 1024) }));
  const full = Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`k${i}`, '1']));
  assert.throws(() => P.applyStoreWrite(full, { nuevo: '1' }), /quota/);
  assert.equal(Object.keys(P.applyStoreWrite(full, { k0: null, nuevo: '1' }).next).length, 512);
  const chunk = 'x'.repeat(64 * 1024);
  const sixteen = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`c${i}`, chunk]));
  assert.throws(() => P.applyStoreWrite({}, sixteen), /quota/);
  assert.doesNotThrow(() => P.applyStoreWrite({}, Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`c${i}`, chunk]))));
});

test('mergeLegacy: gana lo guardado, accepted incluye lo ya presente y lo que no cabe se salta', () => {
  const r = P.mergeLegacy({ a: '"guardado"' }, { a: '"viejo"', b: '2', ['k'.repeat(129)]: '1', big: 'x'.repeat(64 * 1024 + 1) });
  assert.deepEqual(r.next, { a: '"guardado"', b: '2' });
  assert.deepEqual([...r.accepted].sort(), ['a', 'b']);
  assert.deepEqual(P.mergeLegacy(r.next, { a: '"viejo"', b: '2' }), { next: r.next, accepted: ['a', 'b'] });
  const chunk = 'x'.repeat(64 * 1024);
  const cur = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`c${i}`, chunk]));
  assert.deepEqual(P.mergeLegacy(cur, { z1: chunk, z2: '1' }).accepted, ['z2'], 'el total por módulo manda');
  const full = Object.fromEntries(Array.from({ length: 512 }, (_, i) => [`k${i}`, '1']));
  assert.deepEqual(P.mergeLegacy(full, { nuevo: '1' }).accepted, []);
});
