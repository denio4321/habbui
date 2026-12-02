// habbui build / habbui check. Se importan desde el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildModule, BuildError } from 'habbui/build';
import { checkModule, hasBlocking } from 'habbui/modules/check';
import { peekModule, peekNetwork } from 'habbui/modules/peek';

const here = fileURLToPath(new URL('.', import.meta.url));
const fx = (p) => join(here, 'fixtures', p);
const repo = join(here, '..', '..', '..');
const blocking = (f) => f.filter((x) => x.severity === 'block');
const codes = (src) => checkModule(src).map((f) => f.code);

/** Ejecuta el archivo como lo hace Studio y devuelve lo que registró. */
function runLikeStudio(code, extra = {}) {
  const defs = [];
  const shim = { HDirection: { TOSERVER: 1 }, HPacket: class {}, ...extra, modules: { register: (d) => defs.push(d) } };
  const run = new Function('Habbui', 'module', 'exports', '"use strict";\n' + code);
  const module = { exports: {} };
  run(shim, module, module.exports);
  return defs;
}

const built = await buildModule({ entry: 'src/index.ts', cwd: fx('modulo') });

test('la salida no lleva import/export de nivel superior y termina registrando', () => {
  const { code } = built;
  assert.doesNotMatch(code, /^(import|export)\b/m);
  assert.match(code, /^const \{ HDirection, HPacket \} = Habbui;$/m);
  assert.doesNotMatch(code, /import_habbui/);
  assert.match(code.trimEnd(), /\nHabbui\.modules\.register\(\{\n  id: "mi-modulo",\n  name: "Mi módulo",[\s\S]*\n\}\);$/);
  assert.doesNotMatch(code, /index_default/);
  assert.ok(code.endsWith('\n') && !code.includes('\r') && code.charCodeAt(0) !== 0xFEFF);
});

test('la cabecera gana a los literales de los ayudantes y network se lee', () => {
  assert.deepEqual(peekModule(built.code), { id: 'mi-modulo', name: 'Mi módulo', version: '1.2.3' });
  assert.deepEqual(peekNetwork(built.code), { hosts: ['api.example.com'] });
  assert.match(built.code, /id: "otro"/);
  assert.equal(built.code.match(/network\s*:/g).length, 1);
});

test('pasa check sin bloqueos, sin líneas largas y sin escapar el texto no ASCII', () => {
  assert.deepEqual(blocking(built.findings), []);
  assert.deepEqual(blocking(checkModule(built.code)), []);
  assert.ok(built.code.split('\n').every((l) => l.length <= 1000));
  assert.ok(built.code.includes('señal ñ'));
  assert.doesNotMatch(built.code, /\\u00/);
});

test('se ejecuta como en Studio y registra una definición cuyo setup usa el ayudante', () => {
  const defs = runLikeStudio(built.code);
  assert.equal(defs.length, 1);
  assert.equal(defs[0].id, 'mi-modulo');
  const logs = [];
  defs[0].setup({ log: (...a) => logs.push(a) });
  assert.deepEqual(logs, [['señal ñ', { id: 'otro', name: 'Otro nombre', version: '9.9.9' }, 5, 'object', 'function']]);
});

test('si la definición se usa en otro sitio o hay una plantilla con "};", no se rompe nada', async () => {
  const a = await buildModule({ entry: 'ref-extra.ts', cwd: fx('malos') });
  assert.match(a.code.trimEnd(), /\nHabbui\.modules\.register\(def\);$/);
  const da = runLikeStudio(a.code);
  assert.equal(da.length, 1);
  const logs = [];
  da[0].setup({ log: (x) => logs.push(x) });
  assert.deepEqual(logs, ['ref']);
  const b = await buildModule({ entry: 'plantilla.ts', cwd: fx('malos') });
  assert.deepEqual(blocking(b.findings), []);
  const db = runLikeStudio(b.code);
  assert.equal(db.length, 1);
  const out = [];
  db[0].setup({ log: (x) => out.push(x) });
  assert.deepEqual(out, ['\n};\n']);
});

test('estilo clásico: la entrada llama a modules.register y se reparte en dos archivos', async () => {
  const r = await buildModule({ entry: 'index.ts', cwd: fx('clasico') });
  assert.deepEqual(blocking(r.findings), []);
  assert.doesNotMatch(r.code, /^(import|export)\b/m);
  const defs = runLikeStudio(r.code);
  assert.equal(defs.length, 1);
  const logs = [];
  defs[0].setup({ log: (x) => logs.push(x) });
  assert.deepEqual(logs, ['hola']);
});

test('errores: id que no es literal, paquete desconocido y un segundo network', async () => {
  await assert.rejects(buildModule({ entry: 'id-no-literal.ts', cwd: fx('malos') }), (e) => e instanceof BuildError && /«id».*literal/.test(e.message));
  await assert.rejects(buildModule({ entry: 'paquete.ts', cwd: fx('malos') }), (e) => e instanceof BuildError && /paquete-que-no-existe-habbui/.test(e.message));
  const r = await buildModule({ entry: 'dos-network.ts', cwd: fx('malos') });
  const net = r.findings.find((f) => f.code === 'network');
  assert.ok(net && net.severity === 'block' && net.line > 0, 'el segundo network: [ bloquea y señala su línea');
});

test('check marca lo que el Market bloquea', () => {
  const ok = "Habbui.modules.register({ id: 'a', name: 'A', version: '1.0.0', setup() {} });\n";
  assert.deepEqual(codes(ok), []);
  assert.ok(codes(ok.replace('setup() {}', 'setup() { eval("1"); }')).includes('eval'));
  assert.ok(codes(ok.replace('setup() {}', 'setup() { new Function("return 1"); }')).includes('function-ctor'));
  assert.ok(codes(ok.replace('setup() {}', 'setup() { setTimeout("x()", 1); }')).includes('timer-string'));
  assert.ok(codes(ok + '// ' + 'x'.repeat(1001) + '\n').includes('long-line'));
  assert.ok(codes('import { a } from "habbui";\n' + ok).includes('module-syntax'));
  assert.ok(codes(ok + 'export default 1;\n').includes('module-syntax'));
  assert.ok(codes(ok.replace('setup() {}', `setup() { return "${'\\x41'.repeat(20)}"; }`)).includes('escapes'));
  assert.ok(!codes(ok.replace('setup() {}', `setup() { return "${'\\x41'.repeat(19)}"; }`)).includes('escapes'));
  assert.ok(codes(ok + '‮\n').includes('bidi'));
  assert.ok(codes(ok + 'var _0x1,_0x2,_0x3,_0x4,_0x5;\n').includes('obfuscated-names'));
  assert.ok(codes('var a = 1;\n').includes('no-register'));
  assert.ok(codes('Habbui.modules.register(def({ id: "a" }));\n').includes('unresolved-definition'));
  assert.ok(codes("// id: 'x'\n" + ok).includes('id-mismatch'));
  assert.ok(codes('var a=1;'.repeat(400) + ok.trim()).includes('minified'));
  // eval en un comentario o en una cadena no cuenta
  assert.deepEqual(codes(ok + '// eval(1)\nvar s = "eval(1)";\n'), []);
});

test('check: los módulos de ejemplo pasan sin bloqueos', () => {
  const dir = join(repo, 'examples', 'modules');
  assert.deepEqual(blocking(checkModule(readFileSync(join(dir, 'fluidos.js'), 'utf8'))), []);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
    const found = blocking(checkModule(readFileSync(join(dir, f), 'utf8')));
    assert.equal(hasBlocking(found), false, f + ': ' + JSON.stringify(found));
  }
});

test('el código de build no entra en los bundles del navegador ni de Studio', () => {
  const MARK = 'habbui build a partir de';
  const esm = join(here, '..', 'dist', 'esm');
  for (const f of ['index.js', 'overlay.js', 'client.js', 'early.js', 'modules.js', 'modules-core.js']) {
    assert.ok(!readFileSync(join(esm, f), 'utf8').includes(MARK), f);
  }
  for (const f of readdirSync(join(esm, 'chunks')).filter((n) => n.endsWith('.js'))) assert.ok(!readFileSync(join(esm, 'chunks', f), 'utf8').includes(MARK), f);
  assert.ok(!readFileSync(join(here, '..', 'dist', 'habbui.iife.js'), 'utf8').includes(MARK));
  const studio = join(repo, 'packages', 'studio', 'dist');
  for (const f of readdirSync(studio).filter((n) => n.endsWith('.js'))) assert.ok(!readFileSync(join(studio, f), 'utf8').includes(MARK), f);
});
