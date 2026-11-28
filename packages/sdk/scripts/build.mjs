// Compila el SDK:
//   dist/esm/          ESM con un punto de entrada por subpaquete (habbui, /overlay, /protocol, /client, /modules)
//   dist/habbui.iife*  script suelto con el global `Habbui` (núcleo, sin módulos) para userscripts y extensiones
// y la app de prueba del playground.
import { build } from 'esbuild';

const banner = { js: '/*! Habbui — SDK para el cliente HTML5 de Habbo · MIT */' };
// pixi.js solo aporta tipos: nunca se empaqueta. Habbui no tiene dependencias.
const common = { bundle: true, target: 'es2022', banner, external: ['pixi.js'], logLevel: 'warning' };

await Promise.all([
  build({
    ...common,
    entryPoints: {
      index: 'src/index.ts',
      overlay: 'src/overlay/index.ts',
      protocol: 'src/protocol/index.ts',
      client: 'src/client/index.ts',
      modules: 'src/modules.ts',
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
