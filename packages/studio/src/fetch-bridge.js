// Mundo aislado: pasa a la página (mundo MAIN) las descargas que hace el service worker (solo la tabla de Sulek).
// La página pide con postMessage { type: 'habbui:fetch', id, url } y recibe { type: 'habbui:fetch:done', id, … }.
window.addEventListener('message', (ev) => {
  if (ev.source !== window || ev.data?.type !== 'habbui:fetch') return;
  const { id, url } = ev.data;
  chrome.runtime.sendMessage({ type: 'habbui:fetch', url })
    .catch((e) => ({ ok: false, error: String(e) }))
    .then((res) => window.postMessage({ type: 'habbui:fetch:done', id, ...(res ?? { ok: false }) }, location.origin));
});
