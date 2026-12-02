/**
 * Comprobaciones previas a subir un módulo al Market: las reglas de forma que bloquean una subida y los avisos.
 * Funciones puras y sin dependencias (las usan `habbui check`, `habbui build` y los tests).
 *
 * Aproximación: el Market lee el archivo con un AST y aquí se usa un lector léxico (`scanSource`) y regex. Puede haber
 * casos límite en los que difieran; la autoridad es el Market.
 */
import { peekModule, peekNetwork } from './modules-peek.js';
import { scanSource, findDefinition } from './modules-scan.js';

export { assembleModule, BuildError } from './modules-assemble.js';
export type { AssembleInput, AssembleResult } from './modules-assemble.js';

export interface Finding { code: string; severity: 'block' | 'warn'; line: number; detail: string }

export const MARKET_MAX_BYTES = 512 * 1024;
export const STUDIO_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_LINE = 1000;

const lineOf = (src: string, at: number) => { let l = 1; for (let i = 0; i < at; i++) if (src.charCodeAt(i) === 10) l++; return l; };

export interface CheckOptions {
  /** Intenta analizar el archivo como script; devuelve el mensaje de error o undefined. Lo aporta la CLI con esbuild. */
  parse?: (source: string) => string | undefined;
}

export function checkModule(source: string, opts: CheckOptions = {}): Finding[] {
  const out: Finding[] = [];
  const add = (code: string, severity: Finding['severity'], line: number, detail: string) => out.push({ code, severity, line, detail });
  const scan = scanSource(source);

  const bytes = new TextEncoder().encode(source).length;
  if (bytes > MARKET_MAX_BYTES) add('size', 'block', 0, `el archivo pesa ${(bytes / 1024).toFixed(0)} KiB y el Market admite como máximo ${MARKET_MAX_BYTES / 1024} KiB`);

  const lines = source.split('\n');
  lines.forEach((l, k) => { if (l.length > MAX_LINE) add('long-line', 'block', k + 1, `la línea mide ${l.length} caracteres (máximo ${MAX_LINE})`); });
  if (source.length > 2000 && lines.length - 1 < source.length / 300) add('minified', 'block', 1, 'parece minificado: hace falta al menos un salto de línea cada 300 caracteres');

  for (const s of scan.strings) {
    const esc = (s.raw.match(/\\x[0-9a-fA-F]{2}|\\u[0-9a-fA-F]{4}|\\u\{[0-9a-fA-F]+\}/g) ?? []).length;
    if (esc >= 20) add('escapes', 'block', s.line, `una cadena lleva ${esc} escapes \\x / \\u (el Market lo trata como ofuscación; usa caracteres normales)`);
    if (s.raw.length > 5000) add('long-string', 'warn', s.line, `una cadena mide ${s.raw.length} caracteres (más de 5000)`);
  }

  const hex = scan.identifiers.filter((w) => /^_0x[0-9a-f]+$/i.test(w));
  if (hex.length >= 5) add('obfuscated-names', 'block', 1, `${hex.length} identificadores con forma _0x…: parece ofuscado`);

  for (const m of source.matchAll(/[‪-‮⁦-⁩]/g)) add('bidi', 'block', lineOf(source, m.index!), `carácter de control de dirección U+${m[0].charCodeAt(0).toString(16).toUpperCase()}`);
  for (const m of source.matchAll(/[​-‏⁠-⁤﻿]/g)) {
    if (m.index === 0 && m[0] === '﻿') continue;
    add('invisible', 'warn', lineOf(source, m.index!), `carácter invisible U+${m[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
  }

  const code = scan.code;
  for (const m of code.matchAll(/(?<![\w$.])eval\s*\(/g)) add('eval', 'block', lineOf(source, m.index!), 'eval(…) no está permitido');
  for (const m of code.matchAll(/(?<![\w$.])(?:new\s+)?Function\s*\(/g)) add('function-ctor', 'block', lineOf(source, m.index!), 'Function(…) y new Function(…) no están permitidos');
  for (const m of code.matchAll(/(?<![\w$.])(setTimeout|setInterval)\s*\(\s*(?=["'`])/g)) add('timer-string', 'block', lineOf(source, m.index!), `${m[1]} con una cadena como primer argumento equivale a eval`);

  for (const k of scan.topLevelModuleKeywords) add('module-syntax', 'block', k.line, `queda un «${k.word}» de nivel superior: Studio instala un script clásico; genera el archivo con «habbui build»`);

  if (opts.parse) { const e = opts.parse(source); if (e) add('parse', 'block', 1, `el archivo no se puede analizar: ${e}`); }

  const def = findDefinition(scan);
  if ('error' in def) {
    if (def.error === 'no-register') add('no-register', 'block', 1, 'no hay ninguna llamada a Habbui.modules.register(…)');
    else add('unresolved-definition', 'block', 1, 'la definición que recibe modules.register no es un literal de objeto (ni un identificador inicializado con uno): el Market no la puede leer');
  } else {
    const declared = peekModule(source.slice(def.pos));
    const first = peekModule(source);
    const line = lineOf(source, def.pos);
    if (!declared.id || !declared.version) add('declaration', 'block', line, 'id y version de la definición tienen que ser cadenas literales de una sola línea');
    if (declared.id && first.id !== declared.id) add('id-mismatch', 'block', line, `el primer «id: '…'» del archivo es «${first.id}» y la definición declara «${declared.id}»; Studio y el Market leen el primero`);
    if (declared.version && first.version !== declared.version) add('version-mismatch', 'block', line, `el primer «version: '…'» del archivo es «${first.version}» y la definición declara «${declared.version}»`);
    if (declared.name && first.name !== declared.name) add('name-mismatch', 'warn', line, `el primer «name: '…'» del archivo es «${first.name}» y la definición declara «${declared.name}»`);
  }

  const net = peekNetwork(source);
  if ('error' in net) {
    const all = [...source.matchAll(/(?<![\w$.])network\s*:\s*\[/g)];
    add('network', 'block', all.length ? lineOf(source, all[all.length - 1].index!) : 1, net.error);
  }
  return out;
}

export const hasBlocking = (f: Finding[]): boolean => f.some((x) => x.severity === 'block');
