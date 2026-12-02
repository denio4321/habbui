// Compila un proyecto de módulo (varios archivos, TypeScript) en UN archivo JavaScript que Habbui Studio instala y el
// Market revisa. Código solo de Node: no entra en ningún punto de entrada del navegador ni en el build de Studio.
// esbuild es una dependencia opcional del autor (peer): se busca primero en su proyecto y luego junto al SDK.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assembleModule, BuildError, checkModule } from '../dist/esm/modules-check.js';

export { BuildError };

/**
 * Carga esbuild desde el proyecto del autor y, si no está, desde donde vive el SDK.
 * @param {string} [cwd]
 * @returns {any}
 */
export function loadEsbuild(cwd = process.cwd()) {
  for (const base of [pathToFileURL(resolve(cwd, 'noop.js')).href, import.meta.url]) {
    try { return createRequire(base)('esbuild'); } catch { /* siguiente */ }
  }
  throw new BuildError('falta esbuild. Instálalo en tu proyecto: npm i -D esbuild');
}

/** Función de análisis para `checkModule`: devuelve el mensaje de error de esbuild o undefined. */
export function esbuildParser(esbuild) {
  return (source) => {
    try { esbuild.transformSync(source, { loader: 'js', logLevel: 'silent' }); return undefined; }
    catch (e) { const m = e?.errors?.[0]; return m ? `${m.text}${m.location ? ` (línea ${m.location.line})` : ''}` : String(e?.message ?? e); }
  };
}

const fmtErrors = (e) => (e?.errors?.length
  ? e.errors.map((m) => `${m.location ? `${m.location.file}:${m.location.line}:${m.location.column}: ` : ''}${m.text}`).join('\n')
  : String(e?.message ?? e));

/**
 * @param {{ entry: string, cwd?: string, esbuild?: any }} opts
 * @returns {Promise<{ code: string, id: string, name: string, version: string, bytes: number, findings: Array<{code:string,severity:'block'|'warn',line:number,detail:string}> }>}
 */
export async function buildModule(opts) {
  const cwd = resolve(opts.cwd ?? process.cwd());
  const esbuild = opts.esbuild ?? loadEsbuild(cwd);
  const entry = resolve(cwd, opts.entry);
  try { readFileSync(entry); } catch { throw new BuildError(`no existe la entrada ${opts.entry}`); }
  let r;
  try {
    r = await esbuild.build({
      entryPoints: [entry], absWorkingDir: cwd, bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
      minify: false, charset: 'utf8', legalComments: 'inline', sourcemap: false, write: false, metafile: true,
      logLevel: 'silent', external: ['habbui', 'habbui/*', 'pixi.js', 'pixi.js/*'],
    });
  } catch (e) { throw new BuildError(fmtErrors(e)); }
  const out = Object.values(r.metafile.outputs)[0];
  const label = relative(cwd, entry).replace(/\\/g, '/');
  const res = assembleModule({
    text: r.outputFiles[0].text, imports: out.imports, exports: out.exports, inputs: r.metafile.inputs, entryLabel: label,
  });
  const findings = checkModule(res.code, { parse: esbuildParser(esbuild) });
  return { ...res, bytes: Buffer.byteLength(res.code, 'utf8'), findings };
}
