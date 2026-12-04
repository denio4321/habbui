// npm run dev — Habbui Studio con recarga automática.
//
//   cambias un módulo de Studio  -> se sustituye en caliente, sin recargar el juego
//   cambias el SDK               -> la extensión y la pestaña del juego se recargan solas
//
// Carga una vez la extensión de desarrollo (packages/studio/dist-dev) en chrome://extensions.
// A partir de ahí no hace falta tocar nada en Chrome.
// El build de desarrollo conserva la recarga en caliente (que usa eval); el de la tienda (`npm run build`) no puede.
// Los módulos de terceros van por chrome.userScripts igual que en producción: activa «Allow User Scripts» (ver src/welcome.html).
import { context } from 'esbuild';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync, watch } from 'node:fs';
import { resolve, relative, sep } from 'node:path';
import { makeBridge } from './bridge.mjs';
import { loadRegistryConfig } from './registry-keys.mjs';

const PORT = 5199;
const OUT = 'dist-dev';
const SDK = resolve('../sdk/src');
const STUDIO = resolve('src');
// Solo el código que lleve este token puede pedirle al juego que cargue código nuevo.
const TOKEN = randomBytes(16).toString('hex');

// Claves del Market: las de producción (si ya están) y las del Market local (registry-keys.dev.json, fuera del repo).
// En desarrollo nunca falla por no tenerlas.
const REGISTRY = loadRegistryConfig({ dev: true, release: false });
const hasDevKeys = existsSync('registry-keys.dev.json');

mkdirSync(OUT, { recursive: true });

// ---------- extensión de desarrollo ----------
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
const SDK_VERSION = JSON.stringify(JSON.parse(readFileSync('../sdk/package.json', 'utf8')).version);
const habbo = manifest.content_scripts[0].matches;
writeFileSync(`${OUT}/manifest.json`, JSON.stringify({
  ...manifest,
  // El nombre del manifiesto es __MSG_appName__: aquí tiene que ser literal para poder añadir «(dev)».
  name: 'Habbui Studio (dev)',
  background: { service_worker: 'background.js' },
  // storage: el service worker apunta qué build cargó y si hay que recargar el juego tras recargarse.
  permissions: [...new Set([...(manifest.permissions ?? []), 'storage'])],
  host_permissions: [...new Set([`http://localhost:${PORT}/*`, ...habbo, ...(manifest.host_permissions ?? [])])],
  content_scripts: [
    ...manifest.content_scripts,
    // Mundo aislado: recibe el código del service worker y se lo pasa a la página.
    { matches: habbo, js: ['relay.js'], run_at: 'document_idle', all_frames: true },
  ],
}, null, 2));
cpSync('dev', OUT, { recursive: true });
cpSync('_locales', `${OUT}/_locales`, { recursive: true });
for (const f of ['install.html', 'welcome.html']) cpSync(`src/${f}`, `${OUT}/${f}`);
writeFileSync(`${OUT}/fetch-bridge.js`, await makeBridge(`habbui-dev-${TOKEN.slice(0, 12)}`));
if (!existsSync('icons/128.png')) (await import('./icons.mjs')).generateIcons();
cpSync('icons', `${OUT}/icons`, { recursive: true });

// ---------- compilación ----------
const base = {
  bundle: true,
  format: 'iife',
  target: 'es2022',
  sourcemap: 'inline',
  external: ['pixi.js'],
  define: { __HABBUI_REGISTRY__: JSON.stringify(REGISTRY), __HABBUI_VERSION__: SDK_VERSION },
  // En desarrollo el SDK se compila desde sus fuentes: los cambios se ven al momento.
  alias: {
    'habbui/early': `${SDK}/early.ts`,
    'habbui/modules/core': `${SDK}/modules-core.ts`,
    'habbui/modules/eval': `${SDK}/modules-eval.ts`,
    'habbui/modules/peek': `${SDK}/modules-peek.ts`,
    'habbui/modules': `${SDK}/modules.ts`,
    habbui: `${SDK}/index.ts`,
  },
  logLevel: 'warning',
};
const ctx = await context({
  ...base,
  entryPoints: ['src/content.ts'],
  outfile: `${OUT}/content.js`,
  define: { __HABBUI_VERSION__: SDK_VERSION, __HABBUI_DEV__: 'true', __HABBUI_DEV_TOKEN__: JSON.stringify(TOKEN), __STUDIO_VERSION__: JSON.stringify(`${manifest.version}-dev`), __STUDIO_CHANNEL__: JSON.stringify(`habbui-dev-${TOKEN.slice(0, 12)}`) },
});
// Service worker (gestor de módulos; lo carga background.js con importScripts) y página de revisión de instalación.
const others = await Promise.all([
  context({ ...base, entryPoints: ['src/early.ts'], outfile: `${OUT}/early.js` }),
  context({ ...base, entryPoints: ['src/sw.ts'], outfile: `${OUT}/sw.js` }),
  context({ ...base, entryPoints: ['src/install.ts'], outfile: `${OUT}/install.js` }),
  context({ ...base, entryPoints: ['src/welcome.ts'], outfile: `${OUT}/welcome.js` }),
]);
const rebuildAll = () => Promise.all([ctx.rebuild(), ...others.map((c) => c.rebuild())]);
await rebuildAll();

// ---------- servidor: /content.js y WebSocket /ws ----------
const sockets = new Set();
const buildId = () => createHash('sha1').update(readFileSync(`${OUT}/content.js`)).digest('hex');
const frame = (text) => {
  const data = Buffer.from(text);
  const head = data.length < 126 ? Buffer.from([0x81, data.length])
    : data.length < 65536 ? Buffer.from([0x81, 126, data.length >> 8, data.length & 255])
      : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(data.length), 2); return b; })();
  return Buffer.concat([head, data]);
};
const broadcast = (msg) => { const f = frame(JSON.stringify(msg)); for (const s of sockets) s.write(f); };

const server = createServer((req, res) => {
  if (req.url?.startsWith('/content.js')) {
    res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
    res.end(readFileSync(`${OUT}/content.js`));
    return;
  }
  res.writeHead(404).end();
});
server.on('upgrade', (req, socket) => {
  if (req.url !== '/ws') return socket.destroy();
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  sockets.add(socket);
  socket.on('data', () => {}); // ignoramos lo que mande el cliente (solo latidos)
  socket.on('close', () => sockets.delete(socket));
  socket.on('error', () => sockets.delete(socket));
  // La extensión compara esta build con la que cargó y se recarga si no coinciden.
  socket.write(frame(JSON.stringify({ kind: 'hello', build: buildId() })));
});
server.listen(PORT, '127.0.0.1');
// Latido: mantiene vivo el service worker de la extensión (MV3 lo duerme si no hay actividad).
setInterval(() => broadcast({ kind: 'ping' }), 20000);

// ---------- vigilar fuentes ----------
let pending = null, sdkChanged = false;
const onChange = (root) => (_event, file) => {
  if (!file || /(^|[\\/])\./.test(file)) return;
  // El service worker, la página de instalación y el puente no se recargan en caliente: piden recargar la extensión.
  if (root === SDK || /^(sw|install|welcome|fetch-bridge|lib[\\/])/.test(file)) sdkChanged = true;
  clearTimeout(pending);
  pending = setTimeout(async () => {
    const kind = sdkChanged ? 'full' : 'hot';
    sdkChanged = false;
    try {
      await rebuildAll();
      for (const f of ['install.html', 'welcome.html']) cpSync(`src/${f}`, `${OUT}/${f}`);
      writeFileSync(`${OUT}/fetch-bridge.js`, await makeBridge(`habbui-dev-${TOKEN.slice(0, 12)}`));
      broadcast({ kind, token: TOKEN, at: Date.now() });
      console.log(`${new Date().toLocaleTimeString()}  ${kind === 'hot' ? 'módulos recargados en caliente' : 'SDK cambiado: recargando extensión y juego'} (${sockets.size} conectado/s)`);
    } catch {
      console.log('error de compilación: no se recarga nada');
    }
  }, 150);
};
watch(STUDIO, { recursive: true }, onChange(STUDIO));
watch(SDK, { recursive: true }, onChange(SDK));

if (!hasDevKeys) {
  console.log(`Sin Market local: crea packages/studio/registry-keys.dev.json (no va al repo) para verificar firmas con él:
    { "origin": "http://localhost:5183", "keys": [{ "id": "<id>", "publicKey": "<clave de http://localhost:5183/registry/keys.json>" }] }
`);
}
console.log(`Habbui Studio dev en http://localhost:${PORT}
  1. Carga una vez la extensión: chrome://extensions -> Cargar descomprimida -> ${relative(resolve('../..'), resolve(OUT)).split(sep).join('/')}
     (quita la versión normal de Studio mientras usas esta)
  2. Abre el juego. Al guardar cambios:
       módulos de Studio -> recarga en caliente, sin recargar el juego
       SDK               -> se recargan la extensión y el juego`);
