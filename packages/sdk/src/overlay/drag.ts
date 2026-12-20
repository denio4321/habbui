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

/** Cursores que acepta el hub (palabras clave de CSS; nada más llega a la hoja de estilo). */
export const DRAG_CURSORS = ['default', 'none', 'pointer', 'text', 'grab', 'grabbing', 'move', 'crosshair', 'not-allowed',
  'help', 'wait', 'progress', 'copy', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize', 'col-resize', 'row-resize',
  'zoom-in', 'zoom-out'] as const;
export type DragCursor = typeof DRAG_CURSORS[number];
const CURSOR_SET = new Set<string>(DRAG_CURSORS);

export interface DragOptions {
  /** Prueba de impacto en coordenadas globales. Por defecto: caja global (getBounds) ampliada `pad` px. */
  hit?: (p: Point) => boolean;
  /** Margen de la caja por defecto, px globales. Por defecto 4. */
  pad?: number;
  /**
   * Cursor al pasar por encima y mientras está pulsado. true (por defecto) o 'grab': grab y, al arrastrar, grabbing.
   * Una palabra de DRAG_CURSORS: esa siempre. Una función: se le pregunta en cada movimiento (pressed = arrastrando);
   * null o false = sin cursor propio. false: el hub nunca cambia el cursor por este objeto. Otros valores se ignoran.
   */
  cursor?: boolean | DragCursor | ((p: Point, pressed: boolean) => DragCursor | null | false);
  /**
   * El puntero pasa por encima (punto global, en cada movimiento) o se va (null). Solo cuenta el objeto de más arriba;
   * no se llama durante un arrastre.
   */
  onHover?(p: Point | null): void;
  /**
   * Rueda sobre el objeto (el de más arriba bajo el puntero). Por defecto se consume y no llega al juego; devuelve false
   * para dejarla pasar. Hay que pasarla al crear el asa.
   */
  onWheel?(e: WheelEvent, p: Point): boolean | void;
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
  /**
   * Qué ve la sala mientras el ratón está sobre este objeto o lo arrastras. 'hide' (por defecto): la sala no reacciona al
   * ratón (cursor del suelo, resaltados, nombres), como si el puntero no estuviera en ella; vuelve en cuanto el puntero
   * sale del objeto. 'pass': la sala sigue reaccionando al ratón por debajo, como en 0.4.3. Con varios objetos
   * solapados decide el de más arriba. Solo afecta al ratón; clics, rueda, teclas, táctil y lápiz no cambian.
   */
  gameHover?: 'hide' | 'pass';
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
  setCursor(kind: DragCursor | null): void;
  now(): number;
  /** Reenvía la posición del puntero al juego como `mousemove` de paso (el juego no vio el `mousedown`). */
  gameMove?(clientX: number, clientY: number, keys: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): void;
  /**
   * Busca un punto del canvas (coordenadas de cliente) sin nada de la sala debajo ni interfaz del juego encima, donde
   * dejar el último movimiento del ratón que ve el juego. `prefer` marca los puntos que se prueban antes. null = no hay.
   */
  park?(prefer: (clientX: number, clientY: number) => boolean): { clientX: number; clientY: number } | null;
  /** Ejecuta cb en el siguiente fotograma. */
  nextFrame?(cb: () => void): void;
  dispose?(): void;
}

const EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture',
  'mousedown', 'mousemove', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup', 'pointerout'] as const;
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

/** ¿a se pinta después (encima) que b? Por el orden en `children` del antepasado común (Pixi ya lo reordena con zIndex); sin él, null. */
function above(a: any, b: any): boolean | null {
  const pa: any[] = []; for (let n = a; n; n = n.parent) pa.push(n);
  let cb = b, prevB: any = null;
  while (cb && !pa.includes(cb)) { prevB = cb; cb = cb.parent; }
  if (!cb) return null;
  if (cb === a) return false;       // a contiene a b: el hijo va encima
  if (prevB === null) return true;  // b contiene a a
  const kids = cb.children;
  return kids.indexOf(pa[pa.indexOf(cb) - 1]) > kids.indexOf(prevB);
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
  #cursor: DragCursor | null = null;
  #hover: H | null = null;
  #wheelOn = false;
  #listening = false;
  /** Activo mientras el hub despacha su propio `mousemove` sintético: ese no se frena. */
  #forwarding = false;
  /**
   * Hover del juego frente a un asa: 'free' = el juego lo recibe; 'parked' = su último movimiento se dejó en un punto
   * vacío y los `mousemove` reales del lienzo se frenan; 'follow' = no se encontró punto seguro: como 0.4.3.
   */
  #game: 'free' | 'parked' | 'follow' = 'free';
  #parkAt: { clientX: number; clientY: number } | null = null;
  #disposed = false;
  #onEvent = (e: Event) => this.#on(e);
  #onBlur = () => { if (this.#drag) this.#end(true); this.#held = null; this.#setHover(null); this.#shieldOff(); this.#drop('blur'); };
  #onWheel = (e: Event) => this.#wheel(e as WheelEvent);

  constructor(env: DragEnv) { this.#env = env; }

  /** Entorno real: ventana del cliente, canvas del renderer y cursor por hoja de estilo. */
  static envFor(t: PixiTarget, park?: DragEnv['park']): DragEnv {
    const canvas = t.canvas;
    const doc = canvas.ownerDocument;
    const win = doc.defaultView!;
    let style: HTMLStyleElement | null = null;
    return {
      win,
      canvas,
      toGlobal: (x, y) => t.fromClient({ x, y }),
      park,
      nextFrame: (cb) => { if (typeof (win as any).requestAnimationFrame === 'function') (win as any).requestAnimationFrame(() => cb()); else setTimeout(cb, 16); },
      isShown: (n) => t.isShown(n),
      now: () => performance.now(),
      gameMove(clientX, clientY, k) {
        const M = (win as any).MouseEvent;
        if (!M) return;
        canvas.dispatchEvent(new M('mousemove', { bubbles: true, cancelable: true, view: win, clientX, clientY, ctrlKey: k.ctrlKey, altKey: k.altKey, shiftKey: k.shiftKey, metaKey: k.metaKey, detail: 0 }));
      },
      setCursor(kind) {
        const root = doc.documentElement;
        if (!kind || !CURSOR_SET.has(kind)) { root.removeAttribute('data-habbui-cursor'); return; }
        // El cliente reescribe el cursor en línea del canvas en cada fotograma: solo gana una regla con !important.
        if (!style) {
          style = doc.createElement('style');
          style.textContent = DRAG_CURSORS.map((k) => `html[data-habbui-cursor="${k}"] canvas{cursor:${k}!important}`).join('');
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
        set enabled(v: boolean) { h.enabled = !!v; if (!v) { if (hub.#hover === h) hub.#setHover(null); hub.#deactivate(h, 'disabled'); } },
        get dragging() { return hub.#drag?.h === h; },
        get active() { return hub.#active === h; },
        hits: (cx, cy) => !!hub.#pickAt(cx, cy, h),
        destroy: () => hub.#remove(h),
      },
    };
    this.#handles.push(h);
    if (!this.#listening && !this.#disposed) this.#listen();
    if (opts.onWheel && !this.#wheelOn && !this.#disposed) {
      this.#wheelOn = true;
      this.#env.win.addEventListener('wheel', this.#onWheel, { capture: true, passive: false });
    }
    return h.handle;
  }

  dispose() {
    this.#disposed = true;
    this.#shieldOff();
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
    this.#dropWheel();
  }
  #dropWheel() {
    if (!this.#wheelOn) return;
    this.#wheelOn = false;
    this.#env.win.removeEventListener('wheel', this.#onWheel, true);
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
    if (this.#hover === h) this.#hover = null;   // sin aviso: el módulo se está desmontando
    if (this.#wheelOn && !this.#handles.some((x) => x.opts.onWheel)) this.#dropWheel();
    if (!this.#handles.length) {
      this.#unlisten();
      this.#eaten.clear();
      this.#swallowUntil = 0;
      this.#held = null;
      this.#hover = null;
      this.#shieldOff();
      this.#setCursor(null);
    }
  }

  /** Reenvía un `mousemove` al juego; el propio hub no lo frena. */
  #send(at: { clientX: number; clientY: number }, k: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }) {
    const gm = this.#env.gameMove;
    if (!gm) return;
    guard(() => { this.#forwarding = true; try { gm.call(this.#env, at.clientX, at.clientY, k); } finally { this.#forwarding = false; } });
  }

  /** El ratón entra en un asa: el juego deja de ver el hover. Sin punto seguro, 'follow' (se queda como 0.4.3). */
  #shieldOn(e: PointerEvent, h: H) {
    if (this.#game !== 'free' || h.opts.gameHover === 'pass') return;
    const park = this.#env.park;
    const at = park ? guard(() => park.call(this.#env, (cx, cy) => !!this.#pickAt(cx, cy, h))) ?? null : null;
    if (!at || !Number.isFinite(at.clientX) || !Number.isFinite(at.clientY)) { this.#game = 'follow'; this.#parkAt = null; return; }
    this.#game = 'parked';
    this.#parkAt = at;
    const k = { ctrlKey: !!e.ctrlKey, altKey: !!e.altKey, shiftKey: !!e.shiftKey, metaKey: !!e.metaKey };
    this.#send(at, k);
    // El juego aplica el movimiento con retraso y se queda con el último: se repite en el siguiente fotograma.
    const nf = this.#env.nextFrame;
    if (nf) guard(() => nf.call(this.#env, () => { if (this.#game === 'parked' && this.#parkAt === at) this.#send(at, k); }));
  }

  /** El ratón sale: no se envía nada, el siguiente movimiento real lleva el hover del juego a su sitio. */
  #shieldOff() { this.#game = 'free'; this.#parkAt = null; }

  #cursorFor(h: H, p: Point, pressed: boolean): DragCursor | null {
    const c = h.opts.cursor;
    if (c === false) return null;
    if (c === undefined || c === true || c === 'grab') return pressed ? 'grabbing' : 'grab';
    const v = typeof c === 'function' ? guard(() => c(p, pressed)) : c;
    return typeof v === 'string' && CURSOR_SET.has(v) ? v as DragCursor : null;
  }

  #setHover(h: H | null, p?: Point) {
    const prev = this.#hover;
    this.#hover = h;
    if (prev && prev !== h) guard(() => prev.opts.onHover?.(null));
    if (h && p) guard(() => h.opts.onHover?.(p));
  }

  #setCursor(k: DragCursor | null) {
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

  /** El asa que se pinta encima de las que caen bajo el punto (sin antepasado común, la registrada después). */
  #pick(p: Point, only?: H): H | null {
    if (only) return this.#pick(p) === only ? only : null;
    let best: H | null = null;
    for (let i = this.#handles.length - 1; i >= 0; i--) {
      const h = this.#handles[i];
      if (this.#hitsHandle(h, p) && (!best || above(h.node, best.node) === true)) best = h;
    }
    return best;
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
    // Un movimiento real siempre apunta a un elemento. El ticker de eventos de Pixi, cuando no ve moverse el puntero, lanza
    // pointermove/mousemove sintéticos sobre el propio document con la última posición que vio (durante un arrastre, la de la
    // pulsación): no son del usuario, así que no se usan ni se frenan (Pixi los necesita) ni cambian ningún estado.
    if ((e.type === 'pointermove' || e.type === 'mousemove') && (e.target as any)?.nodeType === 9) return;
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
          if (typeof d.h.opts.cursor === 'function') this.#setCursor(this.#cursorFor(d.h, p, true));
          // El juego solo mueve su hover con mousemove y el pointerdown frenado se los quita: sin esto se queda donde empezó la pulsación.
          if (pe.pointerType === 'mouse' && this.#drag === d && env.gameMove && this.#game !== 'parked') this.#send(pe, pe);
          return;
        }
        const mouse = pe.pointerType === 'mouse';
        if (pe.target !== (env.canvas as any)) { if (mouse) this.#shieldOff(); if (this.#hover) this.#setHover(null); return; }
        // Este camino corre en cada movimiento del ratón: sin asas a la vista no se mide nada (con ratón y `park` también las que ocultan el hover del juego, aunque no tengan cursor).
        if (!this.#handles.some((h) => (h.opts.cursor !== false || h.opts.onHover || (mouse && env.park && h.opts.gameHover !== 'pass')) && this.#candidate(h))) { if (mouse) this.#shieldOff(); this.#setCursor(null); if (this.#hover) this.#setHover(null); return; }
        const p = guard(() => env.toGlobal(pe.clientX, pe.clientY));
        const h = p ? this.#pick(p) : null;
        // Decide el asa de encima en cada movimiento; con un botón pulsado fuera de un arrastre del hub (arrastre propio del juego) no se oculta nada.
        if (mouse) { if (h && h.opts.gameHover !== 'pass' && !pe.buttons) this.#shieldOn(pe, h); else this.#shieldOff(); }
        this.#setHover(h, p ?? undefined);
        this.#setCursor(h && p ? this.#cursorFor(h, p, false) : null);
        return;
      }
      case 'pointerout':
        if (!this.#drag && e.target === (env.canvas as any)) { this.#shieldOff(); if (this.#hover) this.#setHover(null); }
        return;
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
        if ((this.#drag || (this.#game === 'parked' && e.target === (env.canvas as any))) && !this.#forwarding) stop(e);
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
    this.#setCursor(this.#cursorFor(h, p, true));
    if (e.pointerType === 'mouse') this.#shieldOn(e, h);
  }

  #wheel(e: WheelEvent) {
    const env = this.#env;
    if (this.#drag || e.target !== (env.canvas as any)) return;   // durante un arrastre, como hasta ahora
    if (!this.#handles.some((h) => h.opts.onWheel && this.#candidate(h))) return;
    const p = guard(() => env.toGlobal(e.clientX, e.clientY));
    const h = p ? this.#pick(p) : null;
    if (!p || !h?.opts.onWheel) return;   // asa de encima sin onWheel: el juego la recibe
    if (guard(() => h.opts.onWheel!(e, p)) === false) return;
    stop(e);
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
