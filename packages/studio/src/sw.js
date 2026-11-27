// Service worker de Habbui Studio. Solo hace una cosa: descargar la tabla de nombres de paquetes de Sulek
// (como G-Earth), que no manda cabeceras CORS y la página del juego no puede pedir por sí misma.
// No descarga nada más: cualquier otra URL se rechaza.
const ALLOWED = 'https://api.sulek.dev/releases/';

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type !== 'habbui:fetch') return false;
  const url = String(msg.url ?? '');
  if (!url.startsWith(ALLOWED)) { reply({ ok: false, error: 'URL no permitida' }); return false; }
  fetch(url, { credentials: 'omit' })
    .then(async (r) => reply(r.ok ? { ok: true, text: await r.text() } : { ok: false, error: `HTTP ${r.status}` }))
    .catch((e) => reply({ ok: false, error: String(e) }));
  return true; // respuesta asíncrona
});
