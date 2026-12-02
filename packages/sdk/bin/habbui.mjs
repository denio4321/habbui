#!/usr/bin/env node
// CLI de Habbui: `habbui build` y `habbui check`. Solo Node.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { buildModule, loadEsbuild, esbuildParser, BuildError } from './build.mjs';
import { checkModule } from '../dist/esm/modules-check.js';

const USAGE = `habbui: herramientas para módulos de Habbui Studio

Uso:
  habbui build <entrada> [-o|--out <archivo.js>] [--no-check]
      Compila un proyecto (varios archivos, TypeScript) en UN archivo .js legible
      que Studio instala y el Market acepta. Por defecto: dist/<id>.js
      Necesita esbuild en tu proyecto: npm i -D esbuild
  habbui check <archivo.js>
      Comprueba un módulo de un solo archivo contra las reglas del Market.
  habbui --help

Código de salida 1 si falla la compilación o hay algo que bloquea la subida.`;

const fail = (msg) => { console.error(`habbui: ${msg}`); process.exit(1); };

function report(findings) {
  for (const f of findings) console.log(`  ${f.severity === 'block' ? 'BLOQUEA' : 'aviso  '}  ${f.line ? `línea ${f.line}: ` : ''}${f.detail}`);
  const b = findings.filter((f) => f.severity === 'block').length;
  const w = findings.length - b;
  console.log(b ? `Comprobación: ${b} problema(s) que bloquean la subida, ${w} aviso(s).` : `Comprobación: sin problemas que bloqueen${w ? `, ${w} aviso(s)` : ''}.`);
  return b;
}

async function build(args) {
  let entry, out, noCheck = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o' || a === '--out') { out = args[++i]; if (!out) fail('falta el archivo tras ' + a); }
    else if (a === '--no-check') noCheck = true;
    else if (a.startsWith('-')) fail(`opción desconocida: ${a}\n\n${USAGE}`);
    else if (!entry) entry = a;
    else fail(`sobra el argumento ${a}`);
  }
  if (!entry) fail(`falta la entrada.\n\n${USAGE}`);
  const res = await buildModule({ entry });
  const file = resolve(out ?? `dist/${res.id.replace(/[^\w.-]+/g, '_')}.js`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, res.code, 'utf8');
  console.log(`${relative(process.cwd(), file) || file}  (${(res.bytes / 1024).toFixed(1)} KiB)  ${res.name} ${res.version} [${res.id}]`);
  if (noCheck) return 0;
  return report(res.findings) ? 1 : 0;
}

function check(args) {
  if (args.length !== 1 || args[0].startsWith('-')) fail('uso: habbui check <archivo.js>');
  let src;
  try { src = readFileSync(resolve(args[0]), 'utf8'); } catch { fail(`no se puede leer ${args[0]}`); }
  let parse;
  try { parse = esbuildParser(loadEsbuild()); } catch { console.log('  aviso    esbuild no está instalado: no se comprueba que el archivo se pueda analizar (npm i -D esbuild)'); }
  console.log(`${args[0]}  (${(Buffer.byteLength(src, 'utf8') / 1024).toFixed(1)} KiB)`);
  return report(checkModule(src, { parse })) ? 1 : 0;
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') console.log(USAGE);
  else if (cmd === 'build') process.exitCode = await build(rest);
  else if (cmd === 'check') process.exitCode = check(rest);
  else fail(`comando desconocido: ${cmd}\n\n${USAGE}`);
} catch (e) {
  if (e instanceof BuildError) fail(e.message);
  throw e;
}
