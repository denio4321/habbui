/**
 * Capa dentro de la propia escena de Pixi, siempre encima de todo lo del anfitrión.
 * Se construye con la clase Container DEL ANFITRIÓN (ver PixiTarget.classes()).
 * Útil cuando el DOM no vale: canvas a pantalla completa, capturas del canvas,
 * o elementos que deben quedar debajo de un filtro/máscara del juego.
 */
import type { Container } from 'pixi.js';
import type { PixiTarget } from './target';
import { destroyTree } from './destroy';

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
    this.container = c;

    const ensure = () => {
      const root: any = target.stage;
      if (!root || c.destroyed) return;
      const kids = root.children;
      if (c.parent !== root || (opts.keepOnTop !== false && kids[kids.length - 1] !== c)) root.addChild(c);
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
