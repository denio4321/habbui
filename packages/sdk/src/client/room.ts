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
import { destroyTree } from '../overlay/destroy';
import { DomLayer } from '../overlay/dom-layer';
import { DragHub, type DragHandle, type DragOptions } from '../overlay/drag';
import { findParkPoint } from '../overlay/park';
import { UI_CSS, createPanel, type Panel, type PanelOptions } from '../overlay/ui';
import { findClientWindow } from './bridge';
import { clientRootOf, flashStageOf, pixiAppOf } from './capture';
import { AvatarLocator, type RoomAvatar, type AvatarsStatus } from './avatars';
import { mergeTransform, offsetPx, scaleAround, globalToLocalDelta, isIdentity, FrameUndo, type ObjectTransform, type ObjectTransformHandle } from './transform';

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
  | LabelContent
  | { panel: PanelOptions; body?: Node | string };

/**
 * Etiqueta de texto pintada con Pixi dentro de la sala: queda por debajo de las ventanas del juego y de las
 * interfaces de Habbui, como un objeto más. Para HTML libre usa { html } (capa DOM, encima del canvas).
 */
export interface LabelContent {
  label: string;
  /** Color del texto. Por defecto 0xeef1f5. */
  color?: number;
  /** Fondo. Por defecto 0x0e111a; null para ninguno. */
  background?: number | null;
  /** Punto de color delante del texto. */
  dot?: number;
  /** Tamaño de letra en px de sala. Por defecto 11. */
  size?: number;
}

export interface Placement {
  /** Punto de la caja del objetivo donde se coloca: [0..1, 0..1]. Por defecto [0, 0] (arriba a la izquierda). */
  anchor?: Vec2;
  /** Punto del contenido que cae en `anchor`: [0..1, 0..1]. Por defecto [0, 0]. DOM, imagen y etiqueta. */
  pivot?: Vec2;
  /** Desplazamiento extra en px (de sala para Pixi, CSS para DOM). */
  offset?: { x: number; y: number };
  /** DOM: escalar con el zoom de la sala. Por defecto false. */
  zoom?: boolean;
}

export interface OverlayOptions extends Placement {
  /**
   * Dónde se pinta.
   * - 'room' (por defecto en etiquetas, imágenes y dibujos): dentro de la sala con Pixi. Queda por debajo de las
   *   ventanas de Habbo y de las interfaces de Habbui, como un objeto más. Con `interactive: true` recibe eventos de
   *   Pixi (`overlay.container.on('pointertap', …)`).
   * - 'dom' (por defecto en HTML y paneles; el único posible para ellos): capa HTML encima del canvas. Queda por
   *   debajo de los paneles de Habbui pero por encima de las ventanas de Habbo. Con `interactive: true` recibe ratón y
   *   se puede seleccionar su texto.
   */
  layer?: 'room' | 'dom';
  /** Pixi: cuándo llamar a draw(). 'once' (por defecto): la primera vez y al cambiar el tamaño del objetivo; 'frame': cada fotograma;
   *  'manual': la primera vez y tras redraw()/follow(), para dibujos que no usan width/height (p.ej. una etiqueta sobre un avatar, cuya caja cambia al animarse). */
  redraw?: 'once' | 'frame' | 'manual';
  /** Ocultar si el objetivo no está en la sala o está oculto. Por defecto true. */
  hideWhenGone?: boolean;
  /**
   * Si el overlay recibe ratón y se puede seleccionar su texto. Con false es solo visual: los clics
   * pasan al juego como si no estuviera. Por defecto false, salvo los paneles ({ panel }).
   */
  interactive?: boolean;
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
  /** Cambia el texto de una etiqueta ({ label }). */
  setLabel(text: string): void;
  destroy(): void;
}

const ZERO: Box = { x: 0, y: 0, width: 0, height: 0 };

export interface FrameInfo { layer: Container | undefined; scale: { x: number; y: number }; zoom: number }

interface Snapshot {
  frame: number;
  scene: Any;
  length: number;
  sprites: RoomSprite[];
  byId: Map<string, RoomSprite[]>;
  views: Map<string, RoomObjectView>;
  all: RoomObjectView[] | null;
}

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
  #frame = 0;
  #cache: Snapshot | null = null;
  #transforms = new Map<string, { id: string; t: ObjectTransform }>();
  #undo = new FrameUndo();
  #avatars: AvatarLocator;
  #drags?: DragHub;

  private constructor(win: Any, target: PixiTarget) {
    this.win = win;
    this.target = target;
    this.#avatars = new AvatarLocator({ win, root: () => clientRootOf(win), scene: () => this.mainScene(), objects: () => this.objects() });
    // Se registra antes que cualquier onFrame: cada fotograma empieza con la caché invalidada.
    this.#off = target.beforeRender(() => { this.#frame++; this.#applyTransforms(); this.#tick(); });
  }

  /** Espera al cliente y devuelve el acceso a la sala. */
  static async attach(win: Window = globalThis as Any, timeout = 120000): Promise<HabboRoom> {
    const t0 = Date.now();
    let cw: Any;
    let app: Any;
    while (!(cw = findClientWindow(win)) || !(app = pixiAppOf(cw))?.renderer) {
      if (Date.now() - t0 > timeout) throw new Error('[habbui] No se encontró el cliente de Habbo.');
      await new Promise((r) => setTimeout(r, 500));
    }
    if (cw.__habbuiRoom) return cw.__habbuiRoom;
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
    visit(flashStageOf(this.win), 0);
    this.#scenes = found.filter(alive);
    return this.#scenes;
  }

  /** La sala principal: el canvas_scene con más piezas. */
  mainScene(): Any | undefined {
    return this.scenes().reduce((a: Any, b: Any) => (!a || b.children.length > a.children.length ? b : a), undefined);
  }

  /**
   * Instantánea de la escena, calculada como mucho una vez por fotograma y compartida por todos los
   * overlays y llamadas. Las cajas (getBounds, lo caro) solo se calculan si alguien las lee.
   */
  #snapshot(scene: Any = this.mainScene()): Snapshot | null {
    if (!scene) return null;
    const c = this.#cache;
    if (c && c.frame === this.#frame && c.scene === scene && c.length === scene.children.length) return c;
    const byId = new Map<string, RoomSprite[]>();
    const sprites: RoomSprite[] = [];
    for (const f of scene.children as Any[]) {
      if (f == null || !('identifier' in f)) continue;
      const s = this.#spriteOf(f);
      if (!s) continue;
      sprites.push(s);
      const a = byId.get(s.identifier); a ? a.push(s) : byId.set(s.identifier, [s]);
    }
    const snap: Snapshot = { frame: this.#frame, scene, length: scene.children.length, sprites, byId, views: new Map(), all: null };
    if (scene === this.mainScene()) this.#cache = snap;
    return snap;
  }

  /** Piezas pintadas ahora mismo (por defecto en la sala principal). */
  sprites(scene?: Any): RoomSprite[] {
    return this.#snapshot(scene)?.sprites ?? [];
  }

  #spriteOf(flash: Any, pixi: Any = this.pixiOf(flash)): RoomSprite | null {
    if (!pixi || pixi.destroyed || !pixi.parent) return null;
    return new SpriteImpl(flash, pixi);
  }

  #view(snap: Snapshot, id: string): RoomObjectView | undefined {
    let v = snap.views.get(id);
    if (v) return v;
    const sprites = snap.byId.get(id);
    if (!sprites) return undefined;
    const tags = [...new Set(sprites.map((s) => s.tag).filter(Boolean))];
    const kind = tags.includes('avatar') ? 'avatar' : tags.some((t) => t.startsWith('plane')) ? 'room' : 'object';
    v = new ViewImpl(id, kind, tags, sprites);
    snap.views.set(id, v);
    return v;
  }

  /** Objetos de la sala agrupando sus piezas por `identifier`. */
  objects(scene?: Any): RoomObjectView[] {
    const snap = this.#snapshot(scene);
    if (!snap) return [];
    return (snap.all ??= [...snap.byId.keys()].map((id) => this.#view(snap, id)!));
  }

  /** Un objeto por su id (búsqueda directa, sin recorrer la sala). */
  object(id: string | number, scene?: Any): RoomObjectView | undefined {
    const snap = this.#snapshot(scene);
    return snap ? this.#view(snap, String(id)) : undefined;
  }

  /** Avatares de la sala con su índice y, si se alcanzan los datos de la sesión, nombre y figura. `[]` hasta localizarlos (la búsqueda va en segundo plano). */
  avatars(): RoomAvatar[] { return this.#avatars.avatars(); }

  /** Un avatar por el id de su vista (el de `objects()`). */
  avatar(id: string): RoomAvatar | null { return this.#avatars.avatar(id); }

  /** Estado de la localización de avatares, para diagnóstico. */
  avatarsStatus(): AvatarsStatus { return this.#avatars.avatarsStatus(); }

  /** Llama a cb con los objetos de la sala en cada fotograma (antes de pintar). */
  onFrame(cb: (objects: RoomObjectView[], room: HabboRoom) => void): () => void {
    return this.target.beforeRender(() => cb(this.objects(), this));
  }

  // ---------- transformaciones visuales (solo en tu cliente) ----------

  /**
   * Mueve, escala, aclara u oculta un objeto de sala SOLO en tu pantalla. No envía nada al servidor.
   *   const h = room.transformObject(42, { tiles: { x: 1 }, alpha: 0.5 });
   *   h.set({ dy: -10 }); h.clear();
   * Se aplica en cada fotograma a las piezas que tenga el objeto en ese momento (el cliente reutiliza los nodos de Pixi,
   * así que no se guarda ninguno). Se aplica al principio de `beforeRender`, después de que el cliente actualice las
   * piezas y antes de calcular cajas de overlays y de ejecutar los `onFrame`: los overlays siguen al objeto movido.
   * Con el mismo id, la última llamada sustituye a la anterior.
   */
  transformObject(id: string | number, t: ObjectTransform = {}): ObjectTransformHandle {
    const key = String(id);
    const entry = { id: key, t: mergeTransform({}, t) };
    this.#transforms.set(key, entry);
    const live = () => this.#transforms.get(key) === entry;
    const handle: ObjectTransformHandle = {
      set: (p) => { if (live()) entry.t = mergeTransform(entry.t, p); return handle; },
      get: () => mergeTransform({}, entry.t),
      clear: () => { if (live()) { this.#transforms.delete(key); this.#undo.undo(); } },
    };
    return handle;
  }

  /** Objetos con transformación activa. */
  transformedObjects(): { id: string; transform: ObjectTransform }[] {
    return [...this.#transforms.values()].map((e) => ({ id: e.id, transform: mergeTransform({}, e.t) }));
  }

  /**
   * Hace arrastrable un objeto dibujado (cualquier Container en la escena, p. ej. hijo de la capa de la sala).
   * La pulsación que toma el asa no llega al juego; las demás no se tocan. Se limpia con `destroy()` o al cerrar la sala.
   */
  drag(node: Container, opts: DragOptions = {}): DragHandle {
    return (this.#drags ??= new DragHub(DragHub.envFor(this.target, (prefer) => this.parkPoint(prefer)))).add(node, opts);
  }

  /**
   * @internal Punto del canvas (coordenadas de cliente) donde dejar el último movimiento del ratón que ve el juego:
   * sin piezas de la sala debajo y sin nada dibujado encima de la sala (interfaz del juego). null si no hay uno seguro.
   */
  parkPoint(prefer?: (clientX: number, clientY: number) => boolean): { clientX: number; clientY: number } | null {
    try {
      const t = this.target;
      const rect = t.canvas.getBoundingClientRect();
      const scene: Any = this.mainScene();
      const start: Any = scene && this.pixiOf(scene);
      if (!start) return null;
      const roomBoxes = this.sprites().map((sp) => sp.bounds).filter((b) => b.width > 0);
      const bigW = t.screen.width * 0.8, bigH = t.screen.height * 0.8;
      const ON_TOP = Symbol.for('habbui.pixiLayer.onTop');
      const drawnAt = (n: Any, g: { x: number; y: number }, depth: number): boolean => {
        if (!n || depth > 40 || n[ON_TOP] || n.destroyed) return false;
        if (n.visible === false || n.renderable === false || n.alpha === 0 || n.measurable === false) return false;
        const b = n.getBounds();
        if (!b || !(g.x >= b.x && g.x <= b.x + b.width && g.y >= b.y && g.y <= b.y + b.height)) return false;
        if (typeof n.renderPipeId === 'string') return b.width < bigW && b.height < bigH;   // pieza dibujada; un fondo enorme no tapa
        for (const c of n.children ?? []) if (drawnAt(c, g, depth + 1)) return true;
        return false;
      };
      const covered = (g: { x: number; y: number }): boolean => {
        for (let cur: Any = start; cur?.parent; cur = cur.parent) {
          const kids: Any[] = cur.parent.children;
          for (let i = kids.indexOf(cur) + 1; i > 0 && i < kids.length; i++) if (drawnAt(kids[i], g, 0)) return true;
        }
        return false;
      };
      return findParkPoint({ rect, toGlobal: (x, y) => t.fromClient({ x, y }, rect), roomBoxes, covered }, prefer);
    } catch { return null; }
  }

  /** Quita todas las transformaciones. */
  clearTransforms(): void { this.#transforms.clear(); this.#undo.undo(); }

  /** Una vez por fotograma, antes que los overlays. */
  #applyTransforms() {
    this.#undo.undo();   // escala, alpha y renderable no los reescribe el cliente: se parte siempre del valor base
    if (this.#transforms.size) {
      const layer = this._pixiLayer() as Any;
      let zoom = 1;
      if (layer) { const a = layer.toGlobal({ x: 0, y: 0 }), z = layer.toGlobal({ x: 1, y: 0 }); zoom = Math.hypot(z.x - a.x, z.y - a.y) || 1; }
      for (const { id, t } of this.#transforms.values()) {
        if (isIdentity(t)) continue;
        const obj = this.object(id);
        if (!obj) continue;
        const off = offsetPx(t, zoom);
        const s = t.scale ?? 1;
        // Centro de la base en coordenadas globales (cajas antes de mover nada).
        let anchor: { x: number; y: number } | null = null;
        if (s !== 1) { const b = obj.bounds; anchor = { x: b.x + b.width / 2, y: b.y + b.height }; }
        for (const sp of obj.sprites) {
          const px: Any = sp.pixi;
          if (!px || px.destroyed) continue;
          const parent: Any = px.parent;
          let x = px.x, y = px.y;
          if (anchor && parent) {
            const a = parent.toLocal(anchor);
            ({ x, y } = scaleAround({ x, y }, a, s));
            this.#undo.scale(px, s);
          }
          if (off.x || off.y) {
            const d = parent?.worldTransform ? globalToLocalDelta(parent.worldTransform, off.x, off.y) : off;
            x += d.x; y += d.y;
          }
          px.x = x; px.y = y;
          if (t.alpha !== undefined && t.alpha !== 1) this.#undo.alpha(px, t.alpha);
          if (t.hidden) this.#undo.hide(px);
        }
      }
    }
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
      // 'passive': la capa no recibe eventos, pero deja pasarlos a los overlays interactivos.
      (layer as Any).eventMode = 'passive';
      this.#layers.set(canvasNode, layer);
    }
    const kids = canvasNode.children;
    if (layer.parent !== canvasNode || kids[kids.length - 1] !== layer) canvasNode.addChild(layer);
    return layer;
  }

  /** @internal Capa DOM (se crea al primer overlay DOM). */
  _domLayer(): DomLayer {
    return (this.#dom ??= new DomLayer(this.target, { css: UI_CSS, zIndex: 2147482000 }));
  }

  /** @internal */
  _forget(o: OverlayImpl) { this.#overlays.delete(o); }

  /** Una vez por fotograma: la capa, la escala CSS y el zoom se calculan aquí y no en cada overlay. */
  #tick() {
    if (!this.#overlays.size) return;
    const layer = this._pixiLayer() as Any;
    let scale = { x: 1, y: 1 }, zoom = 1;
    if (this.#dom) scale = this.target.cssScale(this.target.canvas.getBoundingClientRect());
    if (layer) { const a = layer.toGlobal({ x: 0, y: 0 }), z = layer.toGlobal({ x: 1, y: 0 }); zoom = Math.hypot(z.x - a.x, z.y - a.y); }
    const f: FrameInfo = { layer, scale, zoom };
    for (const o of this.#overlays) o.update(f);
  }

  dispose() {
    this.#off();
    this.#avatars.dispose();
    this.#drags?.dispose();
    this.clearTransforms();
    for (const o of [...this.#overlays]) o.destroy();
    this.#dom?.destroy();
    delete this.win.__habbuiRoom;
  }
}

/** @internal Para pruebas. */
export class OverlayImpl implements Overlay {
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
    const interactive = opts.interactive ?? (typeof content === 'object' && 'panel' in content);

    if (typeof content === 'function' || 'draw' in content) {
      this.#draw = typeof content === 'function' ? content : content.draw;
      this.container = this.#newContainer();
      this.#ctx = { container: this.container, width: 0, height: 0, classes: t.classes(true) as Any, target: null as Any };
    } else if ('image' in content && content.mode !== 'dom' && opts.layer !== 'dom') {
      this.container = this.#newContainer();
      this.#loadImage(content);
    } else if ('label' in content && opts.layer !== 'dom') {
      this.container = this.#newContainer();
      this.#buildLabel(content);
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
      } else if ('label' in content) {
        el = document.createElement('span');
        const bg = content.background === null ? 'transparent' : hex(content.background ?? 0x0e111a, 0.88);
        el.style.cssText = `display:inline-flex;align-items:center;gap:4px;white-space:nowrap;background:${bg};color:${hex(content.color ?? 0xeef1f5)};`
          + `font:600 ${content.size ?? 11}px ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;padding:1px 6px;border-radius:5px;`
          + (content.background === null ? '' : 'border:1px solid rgba(255,255,255,.14);');
        if (content.dot !== undefined) {
          const i = document.createElement('i');
          i.style.cssText = `width:6px;height:6px;border-radius:50%;background:${hex(content.dot)}`;
          el.append(i);
        }
        el.append(content.label);
      } else {
        const html = content.html;
        if (typeof html === 'string') { el = document.createElement('div'); el.innerHTML = html; } else el = html;
      }
      // Solo visual: ni ratón ni selección de texto; los clics llegan al juego.
      if (!interactive) el.classList.add('pi-passthrough');
      el.style.position = 'absolute';
      el.style.left = '0'; el.style.top = '0';
      el.style.willChange = 'transform';
      dom.frame.append(el);
      this.element = el;
    }
    if (this.container) (this.container as Any).eventMode = interactive ? 'static' : 'none';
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

  #buildLabel(content: LabelContent) {
    const classes: Any = this.room.target.classes(true);
    const Text = classes.text, Graphics = classes.graphics;
    if (!Text || !Graphics) { console.warn('[habbui] No encuentro Text/Graphics del cliente para la etiqueta.'); return; }
    const size = content.size ?? 11;
    const text: Any = new Text({
      text: content.label,
      style: { fontFamily: 'ui-monospace, Consolas, monospace', fontSize: size, fontWeight: '600', fill: content.color ?? 0xeef1f5 },
      resolution: 2,
    });
    const padX = Math.round(size * 0.55), padY = Math.round(size * 0.12) + 1;
    const dot = content.dot !== undefined ? Math.round(size * 0.55) : 0;
    const gap = dot ? Math.round(size * 0.35) : 0;
    const w = Math.ceil(text.width) + padX * 2 + dot + gap, h = Math.ceil(text.height) + padY * 2;
    const c: Any = this.container;
    if (content.background !== null) {
      c.addChild(new Graphics().roundRect(0, 0, w, h, Math.min(5, h / 2)).fill({ color: content.background ?? 0x0e111a, alpha: 0.88 })
        .stroke({ width: 1, color: 0xffffff, alpha: 0.14 }));
    }
    if (dot) c.addChild(new Graphics().circle(padX + dot / 2, h / 2, dot / 2).fill(content.dot));
    text.position.set(padX + dot + gap, padY);
    c.addChild(text);
    this.#imgSize = [w, h];
  }

  /** Cambia el texto de una etiqueta ({ label }). En la sala no recalcula el fondo: para otro ancho, crea otra. */
  setLabel(text: string) {
    if (this.element) { const n = this.element.lastChild; if (n && n.nodeType === 3 && n.nodeValue !== text) n.nodeValue = text; return; }
    const t: Any = (this.container as Any)?.children?.find((k: Any) => typeof k.text === 'string');
    if (t && t.text !== text) t.text = text;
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

  /** Último estado escrito: solo se toca Pixi o el DOM si algo cambió. */
  #lastPos = '';
  #lastTransform = '';
  #visible: boolean | null = null;

  update(f: FrameInfo) {
    if (this.#destroyed) return;
    const t = this.resolve();
    const shown = !!t && t.bounds.width > 0 && (!('pixi' in t) || (t as RoomSprite).pixi.visible !== false);
    if (!shown) { if (this.opts.hideWhenGone !== false) this.#setVisible(false); return; }
    this.#setVisible(true);
    const b = t!.bounds;
    const { anchor, pivot, offset } = this.#place;
    const gx = b.x + b.width * anchor[0], gy = b.y + b.height * anchor[1];
    const layer: Any = f.layer;

    if (this.container) {
      if (!layer) return;
      const c: Any = this.container;
      if (c.parent !== layer) layer.addChild(c);
      const p = layer.toLocal({ x: gx, y: gy });
      const [iw, ih] = this.#imgSize ?? [0, 0];
      const x = p.x + offset.x - iw * pivot[0], y = p.y + offset.y - ih * pivot[1];
      const pos = `${x.toFixed(1)},${y.toFixed(1)}`;
      if (pos !== this.#lastPos) { c.position.set(x, y); this.#lastPos = pos; }
      if (this.#ctx && this.#draw) {
        const manual = this.opts.redraw === 'manual';
        if (!(manual && this.#drawn)) {
          const q0 = layer.toLocal({ x: b.x, y: b.y });
          const q1 = layer.toLocal({ x: b.x + b.width, y: b.y + b.height });
          this.#ctx.width = q1.x - q0.x;
          this.#ctx.height = q1.y - q0.y;
          this.#ctx.target = t!;
          const size = `${Math.round(this.#ctx.width)}x${Math.round(this.#ctx.height)}`;
          if (this.opts.redraw === 'frame' || !this.#drawn || (!manual && size !== this.#size)) {
            for (const k of c.removeChildren()) destroyTree(k);
            try { this.#draw(this.#ctx); } catch (e) { console.error('[habbui] overlay draw', e); }
            this.#drawn = true;
            this.#size = size;
          }
        }
      }
    } else if (this.element) {
      const x = gx * f.scale.x + offset.x, y = gy * f.scale.y + offset.y;
      const zoom = this.#place.zoom ? f.zoom : 1;
      const tr = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${-pivot[0] * 100}%, ${-pivot[1] * 100}%)${zoom !== 1 ? ` scale(${zoom.toFixed(3)})` : ''}`;
      if (tr !== this.#lastTransform) {
        this.element.style.transformOrigin = `${pivot[0] * 100}% ${pivot[1] * 100}%`;
        this.element.style.transform = tr;
        this.#lastTransform = tr;
      }
    }
  }

  #setVisible(v: boolean) {
    if (this.#visible === v) return;
    this.#visible = v;
    if (this.container) (this.container as Any).visible = v;
    if (this.element) this.element.style.display = v ? '' : 'none';
  }

  destroy() {
    this.#destroyed = true;
    this.room._forget(this);
    const c: Any = this.container;
    if (c && !c.destroyed) destroyTree(c);
    this.element?.remove();
  }
}

// Clases en vez de literales con getter: V8 construye mucho más rápido las instancias (getter en el prototipo) y esto se hace por pieza y fotograma.
class SpriteImpl implements RoomSprite {
  readonly flash: Any; readonly pixi: Any; readonly identifier: string; readonly tag: string;
  #b: Box | null = null;
  constructor(flash: Any, pixi: Any) {
    this.flash = flash; this.pixi = pixi;
    this.identifier = String(flash?.identifier ?? '');
    this.tag = String(flash?.tag ?? '');
  }
  get bounds(): Box {
    if (!this.#b) {
      this.#b = ZERO;
      try { const g = this.pixi.getBounds(); this.#b = { x: g.x, y: g.y, width: g.width, height: g.height }; } catch { /* sin bounds */ }
    }
    return this.#b;
  }
}

class ViewImpl implements RoomObjectView {
  #b: Box | null = null;
  constructor(readonly id: string, readonly kind: RoomObjectView['kind'], readonly tags: string[], readonly sprites: RoomSprite[]) {}
  get bounds(): Box { return (this.#b ??= union(this.sprites.filter((s) => s.pixi.visible && s.bounds.width > 0).map((s) => s.bounds))); }
}

function union(boxes: Box[]): Box {
  if (!boxes.length) return ZERO;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height); }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** 0xRRGGBB → CSS. */
function hex(c: number, alpha = 1): string {
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  return alpha === 1 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${alpha})`;
}
