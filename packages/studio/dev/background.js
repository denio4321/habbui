// Service worker de la extensión de desarrollo: escucha a `npm run dev` y recarga lo que toque.
//
// Chrome duerme el service worker y guarda en memoria los content scripts al cargar la extensión. Para que nunca se
// quede una versión vieja: al conectar, el servidor dice qué build tiene; si no es la que cargó la extensión, se
// recarga sola (y el juego con ella). La página del juego despierta al service worker cada vez que se abre.
// El service worker normal de Studio (tabla de Sulek) también funciona en desarrollo.
importScripts('sw.js');

const DEV = 'localhost:5199';

const habboTabs = async () => {
  const { content_scripts: [{ matches }] } = chrome.runtime.getManifest();
  return chrome.tabs.query({ url: matches });
};

const sha1 = async (text) => [...new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');

// Build que cargó esta instancia de la extensión. storage.session se borra al recargar la extensión, así que lo
// primero que hace cada carga es apuntar qué content.js tenía en ese momento.
const loaded = (async () => {
  const { loadedBuild } = await chrome.storage.session.get('loadedBuild');
  if (loadedBuild) return loadedBuild;
  const build = await sha1(await (await fetch(chrome.runtime.getURL('content.js'))).text());
  await chrome.storage.session.set({ loadedBuild: build });
  return build;
})();

// Tras una recarga completa de la extensión, recargar también el juego.
chrome.storage.session.get('reloadTabs').then(async ({ reloadTabs }) => {
  if (!reloadTabs) return;
  await chrome.storage.session.remove('reloadTabs');
  for (const t of await habboTabs()) chrome.tabs.reload(t.id);
});

async function reloadAll() {
  await chrome.storage.session.set({ reloadTabs: true });
  chrome.runtime.reload();
}

// Después de una recarga en caliente, la pestaña tiene el código nuevo pero la extensión sigue con el viejo: si se
// recarga el juego a mano, se recarga antes la extensión.
let staleAfterHot = false;

async function onEvent(ev) {
  if (ev.kind === 'hello' && ev.build) {
    if (ev.build !== (await loaded)) reloadAll();
  } else if (ev.kind === 'full') {
    reloadAll();
  } else if (ev.kind === 'hot') {
    staleAfterHot = true;
    const code = await (await fetch(`http://${DEV}/content.js?${Date.now()}`)).text();
    for (const t of await habboTabs()) {
      chrome.tabs.sendMessage(t.id, { type: 'habbui:hot', code, token: ev.token }).catch(() => {});
    }
  }
}

chrome.tabs.onUpdated.addListener(async (_id, info, tab) => {
  if (!staleAfterHot || info.status !== 'loading') return;
  if ((await habboTabs()).some((t) => t.id === tab.id)) reloadAll();
});

let ws = null;
function connect() {
  if (ws && ws.readyState <= 1) return;
  ws = new WebSocket(`ws://${DEV}/ws`);
  ws.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch (e) { console.error('[habbui dev]', e); } };
  ws.onclose = () => { ws = null; setTimeout(connect, 1000); };
  ws.onerror = () => ws?.close();
}
connect();

// relay.js avisa al abrir el juego: si el service worker dormía, despierta aquí y vuelve a conectar.
chrome.runtime.onMessage.addListener((msg) => { if (msg?.type === 'habbui:wake') connect(); });
