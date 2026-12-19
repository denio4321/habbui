/**
 * Habbui Studio — script de contenido. Se carga en todos los frames de la web de Habbo y solo
 * arranca en el del cliente HTML5. Registra los módulos integrados y abre el gestor.
 */
import * as Habbui from 'habbui';
// `core`: el gestor sin `habbui/modules/eval`. Los módulos de terceros llegan por la cola `__habbuiQueue` (user scripts).
import { modules, burnQueue } from 'habbui/modules/core';
import { configureRpc, createModuleHost, rpcFetch } from './module-host';
import { packetStructures } from './packet-names';
import { packetLogger } from './modules/packet-logger';
import { packetInjector } from './modules/packet-injector';

declare const __HABBUI_DEV__: boolean;
declare const __HABBUI_DEV_TOKEN__: string;
declare const __STUDIO_VERSION__: string;
/** Identificador de esta build: el puente solo atiende los mensajes de su propio canal. */
declare const __STUDIO_CHANNEL__: string;

const isClientFrame = () =>
  location.pathname.startsWith('/client/') ||
  Array.from(document.scripts).some((s) => /HabboAirLauncher/.test(s.src));

const Gs = globalThis as any;
if (isClientFrame() && Gs.__habbuiStudio && Gs.__habbuiStudio.channel !== __STUDIO_CHANNEL__) {
  // Dos copias de Studio en la misma página (p. ej. la descomprimida y la de la tienda): solo manda la primera.
  console.warn(`[habbui studio] ya hay otra copia de Studio activa en esta página (v${Gs.__habbuiStudio.version}); esta (v${__STUDIO_VERSION__}) no se carga. Desactiva una de las dos en chrome://extensions.`);
} else if (isClientFrame()) {
  const G = globalThis as any;
  G.__habbuiStudio = { version: __STUDIO_VERSION__, channel: __STUDIO_CHANNEL__ };
  configureRpc({ channel: __STUDIO_CHANNEL__ });
  // El SDK queda disponible para scripts de usuario (consola, userscripts) como window.Habbui.
  G.Habbui = { ...Habbui, modules };
  // Descargas a través del service worker (solo la tabla de nombres de Sulek): el SDK lo usa solo.
  G.__habbuiFetch ??= rpcFetch;
  // Si ya había módulos con el mismo id (recarga en caliente), register() los sustituye.
  for (const m of [packetLogger, packetInjector]) modules.register(m);
  modules.start({ packetStructures, title: 'Habbui Studio', version: __STUDIO_VERSION__, builtinIds: [packetLogger.id, packetInjector.id], host: createModuleHost(), movedModules: [{ id: 'room-inspector', name: 'El inspector de sala', url: 'https://habbui.deniolabs.dev/modules/room-inspector.js' }] }).catch((e) => console.error('[habbui studio]', e));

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
} else {
  // Los user scripts de los módulos corren en todos los frames: aquí no hay gestor, así que se quema la capacidad de
  // almacenamiento de cada elemento de la cola para que no quede ninguna sin reclamar al alcance de otro código.
  burnQueue();
}
