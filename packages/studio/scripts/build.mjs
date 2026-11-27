// Empaqueta Habbui Studio como extensión de Chrome lista para "Cargar descomprimida": packages/studio/dist
import { build } from 'esbuild';
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

await build({
  entryPoints: ['src/content.ts'],
  bundle: true,
  format: 'iife',
  target: 'es2022',
  outfile: 'dist/content.js',
  minify: true,
  legalComments: 'none',
  banner: { js: '/*! Habbui Studio · MIT */' },
  external: ['pixi.js'],
  // La recarga en caliente solo existe en `npm run dev`: aquí desaparece al compilar.
  define: { __HABBUI_DEV__: 'false', __HABBUI_DEV_TOKEN__: '""' },
  logLevel: 'warning',
});

copyFileSync('manifest.json', 'dist/manifest.json');
// Service worker (descarga la tabla de Sulek) y su puente con la página.
for (const f of ['sw.js', 'fetch-bridge.js']) copyFileSync(`src/${f}`, `dist/${f}`);
if (!existsSync('icons/128.png')) (await import('./icons.mjs')).generateIcons();
cpSync('icons', 'dist/icons', { recursive: true });

const { version } = JSON.parse(readFileSync('manifest.json', 'utf8'));
console.log(`habbui-studio ${version}: extensión en packages/studio/dist`);
