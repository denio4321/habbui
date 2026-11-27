/**
 * Capa DOM encima del canvas de Pixi.
 *
 * - Vive en un Shadow DOM: el CSS de la página no la toca y el nuestro no se escapa.
 * - Un "frame" sigue al canvas (posición y tamaño) en cada fotograma, scroll y resize.
 * - La capa no recibe clics (pointer-events: none); solo los elementos interactivos de dentro,
 *   así que el juego sigue recibiendo todo lo que no cae sobre la interfaz.
 * - Los eventos que nacen dentro de la interfaz no llegan a los listeners del anfitrión
 *   (teclas de atajo del juego, rueda, hover de Pixi...), salvo los de "soltar", para que
 *   un arrastre del juego que termine encima de un panel no se quede colgado.
 */
import type { Container } from 'pixi.js';
import type { PixiTarget, Point } from './target';

export interface DomLayerOptions {
  /** Recortar lo que salga del canvas. Por defecto false. */
  clip?: boolean;
  /** z-index del host. Por defecto el máximo. */
  zIndex?: number;
  /** Bloquear que los eventos de la interfaz lleguen a la página. Por defecto true. */
  isolateEvents?: boolean;
  /** CSS extra para el shadow root. */
  css?: string;
}

export interface AnchorOptions {
  /** Punto local del objeto a seguir (en sus coordenadas). Por defecto (0,0). Ignorado con `bounds`. */
  local?: Point;
  /** Seguir un punto de los bounds globales: [0..1, 0..1]. P.ej. [0.5, 0] = centro arriba. */
  bounds?: [number, number];
  /** Qué punto del elemento se pega al objetivo: [0..1, 0..1]. Por defecto [0.5, 1] (centro abajo). */
  align?: [number, number];
  /** Desplazamiento extra en px CSS. */
  offset?: Point;
  /** Escalar el elemento con el zoom del objeto en pantalla. Por defecto false. */
  scale?: boolean | { min?: number; max?: number };
  /** Ocultar si el objeto no está visible o sale de la escena. Por defecto true. */
  hideWhenHidden?: boolean;
  /** Quitar el elemento del DOM si el objeto se destruye. Por defecto true. */
  removeOnDestroy?: boolean;
}

export interface Anchor {
  readonly element: HTMLElement;
  target: Container;
  options: AnchorOptions;
  update(): void;
  destroy(): void;
}

const BASE_CSS = `
:host { all: initial; }
.pi-frame { position: fixed; left: 0; top: 0; width: 0; height: 0; pointer-events: none;
  font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; color: #eef1f5; }
.pi-frame.clip { overflow: hidden; }
.pi-frame > * { pointer-events: auto; }
.pi-frame > .pi-anchor { position: absolute; left: 0; top: 0; will-change: transform; }
.pi-passthrough, .pi-frame > .pi-passthrough { pointer-events: none; user-select: none; -webkit-user-select: none; }
.pi-frame.pi-hidden > .pi-panel, .pi-frame.pi-hidden > .pi-toasts { display: none !important; }
`;

/** Eventos que no dejamos salir de la interfaz. Los de soltar/cancelar salen siempre. */
const ISOLATED = [
  'pointerdown', 'pointermove', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave',
  'mousedown', 'mousemove', 'mouseover', 'mouseout', 'click', 'dblclick', 'auxclick', 'contextmenu',
  'wheel', 'touchstart', 'touchmove', 'keydown', 'keyup', 'keypress', 'input', 'beforeinput',
  'copy', 'cut', 'paste', 'dragstart', 'drop', 'focusin', 'focusout',
];

export class DomLayer {
  readonly host: HTMLElement;
  readonly shadow: ShadowRoot;
  /** Contenedor que coincide con el canvas. Mete aquí tus elementos. */
  readonly frame: HTMLDivElement;
  private anchors = new Set<AnchorImpl>();
  private lastRect = '';
  private offs: Array<() => void> = [];
  private ro?: ResizeObserver;

  constructor(readonly target: PixiTarget, opts: DomLayerOptions = {}) {
    this.host = document.createElement('habbui-layer');
    this.host.style.cssText =
      `position:fixed;inset:0;pointer-events:none;z-index:${opts.zIndex ?? 2147483647};display:block;contain:layout style;`;
    this.shadow = this.host.attachShadow({ mode: 'open' });
    this.addCss(BASE_CSS + (opts.css ?? ''));
    this.frame = document.createElement('div');
    this.frame.className = 'pi-frame' + (opts.clip ? ' clip' : '');
    this.shadow.append(this.frame);

    if (opts.isolateEvents !== false) {
      const stop = (e: Event) => e.stopPropagation();
      for (const t of ISOLATED) this.shadow.addEventListener(t, stop);
    }

    this.mount();

    const sync = () => this.sync();
    this.offs.push(target.afterRender(sync));
    addEventListener('resize', sync);
    addEventListener('scroll', sync, true);
    this.offs.push(() => { removeEventListener('resize', sync); removeEventListener('scroll', sync, true); });

    const onFs = () => this.mount();
    document.addEventListener('fullscreenchange', onFs);
    this.offs.push(() => document.removeEventListener('fullscreenchange', onFs));

    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(sync);
      this.ro.observe(target.canvas);
    }
    this.sync();
  }

  /** Coloca el host en el sitio correcto: en el elemento a pantalla completa si lo hay. */
  private mount() {
    const fs = document.fullscreenElement;
    const parent = fs && fs !== this.target.canvas ? fs : document.documentElement;
    if (this.host.parentNode !== parent) parent.appendChild(this.host);
    if (fs === this.target.canvas) {
      console.warn('[habbui] El canvas en sí está a pantalla completa: el DOM encima no se puede ver. Usa la capa Pixi.');
    }
  }

  /** Recoloca el frame sobre el canvas y mueve los anclajes. Se llama solo; puedes forzarlo. */
  sync() {
    const rect = this.target.canvas.getBoundingClientRect();
    const key = `${rect.left},${rect.top},${rect.width},${rect.height}`;
    if (key !== this.lastRect) {
      this.lastRect = key;
      const s = this.frame.style;
      s.left = rect.left + 'px'; s.top = rect.top + 'px';
      s.width = rect.width + 'px'; s.height = rect.height + 'px';
    }
    for (const a of this.anchors) a.place(rect);
  }

  /**
   * Añade CSS al shadow root. Usa hojas construibles cuando puede: así no lo bloquea
   * una CSP estricta de la página (style-src sin 'unsafe-inline').
   */
  addCss(css: string): void {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      this.shadow.adoptedStyleSheets = [...this.shadow.adoptedStyleSheets, sheet];
    } catch {
      const style = document.createElement('style');
      style.textContent = css;
      this.shadow.append(style);
    }
  }

  /** Añade un elemento (o HTML) al frame. */
  add<T extends Node>(node: T): T { this.frame.append(node); return node; }

  /** Pega un elemento a un objeto de la escena; se mueve con él. */
  anchor(element: HTMLElement, target: Container, options: AnchorOptions = {}): Anchor {
    const a = new AnchorImpl(this, element, target, options);
    this.anchors.add(a);
    element.classList.add('pi-anchor');
    if (element.parentNode !== this.frame) this.frame.append(element);
    a.place(this.target.canvas.getBoundingClientRect());
    return a;
  }

  /** @internal */
  _forget(a: AnchorImpl) { this.anchors.delete(a); }

  destroy() {
    for (const off of this.offs) off();
    this.ro?.disconnect();
    for (const a of [...this.anchors]) a.destroy();
    this.host.remove();
  }
}

class AnchorImpl implements Anchor {
  constructor(
    private layer: DomLayer,
    readonly element: HTMLElement,
    public target: Container,
    public options: AnchorOptions,
  ) {}

  update() { this.place(this.layer.target.canvas.getBoundingClientRect()); }

  place(rect: DOMRect) {
    const t = this.layer.target;
    const o = this.options;
    const node: any = this.target;
    if (node.destroyed) {
      if (o.removeOnDestroy !== false) this.destroy(); else this.#show(false);
      return;
    }
    if (o.hideWhenHidden !== false && !t.isShown(node)) { this.#show(false); return; }
    this.#show(true);

    let g: Point;
    if (o.bounds) {
      const b = node.getBounds();
      g = { x: b.x + b.width * o.bounds[0], y: b.y + b.height * o.bounds[1] };
    } else {
      g = node.toGlobal(o.local ?? { x: 0, y: 0 });
    }
    const k = t.cssScale(rect);
    const x = g.x * k.x + (o.offset?.x ?? 0);
    const y = g.y * k.y + (o.offset?.y ?? 0);
    const [ax, ay] = o.align ?? [0.5, 1];

    let scalePart = '';
    if (o.scale) {
      const p0 = node.toGlobal({ x: 0, y: 0 });
      const p1 = node.toGlobal({ x: 1, y: 0 });
      let z = Math.hypot(p1.x - p0.x, p1.y - p0.y) * k.x;
      if (typeof o.scale === 'object') z = Math.min(o.scale.max ?? Infinity, Math.max(o.scale.min ?? 0, z));
      scalePart = ` scale(${z.toFixed(3)})`;
    }
    const tr = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${-ax * 100}%, ${-ay * 100}%)${scalePart}`;
    if (tr === this.#last) return; // nada que escribir: evita recalcular estilos en cada fotograma
    this.#last = tr;
    if (scalePart) this.element.style.transformOrigin = `${ax * 100}% ${ay * 100}%`;
    this.element.style.transform = tr;
  }

  #last = '';
  #shown: boolean | null = null;
  #show(v: boolean) {
    if (this.#shown === v) return;
    this.#shown = v;
    this.element.style.display = v ? '' : 'none';
  }

  destroy() {
    this.layer._forget(this);
    this.element.remove();
  }
}
