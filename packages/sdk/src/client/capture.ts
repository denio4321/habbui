/**
 * Captura del cliente de Habbo sin `__habboAirLauncher` (build 126+): una clase llamada "HabboAir" se
 * nombra con defineProperty(ctor, 'name', ...) al evaluarse el bundle; envolvemos su `initialize` para
 * quedarnos con la instancia raíz (la que cuelga del stage de Flash).
 */
import { onDefine, onDefineIfInstalled, type DefineListener } from '../define-tap';
import { isApplication } from '../overlay/registry';

type Any = any;
const CLIENT = Symbol.for('habbui.client');
const REGISTRY = Symbol.for('habbui.registry');
const WRAPPED = Symbol.for('habbui.captureWrapped');
let installed = false;

/** Captura HabboAir; instala el toque de defineProperty si no está. Llamar en document_start. */
export function installClientCapture(): void {
  if (installed) return;
  installed = true;
  onDefine(onHabboAir);
}

/** Para la evaluación del SDK: se suscribe solo si early.js ya puso el toque; nunca envuelve un builtin por su cuenta. */
export function attachClientCapture(): void {
  if (installed) return;
  if (onDefineIfInstalled(onHabboAir)) installed = true;
}

const onHabboAir: DefineListener = (o, p, d) => {
  if (p !== 'name' || typeof o !== 'function' || (d as Any)?.value !== 'HabboAir') return;
  const proto = o.prototype;
  const init = proto?.initialize;
  if (typeof init !== 'function' || init[WRAPPED]) return;
  const wrapped = function (this: Any, ...args: Any[]) {
    (globalThis as Any)[CLIENT] = { root: this };
    return init.apply(this, args);
  };
  (wrapped as Any)[WRAPPED] = true;
  Object.defineProperty(proto, 'initialize', { value: wrapped, writable: true, configurable: true, enumerable: false });
};

/** Instancia raíz de HabboAir de una ventana (global heredado o captura temprana). */
export function clientRootOf(win: Any): Any | null {
  try { return win?.__habboAirLauncher?.habboAir ?? win?.[CLIENT]?.root ?? null; } catch { return null; }
}

/** Stage de Flash del cliente. */
export function flashStageOf(win: Any): Any | null {
  try {
    const legacy = win?.__habboAirLauncher?.stage;
    if (legacy) return legacy;
    const root = clientRootOf(win);
    return root?.stage ?? root?.parent ?? null;
  } catch { return null; }
}

/** Application de Pixi del cliente: la más reciente que pinta en un canvas conectado, si no la última con renderer. */
export function pixiAppOf(win: Any): Any | null {
  try {
    const legacy = win?.__habboAirLauncher?.application;
    if (isApplication(legacy)) return legacy;
    const apps: Any[] = [...(win?.[REGISTRY]?.apps ?? [])].reverse();
    let withRenderer: Any = null;
    for (const a of apps) {
      try {
        const r = a.renderer;
        if (!r) continue;
        withRenderer ??= a;
        const c = r.canvas;
        if (c && c.isConnected) return a;
      } catch { /* app destruida */ }
    }
    return withRenderer;
  } catch { return null; }
}
