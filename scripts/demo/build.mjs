// Builds the room demo of the website: scripts/demo/src → site/demo/demo.js (mountRoom) and page.js, and copies braindance's
// room engine (WebAssembly) into site/demo/engine/. The frozen hotel data in site/demo/data comes
// from scripts/demo/freeze.mjs.
//   node scripts/demo/build.mjs [--braindance ../braindance]
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const braindance = path.resolve(arg('--braindance', '../braindance'));
const engine = path.join(braindance, 'viewer/public/braindance-engine');

mkdirSync('site/demo/engine', { recursive: true });
if (existsSync(engine)) {
  for (const f of ['braindance_engine.js', 'braindance_engine_bg.wasm']) cpSync(path.join(engine, f), `site/demo/engine/${f}`);
} else if (!existsSync('site/demo/engine/braindance_engine.js')) {
  throw new Error(`No encuentro el motor de braindance en ${engine} (usa --braindance <ruta>)`);
}

const common = { bundle: true, format: 'esm', target: 'es2022', minify: !process.argv.includes('--dev'), sourcemap: false, logLevel: 'warning' };
// demo.js: mountRoom, for any page (the landing mounts it too)
await build({ ...common, entryPoints: ['scripts/demo/src/mount.ts'], outfile: 'site/demo/demo.js' });
// page.js: demo/index.html around the room; imports demo.js instead of bundling it again
await build({
  ...common,
  entryPoints: ['scripts/demo/src/page.ts'],
  outfile: 'site/demo/page.js',
  plugins: [{ name: 'mount-is-demo-js', setup(b) { b.onResolve({ filter: /^\.\/mount$/ }, () => ({ path: './demo.js', external: true })); } }],
});
console.log('demo montada en site/demo/');
