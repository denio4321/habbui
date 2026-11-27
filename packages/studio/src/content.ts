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

const isClientFrame = () =>
  location.pathname.startsWith('/client/') ||
  Array.from(document.scripts).some((s) => /HabboAirLauncher/.test(s.src));

if (isClientFrame()) {
  // El SDK queda disponible para scripts de usuario (consola, userscripts) como window.Habbui.
  (globalThis as any).Habbui ??= { ...Habbui, modules };
  for (const m of [packetLogger, packetInjector, roomInspector]) modules.register(m);
  modules.start({ packetNames, title: 'Habbui Studio' }).catch((e) => console.error('[habbui studio]', e));
}
