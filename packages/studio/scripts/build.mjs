// Empaqueta Habbui Studio como extensión de Chrome lista para "Cargar descomprimida" y para el ZIP de la tienda:
// packages/studio/dist
//
// Guarda anti código remoto: la versión de la tienda no puede evaluar texto. Si algún dist/*.js contiene
// `new Function`, `eval(` o `habbui:hot` (la recarga en caliente de `npm run dev`), el build falla. Lo mismo si queda
// algún rastro del Market local de desarrollo (localhost, registry-keys.dev).
//
// Claves del Market (`registry-keys.json`): con HABBUI_RELEASE=1 el build falla si no hay ninguna; sin esa variable avisa
// y compila con las que haya (ninguna: Studio no verifica firmas, solo vale para desarrollo).
import { build } from 'esbuild';
import { findForbidden } from './guard.mjs';
import { makeBridge } from './bridge.mjs';
import { loadRegistryConfig, findDevLeaks } from './registry-keys.mjs';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';

// Antes de tocar dist/: si falta la clave en una build de release, no se pierde la anterior.
let REGISTRY;
try { REGISTRY = loadRegistryConfig({ dev: false, release: process.env.HABBUI_RELEASE === '1' }); }
catch (e) { console.error(`habbui-studio: ${e.message}`); process.exit(1); }
const registryDefine = { __HABBUI_REGISTRY__: JSON.stringify(REGISTRY) };

// Canal de esta build: el content script y el puente solo se hablan entre sí.
const CHANNEL = `habbui-${randomBytes(6).toString('hex')}`;
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

const common = { bundle: true, format: 'iife', target: 'es2022', minify: true, legalComments: 'none', external: ['pixi.js'], logLevel: 'warning' };

await build({
  ...common,
  entryPoints: ['src/content.ts'],
  outfile: 'dist/content.js',
  banner: { js: '/*! Habbui Studio · MIT */' },
  // La recarga en caliente solo existe en `npm run dev`: aquí desaparece al compilar.
  define: { __HABBUI_DEV__: 'false', __HABBUI_DEV_TOKEN__: '""', __STUDIO_VERSION__: JSON.stringify(JSON.parse(readFileSync('manifest.json', 'utf8')).version), __STUDIO_CHANNEL__: JSON.stringify(CHANNEL) },
});

// Captura temprana (document_start, MAIN): ver src/early.ts.
await build({ ...common, entryPoints: ['src/early.ts'], outfile: 'dist/early.js', banner: { js: '/*! Habbui Studio · MIT */' } });

// Service worker (gestor de módulos, tabla de Sulek) y página de revisión de instalación.
await build({ ...common, entryPoints: ['src/sw.ts'], outfile: 'dist/sw.js', define: registryDefine });
await build({ ...common, entryPoints: ['src/install.ts'], outfile: 'dist/install.js', define: registryDefine });
await build({ ...common, entryPoints: ['src/welcome.ts'], outfile: 'dist/welcome.js' });

copyFileSync('manifest.json', 'dist/manifest.json');
copyFileSync('src/install.html', 'dist/install.html');
copyFileSync('src/welcome.html', 'dist/welcome.html');
writeFileSync('dist/fetch-bridge.js', await makeBridge(CHANNEL));
cpSync('_locales', 'dist/_locales', { recursive: true });
if (!existsSync('icons/128.png')) (await import('./icons.mjs')).generateIcons();
cpSync('icons', 'dist/icons', { recursive: true });

// ---------- guarda ----------
const bad = [];
for (const f of readdirSync('dist').filter((n) => n.endsWith('.js'))) {
  const text = readFileSync(`dist/${f}`, 'utf8');
  for (const label of findForbidden(text)) bad.push(`dist/${f}: ${label}`);
  for (const label of findDevLeaks(text)) bad.push(`dist/${f}: rastro de desarrollo ${label}`);
}
if (bad.length) {
  console.error(`habbui-studio: el build de la tienda no puede evaluar texto, llevar la recarga en caliente ni rastros del Market local:\n  ${bad.join('\n  ')}`);
  process.exit(1);
}

const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
console.log(`habbui-studio ${version}: extensión en packages/studio/dist (guarda anti-eval: ok, sin rastros de desarrollo; claves del Market: ${REGISTRY.reduce((n, c) => n + c.keys.length, 0)})`);
