// Service worker de la extensión de desarrollo: escucha a `npm run dev` y recarga lo que toque.
const DEV = 'localhost:5199';

const habboTabs = async () => {
  const { content_scripts: [{ matches }] } = chrome.runtime.getManifest();
  return chrome.tabs.query({ url: matches });
};

// Tras una recarga completa de la extensión, recargar también el juego.
chrome.storage.session.get('reloadTabs').then(async ({ reloadTabs }) => {
  if (!reloadTabs) return;
  await chrome.storage.session.remove('reloadTabs');
  for (const t of await habboTabs()) chrome.tabs.reload(t.id);
});

async function onEvent(ev) {
  if (ev.kind === 'full') {
    await chrome.storage.session.set({ reloadTabs: true });
    chrome.runtime.reload();
  } else if (ev.kind === 'hot') {
    const code = await (await fetch(`http://${DEV}/content.js?${Date.now()}`)).text();
    for (const t of await habboTabs()) {
      chrome.tabs.sendMessage(t.id, { type: 'habbui:hot', code, token: ev.token }).catch(() => {});
    }
  }
}

function connect() {
  const ws = new WebSocket(`ws://${DEV}/ws`);
  ws.onmessage = (m) => { try { onEvent(JSON.parse(m.data)); } catch (e) { console.error('[habbui dev]', e); } };
  ws.onclose = () => setTimeout(connect, 1000);
  ws.onerror = () => ws.close();
}
connect();
