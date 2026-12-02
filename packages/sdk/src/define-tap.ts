/**
 * Toque en `Object.defineProperty` para ver las clases y objetos del cliente de Habbo (build 126+, que ya no
 * publica `__habboAirLauncher` ni llama a los ganchos de Pixi). El bundle captura el alias de defineProperty
 * al evaluarse, así que hay que instalar esto ANTES (document_start).
 *
 * Un solo envoltorio por reino: el estado vive en globalThis[Symbol.for('habbui.defineTap')] y lo comparten
 * todas las copias del SDK. Se llama primero al original y su resultado (o su excepción) pasa intacto.
 */
export type DefineListener = (o: any, p: PropertyKey, d: PropertyDescriptor) => void;
export interface DefineTapState { listeners: Set<DefineListener>; installedLate: boolean }

const G = globalThis as any;
const KEY = Symbol.for('habbui.defineTap');

export function defineTapState(): DefineTapState | undefined {
  return G[KEY];
}

function install(): DefineTapState {
  if (G[KEY]) return G[KEY];
  const state: DefineTapState = {
    listeners: new Set(),
    installedLate: typeof document !== 'undefined' && document.readyState !== 'loading',
  };
  G[KEY] = state;
  const orig = Object.defineProperty;
  const tap = function defineProperty(o: any, p: PropertyKey, d: PropertyDescriptor & ThisType<any>) {
    const res = orig(o, p, d); // si la entrada no es válida, lanza igual que el nativo
    if (state.listeners.size) {
      for (const l of [...state.listeners]) { try { l(o, p, d); } catch { /* un oyente nunca rompe la página */ } }
    }
    return res;
  };
  // El minificador renombra la función: name y length se fijan a mano para que sigan siendo los del nativo.
  try { orig(tap, 'name', { value: 'defineProperty', configurable: true }); } catch { /* sin name */ }
  try { orig(tap, 'length', { value: 3, configurable: true }); } catch { /* ya vale 3 */ }
  Object.defineProperty = tap as typeof Object.defineProperty;
  return state;
}

/** Instala el toque (una vez) y suscribe `listener`. Devuelve para darse de baja. */
export function onDefine(listener: DefineListener): () => void {
  const s = install();
  s.listeners.add(listener);
  return () => { s.listeners.delete(listener); };
}

/**
 * Suscribe solo si alguien ya instaló el toque (early.js / installEarlyCapture). No toca Object.defineProperty:
 * importar el SDK en cualquier frame (la página del hotel, con su login) no debe envolver ningún builtin.
 */
export function onDefineIfInstalled(listener: DefineListener): (() => void) | null {
  const s: DefineTapState | undefined = G[KEY];
  if (!s) return null;
  s.listeners.add(listener);
  return () => { s.listeners.delete(listener); };
}
