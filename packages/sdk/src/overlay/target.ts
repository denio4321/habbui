/**
 * PixiTarget: envoltorio sobre un renderer (y su Application, si la hay) de la página anfitriona.
 * Da acceso a la escena, a un bucle por fotograma y a la conversión de coordenadas
 * Pixi <-> pantalla, sin cargar una segunda copia de Pixi.
 */
import type { Application, Container } from 'pixi.js';
import { ownerOf, type AnyRenderer } from './registry';

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; width: number; height: number }

export type FrameCallback = (target: PixiTarget) => void;

/** Nombres de `renderPipeId` -> clase. Lo que hay en la escena del anfitrión. */
export type DiscoveredClasses = Partial<Record<
  'container' | 'sprite' | 'graphics' | 'text' | 'bitmapText' | 'htmlText' | 'mesh'
  | 'nineSliceSprite' | 'tilingSprite' | 'particle' | (string & {}),
  new (...args: any[]) => any
>>;

const targets = new WeakMap<object, PixiTarget>();

export class PixiTarget {
  readonly renderer: AnyRenderer;
  readonly version: string;
  private _root?: Container;
  private _before = new Set<FrameCallback>();
  private _after = new Set<FrameCallback>();
  private _screenOpts = new WeakSet<object>();
  private _probe: any;
  private _classes: DiscoveredClasses = {};

  /** Un solo PixiTarget por renderer. */
  static for(renderer: AnyRenderer, version = 'unknown'): PixiTarget {
    let t = targets.get(renderer);
    if (!t) { t = new PixiTarget(renderer, version); targets.set(renderer, t); }
    return t;
  }

  private constructor(renderer: AnyRenderer, version: string) {
    this.renderer = renderer;
    this.version = version;
    // Escuchamos los runners del renderer: se ejecutan en cada render(), lo dispare
    // el ticker de la Application o un bucle propio del anfitrión.
    this._probe = {
      prerender: (opts: any) => {
        if (!this.isScreenRender(opts)) { if (opts) this._screenOpts.delete(opts); return; }
        if (opts) this._screenOpts.add(opts);
        if (opts?.container) this._root = opts.container;
        for (const cb of [...this._before]) safe(cb, this);
      },
      postrender: (opts: any) => {
        // Desde el build 119 (Pixi más nuevo), al llegar a postrender opts.target ya es una Texture aunque en
        // prerender fuera la pantalla: el fotograma de pantalla se reconoce por su objeto de opciones.
        if (!(opts && this._screenOpts.has(opts)) && !this.isScreenRender(opts)) return;
        for (const cb of [...this._after]) safe(cb, this);
      },
    };
    renderer.runners.prerender.add(this._probe);
    renderer.runners.postrender.add(this._probe);
  }

  get app(): Application | undefined { return ownerOf(this.renderer); }

  /** Raíz de la escena: app.stage o, si no hay app, el último contenedor que se pintó en pantalla. */
  get stage(): Container | undefined {
    return (this.app?.stage as Container | undefined) ?? this._root ?? this.renderer.lastObjectRendered;
  }

  get canvas(): HTMLCanvasElement { return this.renderer.canvas as HTMLCanvasElement; }

  /** Tamaño lógico de la pantalla de Pixi (las unidades de toGlobal). */
  get screen(): Rect { return this.renderer.screen; }

  get destroyed(): boolean { return !this.renderer.runners; }

  private isScreenRender(opts: any): boolean {
    const screenTarget = this.renderer.view?.renderTarget;
    return !opts?.target || !screenTarget || opts.target === screenTarget;
  }

  /** Antes de pintar cada fotograma en pantalla (buen momento para tocar la escena). */
  beforeRender(cb: FrameCallback): () => void { this._before.add(cb); return () => this._before.delete(cb); }

  /** Después de pintar cada fotograma (buen momento para leer posiciones y mover el DOM). */
  afterRender(cb: FrameCallback): () => void { this._after.add(cb); return () => this._after.delete(cb); }

  // ---------- coordenadas ----------

  /** Punto global de Pixi -> coordenadas de cliente (las de getBoundingClientRect / MouseEvent). */
  toClient(p: Point, rect = this.canvas.getBoundingClientRect()): Point {
    const s = this.screen;
    return { x: rect.left + (p.x * rect.width) / s.width, y: rect.top + (p.y * rect.height) / s.height };
  }

  /** Coordenadas de cliente -> punto global de Pixi. */
  fromClient(p: Point, rect = this.canvas.getBoundingClientRect()): Point {
    const s = this.screen;
    return { x: ((p.x - rect.left) * s.width) / rect.width, y: ((p.y - rect.top) * s.height) / rect.height };
  }

  /** Escala CSS px por unidad global de Pixi (x, y). */
  cssScale(rect = this.canvas.getBoundingClientRect()): Point {
    const s = this.screen;
    return { x: rect.width / s.width, y: rect.height / s.height };
  }

  // ---------- escena ----------

  /** Recorre la escena en profundidad. Devuelve `false` desde fn para no bajar a los hijos de ese nodo. */
  walk(fn: (node: Container, depth: number) => void | boolean, root: Container | undefined = this.stage): void {
    if (!root) return;
    const visit = (n: Container, d: number) => {
      if (fn(n, d) === false) return;
      const kids = n.children;
      for (let i = 0; i < kids.length; i++) visit(kids[i] as Container, d + 1);
    };
    visit(root, 0);
  }

  find<T extends Container = Container>(pred: (n: Container) => boolean, root?: Container): T | undefined {
    let found: Container | undefined;
    this.walk((n) => { if (found) return false; if (pred(n)) { found = n; return false; } }, root);
    return found as T | undefined;
  }

  findAll<T extends Container = Container>(pred: (n: Container) => boolean, root?: Container): T[] {
    const out: Container[] = [];
    this.walk((n) => { if (pred(n)) out.push(n); }, root);
    return out as T[];
  }

  /** Busca por `label` (v8) exacto o por expresión regular. */
  findByLabel<T extends Container = Container>(label: string | RegExp, root?: Container): T | undefined {
    return this.find<T>((n) => matchLabel(n, label), root);
  }

  /** ¿Está el nodo en la escena y visible (él y todos sus padres)? */
  isShown(node: Container | null | undefined): boolean {
    const root = this.stage;
    let c: any = node;
    while (c) {
      if (c.destroyed || !c.visible) return false;
      if (c === root) return true;
      c = c.parent;
    }
    return false;
  }

  // ---------- clases del anfitrión ----------

  /**
   * Clases de Pixi que usa el anfitrión, sacadas de los objetos de su escena.
   * Hay que construir con ELLAS (no con un `import 'pixi.js'` propio): dos copias de Pixi
   * no comparten extensiones ni `instanceof`.
   * Si la página expone `window.PIXI` (build UMD), se usa eso directamente.
   */
  classes(refresh = false): DiscoveredClasses {
    const PIXI = (globalThis as any).PIXI;
    if (PIXI?.Container) {
      return {
        container: PIXI.Container, sprite: PIXI.Sprite, graphics: PIXI.Graphics, text: PIXI.Text,
        bitmapText: PIXI.BitmapText, htmlText: PIXI.HTMLText, mesh: PIXI.Mesh,
        nineSliceSprite: PIXI.NineSliceSprite, tilingSprite: PIXI.TilingSprite, particle: PIXI.ParticleContainer,
      };
    }
    if (refresh || !this._classes.container) {
      const out = this._classes;
      const stage = this.stage;
      if (stage) out.container ??= baseContainerClass(stage);
      this.walk((n: any) => {
        const id = n.renderPipeId;
        if (typeof id === 'string' && id !== 'renderGroup' && !out[id]) out[id] = n.constructor;
      });
    }
    return this._classes;
  }

  /** La clase Container del anfitrión (siempre disponible en cuanto hay escena). */
  containerClass(): new () => Container {
    const C = this.classes().container;
    if (!C) throw new Error('[habbui] Aún no hay escena: espera al primer fotograma (waitForPixi ya lo hace).');
    return C as new () => Container;
  }

  /** Detiene la escucha de fotogramas. No toca nada del anfitrión. */
  dispose(): void {
    const p = this._probe;
    // Diferido: SystemRunner.emit cachea la longitud y falla si quitamos durante la emisión.
    queueMicrotask(() => {
      this.renderer.runners?.prerender?.remove(p);
      this.renderer.runners?.postrender?.remove(p);
    });
    this._before.clear();
    this._after.clear();
    targets.delete(this.renderer);
  }
}

function safe(cb: FrameCallback, t: PixiTarget) {
  try { cb(t); } catch (e) { console.error('[habbui] callback de fotograma', e); }
}

function matchLabel(n: any, label: string | RegExp): boolean {
  const l = n.label ?? n.name;
  if (typeof l !== 'string') return false;
  return typeof label === 'string' ? l === label : label.test(l);
}

/**
 * Sube por la cadena de prototipos hasta la clase que define `addChild` como propio:
 * esa es Container (las subclases del anfitrión no lo redefinen normalmente).
 */
function baseContainerClass(obj: object): new () => Container {
  let proto = Object.getPrototypeOf(obj);
  let found = proto?.constructor;
  while (proto && proto !== Object.prototype) {
    if (Object.prototype.hasOwnProperty.call(proto, 'addChild')) found = proto.constructor;
    proto = Object.getPrototypeOf(proto);
  }
  return found;
}
