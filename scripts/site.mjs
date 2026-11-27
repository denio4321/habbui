// Monta la web tal como se publica (en _site) a partir de site/ y del playground compilado.
// La usa GitHub Pages y sirve para verla en local igual que en habbui.deniolabs.dev:
//   npm run build && npm run site            -> _site/
//   npm run site -- --serve                  -> además la sirve en http://localhost:5182
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('_site', { recursive: true, force: true });
mkdirSync('_site/playground/host/dist', { recursive: true });
mkdirSync('_site/dist', { recursive: true });
cpSync('site', '_site', { recursive: true });
for (const f of ['index.html', 'demo-mod.js']) cpSync(`packages/sdk/playground/${f}`, `_site/playground/${f}`);
cpSync('packages/sdk/playground/host/dist/host.js', '_site/playground/host/dist/host.js');
cpSync('packages/sdk/dist/habbui.iife.js', '_site/dist/habbui.iife.js');
console.log('web montada en _site/');

if (process.argv.includes('--serve')) {
  const { context } = await import('esbuild');
  const ctx = await context({});
  const { port } = await ctx.serve({ servedir: '_site', port: 5182 });
  console.log(`http://localhost:${port}/`);
}
