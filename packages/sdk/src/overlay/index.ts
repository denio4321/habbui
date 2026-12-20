/**
 * habbui — inyecta interfaces en aplicaciones ajenas hechas con Pixi v8.
 *
 *   import { inject } from 'habbui';
 *   const ui = await inject();
 *   const p = ui.panel({ title: 'Mi mod' });
 *   p.body.append(ui.h('button', { class: 'pi-btn', onclick: () => ui.toast('hola') }, 'Probar'));
 *
 * IMPORTANTE: el script debe cargarse antes que la app (document_start) para atrapar los
 * ganchos de inicio de Pixi. Si llega tarde, solo encuentra apps publicadas en
 * window.__PIXI_APP__ / __PIXI_DEVTOOLS__, o las que le pases con register().
 */
import { adoptGlobals, getRegistry, onRenderer, register, type AnyRenderer } from './registry';
import { PixiTarget } from './target';
import { DomLayer, type DomLayerOptions, type AnchorOptions, type Anchor } from './dom-layer';
import { PixiLayer, type PixiLayerOptions } from './pixi-layer';
import { h, createPanel, createToaster, UI_CSS, type PanelOptions, type Panel } from './ui';
import { defineTapState } from '../define-tap';
import type { Container } from 'pixi.js';

// Instalar los ganchos en cuanto se evalúa el módulo: cuanto antes, mejor.
getRegistry();

export { PixiTarget, DomLayer, PixiLayer, h, register, onRenderer, adoptGlobals };
export { onApplication } from './registry';
export type { DomLayerOptions, AnchorOptions, Anchor, PixiLayerOptions, PanelOptions, Panel };
export { DragHub, DRAG_CURSORS } from './drag';
/** @internal Para pruebas. */
export { destroyTree } from './destroy';
export { findParkPoint } from './park';
export type { ParkInput, ParkPoint } from './park';
export type { DragInfo, DragEnd, DragOptions, DeactivateReason, DragCursor, DragHandle, DragEnv } from './drag';
export type { Point, Rect, DiscoveredClasses, FrameCallback } from './target';

declare const __HABBUI_VERSION__: string | undefined;
/** Versión del SDK (la del paquete). Antes de 0.4.3 valía siempre '0.1.0'. */
export const VERSION: string = typeof __HABBUI_VERSION__ === 'string' ? __HABBUI_VERSION__ : '0.0.0-dev';

export interface WaitOptions {
  /** ms antes de rendirse. Por defecto 30000. 0 = sin límite. */
  timeout?: number;
  /** Elegir entre varios renderers. Por defecto, el primero que pinta en un canvas del DOM. */
  filter?: (target: PixiTarget) => boolean;
  signal?: AbortSignal;
}

/**
 * Espera a que haya un renderer de Pixi v8 pintando en un canvas visible de la página
 * y resuelve tras su primer fotograma (con la escena ya disponible).
 */
export function waitForPixi(opts: WaitOptions = {}): Promise<PixiTarget> {
  const { timeout = 30000, filter, signal } = opts;
  return new Promise((resolve, reject) => {
    const cleanups: Array<() => void> = [];
    let done = false;
    const finish = (err: unknown, t?: PixiTarget) => {
      if (done) return;
      done = true;
      for (const c of cleanups) c();
      err ? reject(err) : resolve(t!);
    };

    const watch = (r: AnyRenderer, version: string) => {
      const t = PixiTarget.for(r, version);
      const check = () => {
        if (done) return;
        const c: any = t.canvas;
        if (typeof HTMLCanvasElement === 'undefined' || !(c instanceof HTMLCanvasElement) || !c.isConnected) return;
        if (!t.stage) return;
        if (filter && !filter(t)) return;
        finish(null, t);
      };
      cleanups.push(t.afterRender(check));
    };
    cleanups.push(onRenderer(watch));

    // Por si la app se publica en globals después de cargar nosotros (inyección tardía).
    const poll = setInterval(adoptGlobals, 250);
    cleanups.push(() => clearInterval(poll));

    if (timeout > 0) {
      const id = setTimeout(() => {
        const reg = getRegistry();
        const hint = reg.renderers.size
          ? `Hay ${reg.renderers.size} renderer(s) pero ninguno pinta en un canvas del DOM que pase el filtro.`
          : defineTapState()?.installedLate || reg.createdLate
            ? 'habbui cargó demasiado tarde para ver arrancar la app: cárgalo en document_start (Habbui Studio lo hace con early.js) o usa register(app).'
            : reg.hooksInstalledLate
            ? 'Pixi ya estaba cargado cuando llegó habbui: inyéctalo en document_start o usa register(app).'
            : 'No ha arrancado ninguna app de Pixi v8 (probé __PIXI_APP_INIT__, __PIXI_APP__/devtools y el toque a Object.defineProperty; ¿es v8?). Prueba register(app).';
        finish(new Error(`[habbui] Tiempo agotado esperando a Pixi. ${hint}`));
      }, timeout);
      cleanups.push(() => clearTimeout(id));
    }
    if (signal) {
      const onAbort = () => finish(signal.reason ?? new Error('aborted'));
      if (signal.aborted) onAbort();
      signal.addEventListener('abort', onAbort, { once: true });
      cleanups.push(() => signal.removeEventListener('abort', onAbort));
    }
  });
}

export interface InjectOptions extends WaitOptions, DomLayerOptions {
  /** Usar un renderer/app concreto en lugar de esperar. */
  target?: PixiTarget | AnyRenderer | { renderer: AnyRenderer };
}

export interface Injection {
  readonly target: PixiTarget;
  readonly dom: DomLayer;
  /** Capa Pixi nativa (se crea al pedirla). */
  readonly pixi: PixiLayer;
  /** Atajo a target.stage. */
  readonly stage: Container | undefined;
  h: typeof h;
  panel(opts?: PanelOptions): Panel;
  /** Pega un elemento DOM a un objeto de Pixi. */
  anchor(el: HTMLElement, node: Container, opts?: AnchorOptions): Anchor;
  /** Etiqueta de texto pegada a un objeto (p.ej. encima de un personaje). */
  tag(node: Container, text: string, opts?: AnchorOptions): Anchor & { set(text: string): void };
  toast(message: string, ms?: number): void;
  /** Ejecuta fn en cada fotograma, después de pintar. */
  onFrame(fn: (t: PixiTarget) => void): () => void;
  destroy(): void;
}

/** Espera a Pixi (o usa el que le des) y monta la capa DOM. */
export async function inject(opts: InjectOptions = {}): Promise<Injection> {
  const target = await resolveTarget(opts);
  await domReady();
  const dom = new DomLayer(target, { ...opts, css: UI_CSS + (opts.css ?? '') });
  let pixiLayer: PixiLayer | undefined;
  const toast = createToaster(dom.frame);
  const offs: Array<() => void> = [];

  const injection: Injection = {
    target,
    dom,
    get pixi() { return (pixiLayer ??= new PixiLayer(target)); },
    get stage() { return target.stage; },
    h,
    panel: (o) => createPanel(dom.frame, o),
    anchor: (el, node, o) => dom.anchor(el, node, o),
    tag(node, text, o) {
      const el = h('div', { class: 'pi-tag pi-passthrough' }, text);
      const a = dom.anchor(el, node, { bounds: [0.5, 0], offset: { x: 0, y: -4 }, ...o });
      return Object.assign(a, { set: (t: string) => { el.textContent = t; } });
    },
    toast,
    onFrame: (fn) => { const off = target.afterRender(fn); offs.push(off); return off; },
    destroy() {
      for (const off of offs) off();
      pixiLayer?.destroy();
      dom.destroy();
    },
  };
  return injection;
}

async function resolveTarget(opts: InjectOptions): Promise<PixiTarget> {
  const t = opts.target as any;
  if (!t) return waitForPixi(opts);
  if (t instanceof PixiTarget) return t;
  const r = t.renderer ?? t;
  register(t.renderer ? t : r);
  const target = PixiTarget.for(r, getRegistry().version);
  if (!target.stage) {
    // Esperar al primer fotograma para tener la escena.
    await new Promise<void>((res) => { const off = target.afterRender(() => { queueMicrotask(off); res(); }); });
  }
  return target;
}

function domReady(): Promise<void> {
  if (document.readyState !== 'loading') return Promise.resolve();
  return new Promise((r) => document.addEventListener('DOMContentLoaded', () => r(), { once: true }));
}
