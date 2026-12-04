import type { Container } from 'pixi.js';
import { destroyTree } from './destroy';

/** Capa Pixi de un módulo, dentro de la capa compartida que va encima del juego. Se quita al desactivar el módulo. */
export interface ModuleLayer {
  /** Contenedor con la clase Container del cliente: añade aquí lo que dibujes. */
  readonly container: Container;
  /** La pone encima de las demás capas de módulos (p. ej. al pulsar una ventana). */
  raise(): void;
  /** La quita y libera lo que dibujó. No hace falta llamarla: se llama sola al desactivar el módulo. */
  destroy(): void;
}

/** Hijo de la capa compartida (nunca de la escena): así no compite con ella en el control por fotograma de "encima". */
export function createModuleLayer(shared: () => Container, C: new () => Container, label: string): ModuleLayer {
  const c: any = new C();
  c.label = label;
  c.eventMode = 'passive';
  (shared() as any).addChild(c);
  return {
    container: c,
    raise() {
      if (c.destroyed) return;
      const s: any = shared();
      if (c.parent !== s || s.children[s.children.length - 1] !== c) s.addChild(c);
    },
    destroy() { if (!c.destroyed) destroyTree(c); },
  };
}
