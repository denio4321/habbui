/**
 * Lado de la página del RPC: implementa `ModuleHost` del SDK hablando con el service worker a través de
 * `fetch-bridge.js` (mundo aislado). La página manda `{ type: 'habbui:rpc', id, channel, op, args }` y recibe
 * `{ type: 'habbui:rpc:done', id, channel, ok, result | error }`. El service worker decide qué se acepta: todo lo que
 * sale de aquí es una petición que él valida (remitente, operación y, para instalar, la ventana de revisión).
 *
 * `channel` es el identificador de esta build: con dos copias de Studio en la página solo se atienden las respuestas
 * del puente de la propia copia.
 */
import type { ModuleHost } from 'habbui/modules/core';
import { userScriptsLabel } from 'habbui/modules/peek';

const TIMEOUT = 30_000;
/** Preguntar el estado no puede colgar el menú: si el worker no contesta en 5 s, es un fallo, no un «apagado». */
const STATUS_TIMEOUT = 5_000;

/** Error del host con su código original (`stale`, `needs-gesture`…) y un mensaje en español. */
export class HostError extends Error {
  constructor(readonly code: string) { super(friendlyError(code)); this.name = 'HostError'; }
}

/** Mensaje en español para un código de error del puente o del service worker. */
export function friendlyError(code: string): string {
  const c = String(code ?? '').trim();
  if (c === 'stale') return 'Habbui Studio se ha actualizado: recarga el juego';
  if (c === 'unknown-op') return 'Recarga Habbui Studio en chrome://extensions (la extensión y la página no coinciden)';
  if (c === 'needs-gesture') return 'Pulsa de nuevo el botón: Chrome solo deja abrir ventanas tras un clic';
  if (c === 'rate-limited') return 'Demasiado rápido: espera unos segundos y vuelve a intentarlo';
  if (c === 'quota' || /quota/i.test(c)) return 'No hay espacio para guardar el módulo (límite de almacenamiento de la extensión)';
  if (c === 'userscripts-off') return `Activa el interruptor «${userScriptsLabel(globalThis.navigator?.language)}» en los detalles de la extensión`;
  if (c === 'needs-review') return 'Primero hay que revisar el módulo en la ventana de instalación';
  if (c === 'timeout') return 'Habbui Studio no ha contestado a tiempo: recarga el juego e inténtalo de nuevo';
  if (/failed to fetch|networkerror|load failed/i.test(c)) return 'No se pudo descargar: el servidor no permite descargas desde extensiones (CORS)';
  const http = /^HTTP (\d{3})$/.exec(c);
  if (http) return `No se pudo descargar: el servidor respondió HTTP ${http[1]}`;
  if (c === 'sin respuesta') return 'Habbui Studio no ha contestado: recarga el juego';
  if (/remitente no permitido|operaci/i.test(c)) return 'Studio no acepta esta petición desde esta página';
  return c || 'error desconocido';
}

interface Done { type: 'habbui:rpc:done'; id: string; channel?: string; ok: boolean; result?: unknown; error?: string }

const waiting = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void; timer: number }>();
const listeners = new Set<() => void>();
let listening = false;
let seq = 0;
let channel = '';

/** Canal de esta build (lo inyecta el build en `content.ts`). */
export function configureRpc(opts: { channel: string }) { channel = opts.channel; }

function listen() {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (ev: MessageEvent) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (d?.channel !== channel) return;
    if (d?.type === 'habbui:rpc:done' && typeof d.id === 'string') {
      const w = waiting.get(d.id);
      if (!w) return;
      waiting.delete(d.id);
      clearTimeout(w.timer);
      const done = d as Done;
      done.ok ? w.resolve(done.result) : w.reject(new HostError(done.error ?? 'error desconocido'));
    } else if (d?.type === 'habbui:rpc:event' && d.name === 'changed') {
      for (const cb of listeners) { try { cb(); } catch { /* un oyente roto no afecta a los demás */ } }
    }
  });
}

/** Llama a una operación del service worker. */
export function rpc<T = unknown>(op: string, args: unknown[] = [], timeout = TIMEOUT): Promise<T> {
  listen();
  return new Promise<T>((resolve, reject) => {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${++seq}`;
    const timer = window.setTimeout(() => { waiting.delete(id); reject(new HostError('timeout')); }, timeout);
    waiting.set(id, { resolve, reject, timer });
    window.postMessage({ type: 'habbui:rpc', id, channel, op, args }, location.origin);
  });
}

/** Descarga de la tabla de nombres de Sulek (el SDK la usa como `globalThis.__habbuiFetch`). */
export const rpcFetch = (url: string) => rpc<string>('fetch', [url]);

export function createModuleHost(): ModuleHost {
  return {
    install: (req) => rpc('install', [req]),
    uninstall: (id) => rpc<void>('uninstall', [id]).then(() => undefined),
    list: () => rpc('list'),
    checkUpdates: () => rpc('checkUpdates'),
    // El service worker abre la ventana de revisión y contesta `needs-review`: no es un error, falta el clic del usuario.
    applyUpdate: (id) => rpc<void>('applyUpdate', [id]).then(
      () => undefined,
      (e) => { if (e instanceof HostError && e.code === 'needs-review') return 'review' as const; throw e; },
    ),
    // Un fallo (extensión actualizada, worker sin respuesta) se propaga tal cual: NUNCA se convierte en «interruptor apagado».
    status: () => rpc<{ userScripts: boolean }>('status', [], STATUS_TIMEOUT),
    openSettings: () => rpc<void>('openSettings').then(() => undefined),
    openGuide: () => rpc<void>('openWelcome').then(() => undefined),
    onChange: (cb) => { listen(); listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
}
