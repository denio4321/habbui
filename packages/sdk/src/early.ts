/**
 * habbui/early — captura temprana del cliente de Habbo (build 126+, sin __habboAirLauncher ni ganchos de Pixi).
 * Cárgalo en document_start y llama a installEarlyCapture() antes de que corra el bundle del cliente.
 * Sin efectos al evaluarse: solo instala cuando se llama (incluye los ganchos de red del puente de paquetes).
 */
import { onDefine } from './define-tap';
import { getRegistry } from './overlay/registry';
import { installClientCapture } from './client/capture';
import { installNetHooks } from './client/net-hooks';

export function installEarlyCapture(): void {
  onDefine(() => {}); // asegura el toque aunque nadie más se suscriba
  getRegistry();
  installClientCapture();
  installNetHooks(); // WebSocket, codec y send del cliente: puente de paquetes (HabboClientBridge)
}
export { clientRootOf, flashStageOf, pixiAppOf } from './client/capture';
export { defineTapState } from './define-tap';
