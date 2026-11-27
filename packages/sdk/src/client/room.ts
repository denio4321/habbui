/**
 * Objetos de sala del cliente HTML5 y overlays encima de ellos.
 *
 * El cliente emula la lista de visualización de Flash: cada DisplayObject de Flash es un objeto JS
 * que posee su nodo de Pixi. La sala se pinta en un DisplayObject llamado "canvas_scene" cuyos
 * `children` son ExtendedSprite con dos campos públicos que sobreviven a la ofuscación:
 *   identifier -> id del objeto en el motor de sala (todas las piezas de un mismo furni/avatar lo comparten)
 *   tag        -> "avatar", "plane.wall@N", "plane.floor@N"… (vacío en la mayoría de furnis)
 *
 * Overlays: un objetivo (pieza u objeto) + un contenido + cómo colocarlo.
 *   contenido Pixi (dibujo o imagen): va en una capa dentro del nodo "canvas" de la sala, por encima de
 *     los sprites y por debajo de las ventanas del juego; sigue zoom y desplazamiento solo.
 *   contenido DOM (html, panel, imagen en modo 'dom'): va en la capa DOM de Habbui, encima de todo.
 *     Tiene que ejecutarse dentro del frame del cliente (la extensión de ejemplo ya lo hace).
 */
import type { Container } from 'pixi.js';
import { PixiTarget, type DiscoveredClasses } from '../overlay/target';
import { register } from '../overlay/registry';
import { DomLayer } from '../overlay/dom-layer';
import { UI_CSS, createPanel, type Panel, type PanelOptions } from '../overlay/ui';
import { findClientWindow } from './bridge';

type Any = any;
type Vec2 = [number, number];

export interface Box { x: number; y: number; width: number; height: number }

/** Una pieza pintada en la sala. */
export interface RoomSprite {
  readonly flash: Any;
  readonly pixi: Container;
  readonly identifier: string;
  readonly tag: string;
  /** Caja en coordenadas globales de Pixi. */
  readonly bounds: Box;
}

/** Un objeto de sala (furni, avatar, suelo/paredes) con todas sus piezas. */
export interface RoomObjectView {
  readonly id: string;
  readonly kind: 'avatar' | 'room' | 'object';
  readonly tags: string[];
  readonly sprites: RoomSprite[];
  /** Unión de las cajas de sus piezas visibles, en coordenadas globales de Pixi. */
  readonly bounds: Box;
}

/** A qué se pega el overlay. */
export type OverlayTarget =
  | RoomSprite | RoomObjectView
  | { object: string | number }
  | string | number            // id de objeto de sala
  | Any;                       // ExtendedSprite de Flash o nodo de Pixi

export interface DrawContext {
  /** Contenedor de Pixi; (0,0) es el punto de colocación (ver anchor/pivot/offset). */
  readonly container: Container;
  /** Tamaño del objetivo en las coordenadas del contenedor. */
  width: number;
  height: number;
  /** Clases de Pixi del propio cliente (graphics, text, sprite…). */
  readonly classes: DiscoveredClasses & Record<string, Any>;
  target: RoomSprite | RoomObjectView;
}

export type OverlayContent =
  | ((ctx: DrawContext) => void)
  | { draw: (ctx: DrawContext) => void }
  | { image: string | HTMLImageElement | HTMLCanvasElement; width?: number; height?: number; mode?: 'pixi' | 'dom' }
  | { html: string | HTMLElement }
  | { panel: PanelOptions; body?: Node | string };

export interface Placement {
  /** Punto de la caja del objetivo donde se coloca: [0..1, 0..1]. Por defecto [0, 0] (arriba a la izquierda). */
  anchor?: Vec2;
  /** Punto del contenido que cae en `anchor`: [0..1, 0..1]. Por defecto [0, 0]. Solo DOM e imagen. */
  pivot?: Vec2;
  /** Desplazamiento extra en px (de sala para Pixi, CSS para DOM). */
  offset?: { x: number; y: number };
  /** DOM: escalar con el zoom de la sala. Por defecto false. */
  zoom?: boolean;
}

export interface OverlayOptions extends Placement {
  /** Pixi: cuándo llamar a draw(). 'once' (y al cambiar el tamaño del objetivo) o 'frame'. */
  redraw?: 'once' | 'frame';
  /** Ocultar si el objetivo no está en la sala o está oculto. Por defecto true. */
  hideWhenGone?: boolean;
}

export interface Overlay {
  /** Contenedor de Pixi (contenido Pixi) o null. */
  readonly container: Container | null;
  /** Elemento DOM (contenido DOM) o null. */
  readonly element: HTMLElement | null;
  /** Panel (si el contenido es { panel }). */
  readonly panel: Panel | null;
  /** Cambia anchor/pivot/offset/zoom en caliente. */
  set(p: Placement): this;
  /** Pasa a seguir otro objetivo. */
  follow(target: OverlayTarget): this;
  redraw(): void;
  destroy(): void;
}

const ZERO: Box = { x: 0, y: 0, width: 0, height: 0 };

export class HabboRoom {
  readonly win: Any;
  readonly target: PixiTarget;
  #pixiKey = '';
  #scenes: Any[] = [];
  #lastScan = 0;
  #layers = new WeakMap<object, Container>();
  #overlays = new Set<OverlayImpl>();
  #dom?: DomLayer;
  #off: () => void;

  private constructor(win: Any, target: PixiTarget) {
    this.win = win;
    this.target = target;
    this.#off = target.beforeRender(() => this.#tick());
  }

  /** Espera al cliente y devuelve el acceso a la sala. */
  static async attach(win: Window = globalThis as Any, timeout = 120000): Promise<HabboRoom> {
    const t0 = Date.now();
    let cw: Any;
    while (!(cw = findClientWindow(win)) || !cw.__habboAirLauncher?.application?.renderer) {
      if (Date.now() - t0 > timeout) throw new Error('[habbui] No se encontró el cliente de Habbo.');
      await new Promise((r) => setTimeout(r, 500));
    }
    if (cw.__habbuiRoom) return cw.__habbuiRoom;
    const app = cw.__habboAirLauncher.application;
    register(app);
    const room = new HabboRoom(cw, PixiTarget.for(app.renderer));
    cw.__habbuiRoom = room;
    return room;
  }

  // ---------- lectura de la escena ----------

  /** Nodo de Pixi de un DisplayObject de Flash. */
  pixiOf(flash: Any): Container | undefined {
    if (!flash || typeof flash !== 'object') return undefined;
    if (this.#pixiKey) { const v = flash[this.#pixiKey]; if (v && Array.isArray(v.children)) return v; }
    let name: string | undefined; try { name = flash.name; } catch { /* sin name */ }
    for (const k of Object.keys(flash)) {
      const v = flash[k];
      if (v && typeof v === 'object' && Array.isArray(v.children) && 'worldTransform' in v && v.label === name) { this.#pixiKey = k; return v; }
    }
    return undefined;
  }

  /** DisplayObjects "canvas_scene" vivos (la sala principal y vistas previas). */
  scenes(): Any[] {
    const alive = (s: Any) => { const p: Any = this.pixiOf(s); return p && !p.destroyed && p.parent; };
    if (this.#scenes.length && this.#scenes.every(alive) && performance.now() - this.#lastScan < 2000) return this.#scenes;
    this.#lastScan = performance.now();
    const found: Any[] = [];
    const seen = new WeakSet<object>();
    const visit = (o: Any, depth: number) => {
      if (!o || typeof o !== 'object' || seen.has(o) || depth > 60) return;
      seen.add(o);
      let name: string | undefined; try { name = o.name; } catch { /* nada */ }
      if (name === 'canvas_scene' && Array.isArray(o.children)) { found.push(o); return; }
      const kids = o.children; if (Array.isArray(kids)) for (const k of kids) visit(k, depth + 1);
    };
    visit(this.win.__habboAirLauncher?.stage, 0);
    this.#scenes = found.filter(alive);
    return this.#scenes;
  }

  /** La sala principal: el canvas_scene con más piezas. */
  mainScene(): Any | undefined {
    return this.scenes().reduce((a: Any, b: Any) => (!a || b.children.length > a.children.length ? b : a), undefined);
  }

  /** Piezas pintadas ahora mismo (por defecto en la sala principal). */
  sprites(scene: Any = this.mainScene()): RoomSprite[] {
    if (!scene) return [];
    const out: RoomSprite[] = [];
    for (const f of scene.children as Any[]) {
      if (f == null || !('identifier' in f)) continue;
      const s = this.#spriteOf(f);
      if (s) out.push(s);
    }
    return out;
  }

  #spriteOf(flash: Any, pixi: Any = this.pixiOf(flash)): RoomSprite | null {
    if (!pixi || pixi.destroyed || !pixi.parent) return null;
    let b: Box = ZERO;
    try { const g = pixi.getBounds(); b = { x: g.x, y: g.y, width: g.width, height: g.height }; } catch { /* sin bounds */ }
    return { flash, pixi, identifier: String(flash?.identifier ?? ''), tag: String(flash?.tag ?? ''), bounds: b };
  }

  /** Objetos de la sala agrupando sus piezas por `identifier`. */
  objects(scene?: Any): RoomObjectView[] {
    const by = new Map<string, RoomSprite[]>();
    for (const s of this.sprites(scene)) { const a = by.get(s.identifier); a ? a.push(s) : by.set(s.identifier, [s]); }
    return [...by].map(([id, sprites]) => {
      const tags = [...new Set(sprites.map((s) => s.tag).filter(Boolean))];
      const kind = tags.includes('avatar') ? 'avatar' : tags.some((t) => t.startsWith('plane')) ? 'room' : 'object';
      return { id, kind, tags, sprites, bounds: union(sprites.filter((s) => s.pixi.visible && s.bounds.width > 0).map((s) => s.bounds)) } as RoomObjectView;
    });
  }

  object(id: string | number, scene?: Any): RoomObjectView | undefined {
    return this.objects(scene).find((o) => o.id === String(id));
  }

  /** Llama a cb con los objetos de la sala en cada fotograma (antes de pintar). */
  onFrame(cb: (objects: RoomObjectView[], room: HabboRoom) => void): () => void {
    return this.target.beforeRender(() => cb(this.objects(), this));
  }

  // ---------- overlays ----------

  /**
   * Pega un contenido a un objetivo de la sala.
   *   room.overlay(42, (ctx) => { const G = ctx.classes.graphics; ctx.container.addChild(new G().rect(0,0,ctx.width,ctx.height).stroke(0xff0000)) })
   *   room.overlay(42, { image: 'https://…/icono.png', width: 24 }, { anchor: [0.5, 0], pivot: [0.5, 1] })
   *   room.overlay(42, { html: '<b>Hola</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1], offset: { x: 0, y: -4 } })
   *   room.overlay(42, { panel: { title: 'Furni' }, body: 'info…' }, { anchor: [1, 0] })
   */
  overlay(target: OverlayTarget, content: OverlayContent, opts: OverlayOptions = {}): Overlay {
    const o = new OverlayImpl(this, this.#resolver(target), content, opts);
    this.#overlays.add(o);
    return o;
  }

  /** Atajo: dibujo de Pixi sobre una pieza, con (0,0) en su esquina superior izquierda. */
  renderOnSprite(sprite: OverlayTarget, draw: (ctx: DrawContext) => void, opts: OverlayOptions = {}): Overlay {
    return this.overlay(sprite, draw, opts);
  }

  /** Atajo: dibujo de Pixi sobre un objeto de sala por su id. */
  renderOnObject(id: string | number, draw: (ctx: DrawContext) => void, opts: OverlayOptions = {}): Overlay {
    return this.overlay({ object: id }, draw, opts);
  }

  /** @internal Convierte cualquier forma de objetivo en una función que da su estado actual. */
  _resolver(t: OverlayTarget) { return this.#resolver(t); }
  #resolver(t: OverlayTarget): () => RoomSprite | RoomObjectView | null {
    if (typeof t === 'string' || typeof t === 'number') { const id = String(t); return () => this.object(id) ?? null; }
    if (t && typeof t === 'object' && 'object' in t && !('pixi' in t)) { const id = String(t.object); return () => this.object(id) ?? null; }
    if (t && typeof t === 'object' && 'sprites' in t && 'id' in t) { const id = (t as RoomObjectView).id; return () => this.object(id) ?? null; }
    const flash = t?.flash ?? ('identifier' in (t ?? {}) ? t : null);
    const pixi = t?.pixi ?? (flash ? this.pixiOf(flash) : t);
    return () => this.#spriteOf(flash, pixi);
  }

  /** @internal Capa Pixi de overlays dentro del nodo "canvas" de la sala principal. */
  _pixiLayer(): Container | undefined {
    const scene = this.mainScene();
    const canvasNode: Any = scene && (this.pixiOf(scene) as Any)?.parent;
    if (!canvasNode) return undefined;
    let layer = this.#layers.get(canvasNode);
    if (!layer || (layer as Any).destroyed) {
      const C = this.target.containerClass();
      layer = new C();
      (layer as Any).label = 'habbui:room-overlays';
      (layer as Any).eventMode = 'none';
      this.#layers.set(canvasNode, layer);
    }
    const kids = canvasNode.children;
    if (layer.parent !== canvasNode || kids[kids.length - 1] !== layer) canvasNode.addChild(layer);
    return layer;
  }

  /** @internal Capa DOM (se crea al primer overlay DOM). */
  _domLayer(): DomLayer {
    return (this.#dom ??= new DomLayer(this.target, { css: UI_CSS }));
  }

  /** @internal */
  _forget(o: OverlayImpl) { this.#overlays.delete(o); }

  #tick() {
    if (!this.#overlays.size) return;
    const layer = this._pixiLayer();
    for (const o of this.#overlays) o.update(layer);
  }

  dispose() {
    this.#off();
    for (const o of [...this.#overlays]) o.destroy();
    this.#dom?.destroy();
    delete this.win.__habbuiRoom;
  }
}

class OverlayImpl implements Overlay {
  container: Container | null = null;
  element: HTMLElement | null = null;
  panel: Panel | null = null;
  #place: Required<Placement>;
  #draw: ((ctx: DrawContext) => void) | null = null;
  #ctx: DrawContext | null = null;
  #drawn = false;
  #size = '';
  #imgSize: Vec2 | null = null;
  #destroyed = false;

  constructor(
    private room: HabboRoom,
    private resolve: () => RoomSprite | RoomObjectView | null,
    content: OverlayContent,
    private opts: OverlayOptions,
  ) {
    this.#place = { anchor: [0, 0], pivot: [0, 0], offset: { x: 0, y: 0 }, zoom: false };
    this.set(opts);
    const t = room.target;

    if (typeof content === 'function' || 'draw' in content) {
      this.#draw = typeof content === 'function' ? content : content.draw;
      this.container = this.#newContainer();
      this.#ctx = { container: this.container, width: 0, height: 0, classes: t.classes(true) as Any, target: null as Any };
    } else if ('image' in content && content.mode !== 'dom') {
      this.container = this.#newContainer();
      this.#loadImage(content);
    } else {
      const dom = room._domLayer();
      let el: HTMLElement;
      if ('panel' in content) {
        this.panel = createPanel(dom.frame, { draggable: false, ...content.panel });
        if (content.body != null) this.panel.body.append(content.body);
        el = this.panel.root;
      } else if ('image' in content) {
        el = document.createElement('img');
        const src = content.image;
        (el as HTMLImageElement).src = typeof src === 'string' ? src : (src as HTMLCanvasElement).toDataURL?.() ?? (src as HTMLImageElement).src;
        if (content.width) el.style.width = content.width + 'px';
        if (content.height) el.style.height = content.height + 'px';
        el.classList.add('pi-passthrough');
      } else {
        const html = content.html;
        if (typeof html === 'string') { el = document.createElement('div'); el.innerHTML = html; } else el = html;
      }
      el.style.position = 'absolute';
      el.style.left = '0'; el.style.top = '0';
      el.style.willChange = 'transform';
      dom.frame.append(el);
      this.element = el;
    }
  }

  #newContainer(): Container {
    const C = this.room.target.containerClass();
    const c: Any = new C();
    c.label = 'habbui:overlay';
    return c;
  }

  async #loadImage(content: { image: string | HTMLImageElement | HTMLCanvasElement; width?: number; height?: number }) {
    const classes: Any = this.room.target.classes(true);
    const Sprite = classes.sprite;
    // La clase Texture del cliente se saca de cualquier sprite suyo.
    const Texture = this.room.sprites()[0]?.pixi && (this.room.sprites()[0].pixi as Any).texture?.constructor;
    if (!Sprite || !Texture?.from) { console.warn('[habbui] No encuentro Sprite/Texture del cliente para la imagen.'); return; }
    let src: Any = content.image;
    if (typeof src === 'string') {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = src;
      await img.decode();
      src = img;
    }
    if (this.#destroyed) return;
    const sp: Any = new Sprite(Texture.from(src));
    const w = content.width ?? (content.height ? (sp.width * content.height) / sp.height : sp.width);
    const h = content.height ?? (content.width ? (sp.height * content.width) / sp.width : sp.height);
    sp.width = w; sp.height = h;
    this.#imgSize = [w, h];
    (this.container as Any).addChild(sp);
  }

  set(p: Placement): this {
    if (p.anchor) this.#place.anchor = p.anchor;
    if (p.pivot) this.#place.pivot = p.pivot;
    if (p.offset) this.#place.offset = p.offset;
    if (p.zoom !== undefined) this.#place.zoom = p.zoom;
    return this;
  }

  follow(target: OverlayTarget): this {
    this.resolve = this.room._resolver(target);
    this.#drawn = false;
    return this;
  }

  redraw() { this.#drawn = false; }

  update(layer: Container | undefined) {
    if (this.#destroyed) return;
    const t = this.resolve();
    const shown = !!t && t.bounds.width > 0 && (!('pixi' in t) || (t as RoomSprite).pixi.visible !== false);
    const hide = this.opts.hideWhenGone !== false;
    if (!shown) { if (hide) this.#setVisible(false); return; }
    this.#setVisible(true);
    const b = t!.bounds;
    const { anchor, pivot, offset } = this.#place;
    const gx = b.x + b.width * anchor[0], gy = b.y + b.height * anchor[1];

    if (this.container) {
      if (!layer) return;
      const c: Any = this.container;
      if (c.parent !== layer) (layer as Any).addChild(c);
      const p = (layer as Any).toLocal({ x: gx, y: gy });
      const q0 = (layer as Any).toLocal({ x: b.x, y: b.y });
      const q1 = (layer as Any).toLocal({ x: b.x + b.width, y: b.y + b.height });
      const [iw, ih] = this.#imgSize ?? [0, 0];
      c.position.set(p.x + offset.x - iw * pivot[0], p.y + offset.y - ih * pivot[1]);
      if (this.#ctx && this.#draw) {
        this.#ctx.width = q1.x - q0.x;
        this.#ctx.height = q1.y - q0.y;
        this.#ctx.target = t!;
        const size = `${Math.round(this.#ctx.width)}x${Math.round(this.#ctx.height)}`;
        if (this.opts.redraw === 'frame' || !this.#drawn || size !== this.#size) {
          for (const k of c.removeChildren()) k.destroy({ children: true });
          try { this.#draw(this.#ctx); } catch (e) { console.error('[habbui] overlay draw', e); }
          this.#drawn = true;
          this.#size = size;
        }
      }
    } else if (this.element) {
      const target = this.room.target;
      const rect = target.canvas.getBoundingClientRect();
      const k = target.cssScale(rect);
      let zoom = 1;
      if (this.#place.zoom && layer) {
        const a = (layer as Any).toGlobal({ x: 0, y: 0 }), z = (layer as Any).toGlobal({ x: 1, y: 0 });
        zoom = Math.hypot(z.x - a.x, z.y - a.y);
      }
      const x = gx * k.x + offset.x, y = gy * k.y + offset.y;
      this.element.style.transformOrigin = `${pivot[0] * 100}% ${pivot[1] * 100}%`;
      this.element.style.transform =
        `translate(${x}px, ${y}px) translate(${-pivot[0] * 100}%, ${-pivot[1] * 100}%)${zoom !== 1 ? ` scale(${zoom})` : ''}`;
    }
  }

  #setVisible(v: boolean) {
    if (this.container) (this.container as Any).visible = v;
    if (this.element) this.element.style.display = v ? '' : 'none';
  }

  destroy() {
    this.#destroyed = true;
    this.room._forget(this);
    const c: Any = this.container;
    if (c && !c.destroyed) c.destroy({ children: true });
    this.element?.remove();
  }
}

function union(boxes: Box[]): Box {
  if (!boxes.length) return ZERO;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height); }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}
