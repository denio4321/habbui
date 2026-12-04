/**
 * Capa dentro de la propia escena de Pixi, siempre encima de todo lo del anfitrión.
 * Se construye con la clase Container DEL ANFITRIÓN (ver PixiTarget.classes()).
 * Útil cuando el DOM no vale: canvas a pantalla completa, capturas del canvas,
 * o elementos que deben quedar debajo de un filtro/máscara del juego.
 */
import type { Container } from 'pixi.js';
import type { PixiTarget } from './target';
import { destroyTree } from './destroy';

/** Marca común a todas las copias del SDK: las capas que se mantienen encima no se adelantan entre ellas. */
const ON_TOP = Symbol.for('habbui.pixiLayer.onTop');

export interface PixiLayerOptions {
  label?: string;
  /** Mantener la capa como último hijo de la raíz en cada fotograma. Por defecto true. */
  keepOnTop?: boolean;
}

export class PixiLayer {
  readonly container: Container;
  private off: () => void;

  constructor(readonly target: PixiTarget, opts: PixiLayerOptions = {}) {
    const C = target.containerClass();
    const c: any = new C();
    c.label = opts.label ?? 'habbui:layer';
    c.zIndex = Number.MAX_SAFE_INTEGER;
    c.eventMode = 'passive';
    c[ON_TOP] = opts.keepOnTop !== false;
    this.container = c;

    const ensure = () => {
      const root: any = target.stage;
      if (!root || c.destroyed) return;
      if (c.parent !== root) { root.addChild(c); return; }
      if (opts.keepOnTop === false) return;
      // Basta con que solo haya capas hermanas por encima: moverse cambia la estructura y Pixi rehace las instrucciones.
      const kids = root.children;
      for (let i = kids.length - 1; i >= 0; i--) {
        if (kids[i] === c) return;
        if (!kids[i][ON_TOP]) { root.addChild(c); return; }
      }
    };
    ensure();
    this.off = target.beforeRender(ensure);
  }

  add<T extends Container>(...children: T[]): T { return (this.container as any).addChild(...children); }

  remove<T extends Container>(...children: T[]): void { (this.container as any).removeChild(...children); }

  destroy(): void {
    this.off();
    destroyTree(this.container);
  }
}
