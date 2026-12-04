// VERSION sale del package.json del SDK. Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { VERSION } from 'habbui/overlay';
import * as main from 'habbui';

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

test('VERSION es la versión del paquete, también por la entrada principal', () => {
  assert.equal(VERSION, version);
  assert.equal(main.VERSION, version);
});

test('el bundle IIFE lleva la versión y ningún resto del define', () => {
  const js = readFileSync(new URL('../dist/habbui.iife.js', import.meta.url), 'utf8');
  assert.ok(js.includes(JSON.stringify(version)));
  assert.ok(!js.includes('__HABBUI_VERSION__'));
});
