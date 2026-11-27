// Mundo aislado: pasa el código nuevo del service worker a la página (mundo MAIN), solo en el frame del cliente.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== 'habbui:hot' || !location.pathname.startsWith('/client/')) return;
  window.postMessage({ type: 'habbui:hot', code: msg.code, token: msg.token }, location.origin);
});

// Despierta al service worker al abrir el juego, para que compruebe si hay una build más nueva.
if (location.pathname.startsWith('/client/')) chrome.runtime.sendMessage({ type: 'habbui:wake' }).catch(() => {});
