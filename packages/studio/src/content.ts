/**
 * Habbui Studio — script de contenido. Se carga en todos los frames de la web de Habbo y solo
 * arranca en el del cliente HTML5. Registra los módulos integrados y abre el gestor.
 */
import * as Habbui from 'habbui';
import { modules } from 'habbui/modules';
import { packetNames } from './packet-names';
import { packetLogger } from './modules/packet-logger';
import { packetInjector } from './modules/packet-injector';
import { roomInspector } from './modules/room-inspector';

declare const __HABBUI_DEV__: boolean;
declare const __HABBUI_DEV_TOKEN__: string;

const isClientFrame = () =>
  location.pathname.startsWith('/client/') ||
  Array.from(document.scripts).some((s) => /HabboAirLauncher/.test(s.src));

if (isClientFrame()) {
  const G = globalThis as any;
  // El SDK queda disponible para scripts de usuario (consola, userscripts) como window.Habbui.
  G.Habbui = { ...Habbui, modules };
  // Descargas a través del service worker de Studio (solo la tabla de nombres de Sulek): el SDK lo usa solo.
  if (!G.__habbuiFetch) {
    let seq = 0;
    G.__habbuiFetch = (url: string) => new Promise<string>((resolve, reject) => {
      const id = `${Date.now()}-${++seq}`;
      const done = (ev: MessageEvent) => {
        if (ev.source !== window || ev.data?.type !== 'habbui:fetch:done' || ev.data.id !== id) return;
        window.removeEventListener('message', done);
        ev.data.ok ? resolve(ev.data.text) : reject(new Error(ev.data.error ?? 'fetch'));
      };
      window.addEventListener('message', done);
      window.postMessage({ type: 'habbui:fetch', id, url }, location.origin);
      setTimeout(() => { window.removeEventListener('message', done); reject(new Error('timeout')); }, 15000);
    });
  }
  // Si ya había módulos con el mismo id (recarga en caliente), register() los sustituye.
  for (const m of [packetLogger, packetInjector, roomInspector]) modules.register(m);
  modules.start({ packetNames, title: 'Habbui Studio' }).catch((e) => console.error('[habbui studio]', e));

  // Solo en `npm run dev`: recibir el código nuevo y ejecutarlo sin recargar el juego.
  if (__HABBUI_DEV__ && !G.__habbuiDevListener) {
    G.__habbuiDevListener = true;
    // El código nuevo trae el mismo token: es la misma sesión de `npm run dev`.
    const token = __HABBUI_DEV_TOKEN__;
    addEventListener('message', (e: MessageEvent) => {
      const d = e.data;
      if (e.source !== window || d?.type !== 'habbui:hot' || typeof d.code !== 'string' || d.token !== token) return;
      try {
        (0, eval)(d.code);
        console.log('%c[habbui dev] módulos recargados', 'color:#7be0b0');
      } catch (err) {
        console.error('[habbui dev] la versión nueva falló al cargar', err);
      }
    });
  }
}
