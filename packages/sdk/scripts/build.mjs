// Compila el SDK:
//   dist/esm/          ESM con un punto de entrada por subpaquete (habbui, /overlay, /protocol, /client, /modules, /modules/core, /modules/eval, /modules/peek, /modules/check)
//   dist/habbui.iife*  script suelto con el global `Habbui` (núcleo, sin módulos) para userscripts y extensiones
// y la app de prueba del playground.
import { build } from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';

// Los chunks llevan hash en el nombre: sin limpiar, quedarían los de compilaciones anteriores.
rmSync('dist/esm', { recursive: true, force: true });

const banner = { js: '/*! Habbui — SDK para el cliente HTML5 de Habbo · MIT */' };
// pixi.js solo aporta tipos: nunca se empaqueta. Habbui no tiene dependencias.
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const common = { bundle: true, target: 'es2022', banner, external: ['pixi.js'], logLevel: 'warning', define: { __HABBUI_VERSION__: JSON.stringify(version) } };

await Promise.all([
  build({
    ...common,
    entryPoints: {
      index: 'src/index.ts',
      overlay: 'src/overlay/index.ts',
      protocol: 'src/protocol/index.ts',
      client: 'src/client/index.ts',
      early: 'src/early.ts',
      modules: 'src/modules.ts',
      'modules-core': 'src/modules-core.ts',
      'modules-eval': 'src/modules-eval.ts',
      'modules-peek': 'src/modules-peek.ts',
      'modules-check': 'src/modules-check.ts',
    },
    format: 'esm',
    splitting: true,
    outdir: 'dist/esm',
    chunkNames: 'chunks/[name]-[hash]',
    sourcemap: true,
  }),
  build({ ...common, entryPoints: ['src/index.ts'], format: 'iife', globalName: 'Habbui', outfile: 'dist/habbui.iife.js', sourcemap: true }),
  build({ ...common, entryPoints: ['src/index.ts'], format: 'iife', globalName: 'Habbui', outfile: 'dist/habbui.iife.min.js', minify: true }),
  build({ entryPoints: ['playground/menu/main.ts'], bundle: true, format: 'iife', target: 'es2022', outfile: 'playground/menu/dist/harness.js', logLevel: 'warning' }),
  // Playground: una "app anfitriona" con su propio Pixi, como cualquier web real.
  build({ entryPoints: ['playground/host/main.ts'], bundle: true, format: 'esm', target: 'es2022', outfile: 'playground/host/dist/host.js', minify: true, logLevel: 'warning' }),
]);
console.log('habbui: build ok');
