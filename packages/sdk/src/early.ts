/**
 * habbui/early — captura temprana del cliente de Habbo (build 126+, sin __habboAirLauncher ni ganchos de Pixi).
 * Cárgalo en document_start y llama a installEarlyCapture() antes de que corra el bundle del cliente.
 * Sin efectos al evaluarse: solo instala cuando se llama.
 */
import { onDefine } from './define-tap';
import { getRegistry } from './overlay/registry';
import { installClientCapture } from './client/capture';

export function installEarlyCapture(): void {
  onDefine(() => {}); // asegura el toque aunque nadie más se suscriba
  getRegistry();
  installClientCapture();
}
export { clientRootOf, flashStageOf, pixiAppOf } from './client/capture';
export { defineTapState } from './define-tap';
