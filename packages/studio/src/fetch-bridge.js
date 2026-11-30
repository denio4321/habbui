// Mundo aislado: puente entre la página del juego (mundo MAIN) y el service worker de Studio.
// La página pide con postMessage { type: 'habbui:rpc', id, channel, op, args } y recibe
// { type: 'habbui:rpc:done', id, channel, ok, result | error }.
// El puente no decide nada importante: reenvía operaciones conocidas. Quien valida es el service worker (remitente,
// URL de descarga y, para instalar, la ventana de revisión que exige el clic del usuario). Aquí solo se exige un gesto
// real del usuario para las operaciones que abren ventanas o cambian lo instalado.
//
// `__HABBUI_CHANNEL__` y `__HABBUI_OPS__` los sustituye scripts/bridge.mjs al compilar (lista de RPC_OPS de lib/policy.ts).
// Con dos copias de Studio en la misma página (p. ej. una descomprimida y la de la tienda) cada puente solo atiende
// los mensajes de su propio canal.
const CHANNEL = '__HABBUI_CHANNEL__';
const OPS = new Set(__HABBUI_OPS__);
const NEEDS_GESTURE = new Set(['install', 'uninstall', 'openSettings', 'openWelcome', 'applyUpdate']);

const reply = (id, res) => window.postMessage({ type: 'habbui:rpc:done', id, channel: CHANNEL, ...res }, location.origin);
// Tras recargar o actualizar la extensión, este puente queda huérfano: sendMessage lanza «Extension context invalidated».
const failure = (e) => ({ ok: false, error: /context invalidated|receiving end does not exist|message port closed/i.test(String(e?.message ?? e)) ? 'stale' : String(e?.message ?? e) });

window.addEventListener('message', (ev) => {
  if (ev.source !== window || ev.origin !== location.origin) return;
  const d = ev.data;
  if (d?.type !== 'habbui:rpc' || typeof d.id !== 'string' || d.channel !== CHANNEL) return;
  // Una operación que este puente no conoce: se contesta al momento (la página lo enseña) en vez de dejarla esperando.
  if (!OPS.has(d.op)) return reply(d.id, { ok: false, error: 'unknown-op' });
  if (NEEDS_GESTURE.has(d.op) && navigator.userActivation && !navigator.userActivation.isActive) return reply(d.id, { ok: false, error: 'needs-gesture' });
  let pending;
  try { pending = chrome.runtime.sendMessage({ type: 'habbui:rpc', op: d.op, args: Array.isArray(d.args) ? d.args : [] }); }
  catch (e) { return reply(d.id, failure(e)); }
  Promise.resolve(pending).catch(failure).then((res) => reply(d.id, res ?? { ok: false, error: 'sin respuesta' }));
});

// Avisos del service worker (p. ej. «la lista de módulos cambió» tras aceptar una instalación).
try {
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (sender.id !== chrome.runtime.id || msg?.type !== 'habbui:event' || msg.name !== 'changed') return;
    window.postMessage({ type: 'habbui:rpc:event', name: 'changed', channel: CHANNEL }, location.origin);
  });
} catch { /* contexto invalidado */ }
