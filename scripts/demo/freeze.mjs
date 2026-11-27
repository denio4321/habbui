// Freezes the hotel data the room demo's engine asks of www.habbo.es into site/demo/data/, so the
// demo works on a static host (GitHub Pages): www.habbo.* doesn't answer other websites, so the
// engine normally gets it through braindance's server (/habbo/ proxy). Here the files are laid out
// as that proxy would serve them (<host>/<path>) and the engine is pointed at site/demo/data/.
// Only what this room needs is kept: furnidata and productdata are cut to the room's furni, the
// texts to the hand item names, the variables to what isn't landing-page promotions. figuredata
// is kept whole, so "Use my avatar" can dress any look.
//
//   1. braindance's server running (npm start in ../braindance), e.g. PORT=8093
//   2. node scripts/demo/freeze.mjs --proxy http://localhost:8093/habbo/ [--local-include ../braindance/server/assets/client/38/local_include]
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const PROXY = arg('--proxy', 'http://localhost:8080/habbo/');
const HOST = 'www.habbo.es';
const OUT = 'site/demo/data';

const get = async (url) => {
  const proxied = PROXY + url.replace(/^https?:\/\//, '');
  const r = await fetch(proxied);
  if (!r.ok) throw new Error(`${proxied}: HTTP ${r.status}`);
  return r.text();
};
const save = (url, text) => {
  const file = path.join(OUT, url.replace(/^https?:\/\//, ''));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  console.log(`${(text.length / 1024).toFixed(1).padStart(8)} KB  ${file}`);
};

// The room's furni, from the demo's source
const room = readFileSync('scripts/demo/src/room.ts', 'utf8');
const classes = new Set([...room.matchAll(/cls: '([^']+)'/g)].map((m) => m[1]));
console.log('furni:', [...classes].join(', '));

rmSync(path.join(OUT, HOST), { recursive: true, force: true });

const hashes = JSON.parse(await get(`https://${HOST}/gamedata/hashes`));
const entry = (name) => hashes.hashes.find((h) => h.name === name);

// Every kept file gets the hash of what it holds now, as the hotel names them: the engine caches
// documents by URL in IndexedDB, so a trimmed copy must never reuse the hotel's hash
const sha1 = (text) => createHash('sha1').update(text).digest('hex');
const at = (url, text) => `${url.replace(/\/[0-9a-f]{40}$/, '').replace(/^http:/, 'https:')}/${sha1(text)}`;

// Variables: the last value of a key wins, as in the client
const varsEntry = entry('external_variables');
let vars = await get(`${varsEntry.url}/${varsEntry.hash}`);
const lastValue = (key) => [...vars.matchAll(new RegExp(`^${key.replace(/\./g, '\.')}=(.*)$`, 'gm'))].pop()?.[1]?.trim();
const figureUrl = lastValue('external.figurepartlist.txt');
const furniUrl = lastValue('furnidata.load.url');
const productUrl = lastValue('productdata.load.url');
console.log('gordon:', lastValue('flash.client.url'));

// figuredata, whole (its hash stays: it's the hotel's file as it is)
const figure = await get(figureUrl);
save(figureUrl, figure);

// furnidata and productdata: only this room's types
const keep = (xml, re) => xml.replace(re, (item, cls) => (classes.has(cls) ? item : ''));
const furni = keep(await get(furniUrl), /<furnitype id="\d+" classname="([^"]+)">[\s\S]*?<\/furnitype>/g);
const furniAt = at(furniUrl, furni);
save(furniAt, furni);
const products = keep(await get(productUrl), /<product code="([^"]+)">[\s\S]*?<\/product>/g);
const productsAt = at(productUrl, products);
save(productsAt, products);

// Texts: the hand item names (what the renderer reads)
const textsEntry = entry('external_texts');
const texts = (await get(`${textsEntry.url}/${textsEntry.hash}`)).split('\n').filter((l) => /^handitem\d+=/.test(l)).join('\n') + '\n';
const textsAt = at(`${textsEntry.url}/${textsEntry.hash}`, texts);
save(textsAt, texts);

// Variables without the landing page's promotions, pointing at the kept files
const MOVED = /^(external\.figurepartlist\.txt|furnidata\.load\.url|productdata\.load\.url)=/;
vars = vars.split('\n').filter((l) => !l.startsWith('landing.view.') && !MOVED.test(l)).join('\n').trimEnd()
  + `\nexternal.figurepartlist.txt=${figureUrl}\nfurnidata.load.url=${furniAt}\nproductdata.load.url=${productsAt}\n`;
const varsAt = at(`${varsEntry.url}/${varsEntry.hash}`, vars);
save(varsAt, vars);

// The hashes the engine starts from
const rehash = { furnidata: furniAt, productdata: productsAt, external_variables: varsAt, external_texts: textsAt };
for (const h of hashes.hashes) if (rehash[h.name]) h.hash = rehash[h.name].slice(-40);
save(`https://${HOST}/gamedata/hashes`, JSON.stringify(hashes));

// What the page itself reads: figuredata, for the gender of a look ("Use my avatar")
writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify({ figuredata: figureUrl.replace(/^https?:\/\//, '') }) + '\n');

// The AIR client's local_include/ (braindance's server takes them out of the client's package)
const li = arg('--local-include', '../braindance/server/assets/client/38/local_include');
if (existsSync(li)) {
  mkdirSync(path.join(OUT, 'local_include'), { recursive: true });
  for (const f of readdirSync(li)) if (f.endsWith('.swf')) copyFileSync(path.join(li, f), path.join(OUT, 'local_include', f));
  console.log(`local_include/ from ${li}`);
}
