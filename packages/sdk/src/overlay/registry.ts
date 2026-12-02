/**
 * Detección de instancias de Pixi v8 en una página que no es nuestra.
 *
 * Pixi v8 llama a dos ganchos globales al arrancar:
 *   globalThis.__PIXI_APP_INIT__(app, VERSION)        -> Application.init()
 *   globalThis.__PIXI_RENDERER_INIT__(renderer, VERSION) -> renderer.init()
 * (pixi.js/lib/utils/global/globalHooks). Si nuestro script corre ANTES que la app
 * (document_start), los atrapamos todos. Los instalamos como propiedad con getter/setter
 * para no pisar a nadie: si la extensión de devtools u otro script asigna su propio gancho
 * después, se encadena en lugar de sustituir al nuestro.
 */
import type { Application, Renderer } from 'pixi.js';
import { onDefineIfInstalled } from '../define-tap';

export type AnyRenderer = Renderer & Record<string, any>;
export type AppListener = (app: Application, version: string) => void;
export type RendererListener = (renderer: AnyRenderer, version: string) => void;

interface Registry {
  apps: Set<Application>;
  renderers: Set<AnyRenderer>;
  /** renderer -> app que lo posee (si se conoce) */
  owners: WeakMap<object, Application>;
  appListeners: Set<AppListener>;
  rendererListeners: Set<RendererListener>;
  version?: string;
  hooksInstalledLate: boolean;
  /** Los oyentes del toque de defineProperty ya están puestos (una vez por reino). */
  tapAttached?: boolean;
  /** Se creó el registro con el documento ya parseado. */
  createdLate?: boolean;
}

const G = globalThis as any;
const KEY = Symbol.for('habbui.registry');
const TAPPED = Symbol.for('habbui.renderTapped');

export function isRenderer(x: any): x is AnyRenderer {
  return !!x && typeof x === 'object' && typeof x.render === 'function' && !!x.runners && 'canvas' in x;
}

export function isApplication(x: any): x is Application {
  return !!x && typeof x === 'object' && 'stage' in x && isRenderer(x.renderer);
}

function installHook(name: string, ours: (...args: any[]) => void): void {
  const chained: Function[] = [];
  const desc = Object.getOwnPropertyDescriptor(G, name);
  const prev = desc ? ('value' in desc ? desc.value : desc.get?.call(G)) : undefined;
  if (typeof prev === 'function') chained.push(prev);

  const dispatch = function (this: unknown, ...args: any[]) {
    try { ours.apply(this, args); } catch (e) { console.error('[habbui]', e); }
    for (const fn of chained) {
      try { fn.apply(this, args); } catch (e) { console.error('[habbui] hook ajeno', e); }
    }
  };

  try {
    Object.defineProperty(G, name, {
      configurable: true,
      enumerable: false,
      get: () => dispatch,
      set: (fn: unknown) => {
        if (typeof fn === 'function' && fn !== dispatch && !chained.includes(fn)) chained.push(fn);
      },
    });
  } catch {
    G[name] = dispatch;
  }
}

function addRenderer(reg: Registry, renderer: AnyRenderer, version: string, app?: Application) {
  if (app) reg.owners.set(renderer, app);
  if (reg.renderers.has(renderer)) return;
  reg.renderers.add(renderer);
  reg.version ??= version;
  for (const l of [...reg.rendererListeners]) {
    try { l(renderer, version); } catch (e) { console.error('[habbui]', e); }
  }
}

function addApp(reg: Registry, app: Application, version: string) {
  if (reg.apps.has(app)) return;
  reg.apps.add(app);
  reg.version ??= version;
  if (isRenderer(app.renderer)) addRenderer(reg, app.renderer as AnyRenderer, version, app);
  for (const l of [...reg.appListeners]) {
    try { l(app, version); } catch (e) { console.error('[habbui]', e); }
  }
}

/**
 * Busca instancias publicadas a mano (convención de pixi-devtools: __PIXI_APP__,
 * __PIXI_RENDERER__, __PIXI_DEVTOOLS__). Sirve cuando el script se inyecta tarde.
 */
export function adoptGlobals(): boolean {
  const reg = getRegistry();
  const before = reg.renderers.size;
  const v = reg.version ?? G.PIXI?.VERSION ?? 'unknown';
  const dev = G.__PIXI_DEVTOOLS__;
  // __habboAirLauncher: el cliente HTML5 de Habbo (hasta la build 122) publicaba ahí su Application de Pixi.
  for (const cand of [G.__PIXI_APP__, dev?.app, G.__habboAirLauncher?.application]) if (isApplication(cand)) addApp(reg, cand, v);
  for (const cand of [G.__PIXI_RENDERER__, dev?.renderer]) if (isRenderer(cand)) addRenderer(reg, cand, v);
  return reg.renderers.size > before;
}

/**
 * Cliente de Habbo build 126+: sin ganchos de Pixi. Application se delata al definirse `ticker`/`resizeTo`
 * (sus plugins, con renderer y stage ya puestos) y, si no, en su primer render().
 */
function attachTap(reg: Registry) {
  if (reg.tapAttached) return;
  const rendered = new WeakSet<object>();
  // Solo si el toque ya está puesto (early.js): getRegistry() se evalúa en todos los frames y no debe instalarlo.
  const off = onDefineIfInstalled((o, p, d) => {
    if (p === 'ticker' || p === 'resizeTo') {
      if (isApplication(o)) addApp(reg, o, reg.version ?? 'unknown');
    } else if (p === 'name' && typeof o === 'function' && (d?.value === '_Application' || d?.value === 'Application')) {
      const proto = o.prototype;
      const render = proto?.render;
      if (typeof render !== 'function' || render[TAPPED]) return;
      const wrapped = function (this: any, ...args: any[]) {
        if (this && typeof this === 'object' && !rendered.has(this)) {
          rendered.add(this);
          try { if (isApplication(this)) addApp(reg, this, reg.version ?? 'unknown'); } catch { /* nunca rompe el render */ }
        }
        return render.apply(this, args);
      };
      wrapped[TAPPED] = true;
      Object.defineProperty(proto, 'render', { value: wrapped, writable: true, configurable: true, enumerable: false });
    }
  });
  reg.tapAttached = !!off;
}

export function getRegistry(): Registry {
  const old = G[KEY] as Registry | undefined;
  if (old) {
    // Registro creado por una copia anterior del SDK: se completan los campos que falten.
    old.apps ??= new Set(); old.renderers ??= new Set(); old.owners ??= new WeakMap();
    old.appListeners ??= new Set(); old.rendererListeners ??= new Set();
    attachTap(old);
    return old;
  }
  const reg: Registry = {
    apps: new Set(),
    renderers: new Set(),
    owners: new WeakMap(),
    appListeners: new Set(),
    rendererListeners: new Set(),
    // Si ya hay un PIXI global con versión, la librería cargó antes que nosotros.
    hooksInstalledLate: typeof G.PIXI?.VERSION === 'string',
    createdLate: typeof document !== 'undefined' && document.readyState !== 'loading',
  };
  G[KEY] = reg;
  installHook('__PIXI_APP_INIT__', function (this: unknown, app: Application, version: string) {
    // Pixi lo llama como método estático con this = app; el primer argumento también es la app.
    const a = isApplication(app) ? app : (this as Application);
    if (isApplication(a)) addApp(reg, a, version);
  });
  installHook('__PIXI_RENDERER_INIT__', (renderer: AnyRenderer, version: string) => {
    if (isRenderer(renderer)) addRenderer(reg, renderer, version);
  });
  attachTap(reg);
  return reg;
}

/** Llama a `cb` con cada renderer existente y con los que aparezcan. Devuelve para darse de baja. */
export function onRenderer(cb: RendererListener): () => void {
  const reg = getRegistry();
  adoptGlobals();
  for (const r of reg.renderers) cb(r, reg.version ?? 'unknown');
  reg.rendererListeners.add(cb);
  return () => reg.rendererListeners.delete(cb);
}

/** Llama a `cb` con cada Application existente y con las que aparezcan. */
export function onApplication(cb: AppListener): () => void {
  const reg = getRegistry();
  adoptGlobals();
  for (const a of reg.apps) cb(a, reg.version ?? 'unknown');
  reg.appListeners.add(cb);
  return () => reg.appListeners.delete(cb);
}

export function ownerOf(renderer: AnyRenderer): Application | undefined {
  return getRegistry().owners.get(renderer);
}

/** Registra a mano una app o renderer que hayas conseguido por tu cuenta. */
export function register(appOrRenderer: Application | Renderer): void {
  const reg = getRegistry();
  const v = reg.version ?? G.PIXI?.VERSION ?? 'unknown';
  if (isApplication(appOrRenderer)) addApp(reg, appOrRenderer, v);
  else if (isRenderer(appOrRenderer)) addRenderer(reg, appOrRenderer, v);
  else throw new TypeError('[habbui] register(): no parece una Application ni un Renderer de Pixi v8');
}
