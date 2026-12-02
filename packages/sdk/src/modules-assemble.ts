/**
 * Postproceso de la salida de esbuild para `habbui build`. Solo toca las líneas canónicas que esbuild imprime (imports
 * externos y el export final), nunca el código del autor, y las contrasta con el metafile.
 */
import { peekModule } from './modules-peek.js';
import { scanSource, findDefinition } from './modules-scan.js';

export class BuildError extends Error {
  constructor(message: string) { super(message); this.name = 'BuildError'; }
}

export interface AssembleInput {
  /** Texto que produjo esbuild (ESM, un solo archivo). */
  text: string;
  /** Imports externos de la salida según el metafile. */
  imports: Array<{ path: string; kind: string }>;
  /** Exports de la salida según el metafile. */
  exports: string[];
  /** Entradas del metafile: archivo → imports (para nombrar quién importa algo que no se pudo empaquetar). */
  inputs?: Record<string, { imports: Array<{ path: string; external?: boolean }> }>;
  /** Ruta de la entrada tal como se muestra en la cabecera. */
  entryLabel: string;
}
export interface AssembleResult { code: string; id: string; name: string; version: string }

const isHabbui = (p: string) => p === 'habbui' || p.startsWith('habbui/');
const quoteOf = (v: string) => (!v.includes("'") ? "'" : !v.includes('"') ? '"' : '');

/** Lee id/name/version de la definición (desde `from`) y falla si no son cadenas literales. */
function readDeclaration(code: string, from: number): { id: string; name: string; version: string } {
  const body = code.slice(from);
  const out: Record<string, string> = {};
  for (const k of ['id', 'name', 'version']) {
    const m = new RegExp('(?<![\\w$.])' + k + '\\s*:\\s*([\'"`])((?:(?!\\1).)+)\\1\\s*(?=[,}\\n]|$)').exec(body);
    const v = m?.[2];
    if (v === undefined || v.includes('${')) {
      throw new BuildError(`«${k}» de la definición tiene que ser una cadena literal de una sola línea (Studio y el Market la leen sin ejecutar código): no uses constantes, plantillas ni concatenaciones`);
    }
    out[k] = v;
  }
  return out as { id: string; name: string; version: string };
}

/** Cabecera que fija id, name y version como primeras coincidencias del archivo. No contiene «network:». */
function header(entryLabel: string, d: { id: string; name: string; version: string }): string {
  const q = (v: string, k: string) => {
    const c = quoteOf(v);
    if (!c || v.includes('*/')) throw new BuildError(`«${k}» lleva caracteres que no caben en la cabecera del archivo; simplifícalo`);
    return c + v + c;
  };
  return `/*\n * Generado por habbui build a partir de ${entryLabel.replace(/\*\//g, '* /')}. Edita las fuentes, no este archivo.\n * id: ${q(d.id, 'id')}\n * name: ${q(d.name, 'name')}\n * version: ${q(d.version, 'version')}\n */\n`;
}

export function assembleModule(inp: AssembleInput): AssembleResult {
  let text = inp.text.replace(/\r\n/g, '\n');
  const importerOf = (spec: string) => Object.entries(inp.inputs ?? {}).find(([, v]) => v.imports.some((i) => i.path === spec && i.external))?.[0];
  const unbundled = (spec: string) => new BuildError(`no se pudo empaquetar «${spec}»${importerOf(spec) ? ` (lo importa ${importerOf(spec)})` : ''}: un módulo es un solo archivo y solo puede importar de «habbui»; instala la dependencia o cópiala a src/`);

  // 1. Imports externos que quedan en la salida (esbuild los imprime en una forma canónica).
  const scan = scanSource(text);
  const importRe = /^import\s*(?:(\{[^}]*\}|\*\s*as\s+[\w$]+|[\w$]+)\s*from\s*)?"([^"\n]+)";?[ \t]*$/gm;
  const seen = new Set<string>();
  text = text.replace(importRe, (whole: string, clause: string | undefined, spec: string, at: number) => {
    if (!scan.mask[at]) return whole;
    seen.add(spec);
    if (!isHabbui(spec)) throw unbundled(spec);
    if (!clause) return '';
    if (clause.startsWith('{')) {
      const names = clause.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
      if (names.some((s) => /^default\b/.test(s))) throw new BuildError(`«${spec}» no tiene export por defecto: importa con nombre, p. ej. import { HPacket } from 'habbui'`);
      const parts = names.map((s) => s.replace(/^([\w$]+)\s+as\s+([\w$]+)$/, '$1: $2'));
      return parts.length ? `const { ${parts.join(', ')} } = Habbui;` : '';
    }
    if (clause.startsWith('*')) return `const ${clause.replace(/^\*\s*as\s+/, '')} = Habbui;`;
    throw new BuildError(`import por defecto de «${spec}»${importerOf(spec) ? ` en ${importerOf(spec)}` : ''}: habbui no tiene export por defecto, importa con nombre`);
  });
  for (const i of inp.imports) {
    if (i.kind !== 'import-statement' || seen.has(i.path)) continue;
    if (!isHabbui(i.path)) throw unbundled(i.path);
    throw new BuildError(`import de «${i.path}» con una forma que build no reconoce; usa import { … } from '${i.path}'`);
  }

  // 2. El export final.
  const scan2 = scanSource(text);
  const exportRe = /^export\s*\{([^}]*)\};?[ \t]*$/gm;
  let registered = false;
  const others = inp.exports.filter((n) => n !== 'default');
  if (others.length) throw new BuildError(`la entrada exporta ${others.map((n) => `«${n}»`).join(', ')}: solo se admite «export default» con la definición del módulo`);
  const inlined = inp.exports.includes('default') ? inlineDefault(text, scan2, exportRe) : undefined;
  if (inlined !== undefined) { text = inlined; registered = true; }
  else text = text.replace(exportRe, (whole: string, body: string, at: number) => {
    if (!scan2.mask[at]) return whole;
    const items = body.split(',').map((s) => s.trim()).filter(Boolean);
    if (items.length !== 1 || !/^[\w$]+\s+as\s+default$/.test(items[0])) throw new BuildError('solo se admite «export default» con la definición del módulo');
    registered = true;
    // esbuild declara `var x_default = def;` cuando el export es un identificador: se registra `def`, que sí es un literal.
    let name = items[0].split(/\s+/)[0];
    const alias = new RegExp('^var ' + name.replace(/\$/g, '\\$') + ' = ([\\w$]+);$', 'm').exec(text);
    if (alias && scan2.mask[alias.index]) name = alias[1];
    return `Habbui.modules.register(${name});`;
  });
  if (inp.exports.includes('default') && !registered) throw new BuildError('no se pudo reescribir el export por defecto que generó esbuild');
  if (!inp.exports.length && !/\.\s*modules\s*\.\s*register\s*\(/.test(scanSource(text).code)) {
    throw new BuildError('la entrada no define el módulo. Usa uno de los dos estilos: «export default { id, name, version, setup(ctx) { … } }» o llama tú a Habbui.modules.register({ … }) en la entrada');
  }

  // 3. La declaración, leída de la definición.
  const def = findDefinition(scanSource(text));
  if ('error' in def) {
    throw new BuildError(def.error === 'no-register'
      ? 'no hay ninguna llamada a Habbui.modules.register(…)'
      : 'la definición del módulo tiene que ser un literal de objeto (o una constante inicializada con uno): el Market no puede leerla si sale de una llamada a función');
  }
  const d = readDeclaration(text, def.pos);

  // 4. Cabecera y comprobación de la lectura estática.
  const code = header(inp.entryLabel, d) + text.replace(/^\n+/, '').replace(/\s+$/, '') + '\n';
  const p = peekModule(code);
  if (p.id !== d.id || p.name !== d.name || p.version !== d.version) {
    throw new BuildError(`la lectura estática del archivo (${p.id}, ${p.name}, ${p.version}) no coincide con la definición (${d.id}, ${d.name}, ${d.version})`);
  }
  return { code, ...d };
}

/**
 * Si es seguro, escribe la definición dentro de la llamada (`Habbui.modules.register({ … });`) en lugar de
 * `var X = { … };` + `register(X)`: el Market solo lee name y description de un literal escrito en la propia llamada.
 * Seguro = `var X = {` en columna 0 y en código, X solo aparece en esa línea y en el export, el cierre es el primer `}`
 * de columna 0 en código y es exactamente `};`, y entre él y el export solo hay líneas en blanco.
 * Si algo no cuadra devuelve undefined y se usa la forma `register(X)`.
 */
function inlineDefault(text: string, scan: ReturnType<typeof scanSource>, exportRe: RegExp): string | undefined {
  const re = new RegExp(exportRe.source, exportRe.flags);
  let exp: RegExpExecArray | null = null;
  for (let m = re.exec(text); m; m = re.exec(text)) if (scan.mask[m.index]) { if (exp) return undefined; exp = m; }
  if (!exp) return undefined;
  const mm = /^([\w$]+)\s+as\s+default$/.exec(exp[1].trim());
  if (!mm) return undefined;
  const x = mm[1];
  if (scan.identifiers.filter((w) => w === x).length !== 2) return undefined;
  const decl = new RegExp('^var ' + x.replace(/\$/g, '\$') + ' = \{', 'm').exec(text);
  if (!decl || !scan.mask[decl.index]) return undefined;
  const afterDecl = decl.index + decl[0].length;
  const close = /^\}/gm;
  close.lastIndex = afterDecl;
  let c: RegExpExecArray | null;
  while ((c = close.exec(text)) && !scan.mask[c.index]) { /* dentro de una plantilla: sigue */ }
  if (!c || c.index >= exp.index) return undefined;
  if (text.slice(c.index, c.index + 3) !== '};\n') return undefined;
  if (text.slice(c.index + 3, exp.index).trim() !== '') return undefined;
  return text.slice(0, decl.index) + 'Habbui.modules.register({' + text.slice(afterDecl, c.index) + '});\n' + text.slice(exp.index + exp[0].length);
}
