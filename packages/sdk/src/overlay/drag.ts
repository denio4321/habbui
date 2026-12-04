/**
 * Arrastre de objetos dibujados (Pixi) sobre la pantalla del cliente, sin depender de los eventos federados de Pixi
 * ni de `eventMode`: escucha en la ventana, en captura, y decide con su propia prueba de impacto.
 *
 * Regla que no se rompe: una pulsación que no cae en ningún asa no se toca (ni stopPropagation, ni preventDefault, ni callbacks).
 */
import type { Container } from 'pixi.js';
import type { PixiTarget, Point } from './target';
import { globalToLocalDelta } from '../client/transform';

export interface DragInfo {
  /** Puntero en coordenadas globales de Pixi (las de getBounds y PixiTarget.fromClient). */
  readonly x: number;
  readonly y: number;
  /** Desplazamiento desde el inicio, en px globales. */
  readonly dx: number;
  readonly dy: number;
  /** Mismo desplazamiento en coordenadas del padre del objeto: px de sala (zoom 1) si cuelga de la capa de la sala. */
  readonly local: { readonly dx: number; readonly dy: number };
  /** Para que el módulo haga su propio pick (baldosa…). */
  readonly clientX: number;
  readonly clientY: number;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly pointerType: string;
  readonly native: PointerEvent | null;
}
export interface DragEnd extends DragInfo { readonly cancelled: boolean }

/** Por qué un asa dejó de ser el control activo. */
export type DeactivateReason = 'escape' | 'press' | 'blur' | 'hidden' | 'disabled';

export interface DragOptions {
  /** Prueba de impacto en coordenadas globales. Por defecto: caja global (getBounds) ampliada `pad` px. */
  hit?: (p: Point) => boolean;
  /** Margen de la caja por defecto, px globales. Por defecto 4. */
  pad?: number;
  /** Cursor grab/grabbing al pasar y al arrastrar. Por defecto true. */
  cursor?: boolean;
  /** Devuelve false para no quedarse con la pulsación (llega al juego intacta). */
  onStart?(d: DragInfo): void | false;
  onMove?(d: DragInfo): void;
  onEnd?(d: DragEnd): void;
  /** Teclas mientras el objeto es el control activo (se pulsó y no se ha pulsado otra cosa). true = consumida. */
  onKey?(e: KeyboardEvent): boolean | void;
  /**
   * El objeto deja de ser el control activo: Escape, una pulsación en otro sitio, la ventana pierde el foco, ya no se
   * ve o `enabled = false`. No se llama al destruir el asa ni al desactivar el módulo. Con 'escape', devolver false lo
   * mantiene activo (la tecla se consume igual).
   */
  onDeactivate?(reason: DeactivateReason): void | false;
}

export interface DragHandle {
  readonly node: Container;
  enabled: boolean;
  readonly dragging: boolean;
  readonly active: boolean;
  /**
   * ¿Una pulsación en (clientX, clientY) sería de este objeto? Mismas reglas que el arrastre.
   * Útil si otra herramienta escucha también en la ventana: consúltalo para no pisarla.
   */
  hits(clientX: number, clientY: number): boolean;
  destroy(): void;
}

export interface DragEnv {
  win: { addEventListener: Function; removeEventListener: Function };
  canvas: { focus?(): void; setPointerCapture?(id: number): void; releasePointerCapture?(id: number): void };
  toGlobal(clientX: number, clientY: number): Point;
  isShown(node: Container): boolean;
  setCursor(kind: 'grab' | 'grabbing' | null): void;
  now(): number;
  dispose?(): void;
}

const EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture',
  'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup'] as const;
const SWALLOW_MS = 500;

function stop(e: Event) { e.stopImmediatePropagation(); e.stopPropagation(); if (e.cancelable) e.preventDefault(); }
/** El objetivo real: en la ventana, un campo dentro de una shadow root abierta aparece como su anfitrión. */
const editable = (e: Event) => {
  const t: any = (typeof e.composedPath === 'function' && e.composedPath()[0]) || e.target;
  return !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
};
/** Un fallo en código de módulo no puede dejar el hub colgado. */
function guard<T>(fn: () => T): T | undefined {
  try { return fn(); } catch (e) { try { console.error('[habbui] drag:', e); } catch { /* sin consola */ } return undefined; }
}

interface H { node: Container; opts: DragOptions; enabled: boolean; handle: DragHandle }
interface Drag { h: H; id: number; start: Point; last: DragInfo }

export class DragHub {
  #env: DragEnv;
  #handles: H[] = [];
  #drag: Drag | null = null;
  #active: H | null = null;
  #swallowUntil = 0;
  /** Puntero cuyo arrastre se canceló con el botón aún pulsado: su suelta no debe llegar al juego. */
  #held: number | null = null;
  #eaten = new Set<string>();
  #cursor: 'grab' | 'grabbing' | null = null;
  #listening = false;
  #disposed = false;
  #onEvent = (e: Event) => this.#on(e);
  #onBlur = () => { if (this.#drag) this.#end(true); this.#held = null; this.#drop('blur'); };

  constructor(env: DragEnv) { this.#env = env; }

  /** Entorno real: ventana del cliente, canvas del renderer y cursor por hoja de estilo. */
  static envFor(t: PixiTarget): DragEnv {
    const canvas = t.canvas;
    const doc = canvas.ownerDocument;
    const win = doc.defaultView!;
    let style: HTMLStyleElement | null = null;
    return {
      win,
      canvas,
      toGlobal: (x, y) => t.fromClient({ x, y }),
      isShown: (n) => t.isShown(n),
      now: () => performance.now(),
      setCursor(kind) {
        const root = doc.documentElement;
        if (!kind) { root.removeAttribute('data-habbui-cursor'); return; }
        // El cliente reescribe el cursor en línea del canvas en cada fotograma: solo gana una regla con !important.
        if (!style) {
          style = doc.createElement('style');
          style.textContent = 'html[data-habbui-cursor="grab"] canvas{cursor:grab!important}html[data-habbui-cursor="grabbing"] canvas{cursor:grabbing!important}';
          (doc.head ?? root).appendChild(style);
        }
        root.setAttribute('data-habbui-cursor', kind);
      },
      dispose() { style?.remove(); style = null; doc.documentElement.removeAttribute('data-habbui-cursor'); },
    };
  }

  add(node: Container, opts: DragOptions = {}): DragHandle {
    const hub = this;
    const h: H = {
      node, opts, enabled: true,
      handle: {
        node,
        get enabled() { return h.enabled; },
        set enabled(v: boolean) { h.enabled = !!v; if (!v) hub.#deactivate(h, 'disabled'); },
        get dragging() { return hub.#drag?.h === h; },
        get active() { return hub.#active === h; },
        hits: (cx, cy) => !!hub.#pickAt(cx, cy, h),
        destroy: () => hub.#remove(h),
      },
    };
    this.#handles.push(h);
    if (!this.#listening && !this.#disposed) this.#listen();
    return h.handle;
  }

  dispose() {
    this.#disposed = true;
    for (const h of [...this.#handles]) this.#remove(h);
    this.#env.dispose?.();
  }

  #listen() {
    this.#listening = true;
    for (const t of EVENTS) this.#env.win.addEventListener(t, this.#onEvent, true);
    this.#env.win.addEventListener('blur', this.#onBlur);
  }
  #unlisten() {
    this.#listening = false;
    for (const t of EVENTS) this.#env.win.removeEventListener(t, this.#onEvent, true);
    this.#env.win.removeEventListener('blur', this.#onBlur);
  }

  #deactivate(h: H, reason?: DeactivateReason) {
    if (this.#drag?.h === h) this.#end(true);
    if (this.#active === h) { if (reason) this.#drop(reason); else this.#active = null; }
  }

  /** `#active` se limpia antes del callback: si este destruye o desactiva el asa, no pasa nada. */
  #drop(reason: DeactivateReason) {
    const a = this.#active;
    if (!a) return;
    this.#active = null;
    const r = guard(() => a.opts.onDeactivate?.(reason));
    if (reason === 'escape' && r === false && this.#active === null && this.#handles.includes(a) && this.#candidate(a)) this.#active = a;
  }

  #remove(h: H) {
    const i = this.#handles.indexOf(h);
    if (i < 0) return;
    this.#deactivate(h);
    this.#handles.splice(i, 1);
    if (!this.#handles.length) {
      this.#unlisten();
      this.#eaten.clear();
      this.#swallowUntil = 0;
      this.#held = null;
      this.#setCursor(null);
    }
  }

  #setCursor(k: 'grab' | 'grabbing' | null) {
    if (k === this.#cursor) return;
    this.#cursor = k;
    guard(() => this.#env.setCursor(k));
  }

  #candidate(h: H): boolean {
    return h.enabled && !(h.node as any).destroyed && !!guard(() => this.#env.isShown(h.node));
  }

  #hitsHandle(h: H, p: Point): boolean {
    if (!this.#candidate(h)) return false;
    return !!guard(() => {
      if (h.opts.hit) return !!h.opts.hit(p);
      const b = (h.node as any).getBounds();
      if (!b || !(b.width > 0)) return false;
      const pad = h.opts.pad ?? 4;
      return p.x >= b.x - pad && p.x <= b.x + b.width + pad && p.y >= b.y - pad && p.y <= b.y + b.height + pad;
    });
  }

  /** El asa más reciente que cae bajo el punto. `only`: probar solo ese. */
  #pick(p: Point, only?: H): H | null {
    if (only) return this.#hitsHandle(only, p) ? only : null;
    for (let i = this.#handles.length - 1; i >= 0; i--) if (this.#hitsHandle(this.#handles[i], p)) return this.#handles[i];
    return null;
  }
  #pickAt(cx: number, cy: number, only: H): H | null {
    const p = guard(() => this.#env.toGlobal(cx, cy));
    return p ? this.#pick(p, only) : null;
  }

  #info(h: H, e: PointerEvent | null, p: Point, start: Point, src?: { clientX: number; clientY: number }): DragInfo {
    const dx = p.x - start.x, dy = p.y - start.y;
    const m = (h.node as any).parent?.worldTransform;
    const l = m ? globalToLocalDelta(m, dx, dy) : { x: dx, y: dy };
    return {
      x: p.x, y: p.y, dx, dy, local: { dx: l.x, dy: l.y },
      clientX: e?.clientX ?? src?.clientX ?? 0, clientY: e?.clientY ?? src?.clientY ?? 0,
      shiftKey: !!e?.shiftKey, altKey: !!e?.altKey, ctrlKey: !!e?.ctrlKey,
      pointerType: e?.pointerType ?? 'mouse', native: e,
    };
  }

  #on(e: Event) {
    const env = this.#env;
    switch (e.type) {
      case 'pointerdown': return this.#down(e as PointerEvent);
      case 'pointermove': {
        const pe = e as PointerEvent, d = this.#drag;
        if (d) {
          stop(e);
          if (pe.pointerId !== d.id) return;
          const p = guard(() => env.toGlobal(pe.clientX, pe.clientY));
          if (!p) return;
          d.last = this.#info(d.h, pe, p, d.start);
          guard(() => d.h.opts.onMove?.(d.last));
          return;
        }
        if (pe.target === (env.canvas as any)) {
          // Este camino corre en cada movimiento del ratón: sin asas a la vista no se mide nada.
          if (!this.#handles.some((h) => h.opts.cursor !== false && this.#candidate(h))) { this.#setCursor(null); return; }
          const p = guard(() => env.toGlobal(pe.clientX, pe.clientY));
          const h = p ? this.#pick(p) : null;
          this.#setCursor(h && h.opts.cursor !== false ? 'grab' : null);
        }
        return;
      }
      case 'pointerup': case 'pointercancel': case 'lostpointercapture': {
        const d = this.#drag;
        if (!d) {
          if (e.type !== 'lostpointercapture' && this.#held !== null && (e as PointerEvent).pointerId === this.#held) {
            stop(e); this.#held = null; this.#swallowUntil = env.now() + SWALLOW_MS;
          }
          return;
        }
        stop(e);
        if ((e as PointerEvent).pointerId !== d.id) return;
        this.#end(e.type !== 'pointerup', true);
        return;
      }
      case 'mousedown': case 'mouseup': case 'click': case 'dblclick':
        if (this.#drag || this.#held !== null || env.now() < this.#swallowUntil) stop(e);
        return;
      case 'mousemove':
        if (this.#drag) stop(e);
        return;
      case 'keydown': return this.#keydown(e as KeyboardEvent);
      case 'keyup':
        if (this.#eaten.delete((e as KeyboardEvent).code)) stop(e);
        return;
    }
  }

  #down(e: PointerEvent) {
    const env = this.#env;
    this.#swallowUntil = 0;
    this.#held = null;   // una pulsación nueva termina cualquier tragado pendiente
    if (this.#drag) { stop(e); return; }
    if (e.button !== 0 || e.target !== (env.canvas as any) || e.isPrimary === false) { this.#drop('press'); return; }
    const p = this.#handles.some((h) => this.#candidate(h)) ? guard(() => env.toGlobal(e.clientX, e.clientY)) : null;
    const h = p ? this.#pick(p) : null;
    if (!p || !h) { this.#drop('press'); return; }
    const info = this.#info(h, e, p, p);
    try { env.canvas.focus?.(); } catch { /* sin foco */ }   // antes de onStart: si el módulo enfoca un campo suyo, gana él (el mousedown que frenamos era quien lo daba)
    let r: unknown;
    try { r = h.opts.onStart?.(info); } catch (err) { guard(() => { throw err; }); r = false; }
    if (r === false) return;
    stop(e);
    this.#drag = { h, id: e.pointerId, start: p, last: info };
    try { env.canvas.setPointerCapture?.(e.pointerId); } catch { /* puntero ya liberado */ }
    if (this.#active && this.#active !== h) this.#drop('press');
    if (this.#drag?.h !== h) return;   // el onDeactivate del anterior quitó el asa que se estaba pulsando
    this.#active = h;
    this.#setCursor('grabbing');
  }

  #end(cancelled: boolean, byPointer = false) {
    const d = this.#drag;
    if (!d) return;
    this.#drag = null;
    this.#held = byPointer ? null : d.id;   // antes de cualquier callback: el hub nunca se queda "arrastrando"
    try { this.#env.canvas.releasePointerCapture?.(d.id); } catch { /* ya liberado */ }
    this.#swallowUntil = this.#env.now() + SWALLOW_MS;
    this.#setCursor(null);
    guard(() => d.h.opts.onEnd?.({ ...d.last, cancelled }));
  }

  #keydown(e: KeyboardEvent) {
    if (this.#drag) {
      if (e.key === 'Escape') { stop(e); this.#end(true); }
      return;
    }
    const a = this.#active;
    if (!a) return;
    if (!this.#candidate(a)) { this.#drop('hidden'); return; }
    if (editable(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') { stop(e); this.#eaten.add(e.code); this.#drop('escape'); return; }
    if (guard(() => a.opts.onKey?.(e)) === true) { stop(e); this.#eaten.add(e.code); }
  }
}
