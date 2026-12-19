/**
 * Módulos: la unidad que se activa y desactiva en Habbui Studio.
 *
 *   Habbui.modules.register({
 *     id: 'hola', name: 'Hola',
 *     setup(ctx) {
 *       ctx.ext.interceptByHeaderId(Habbui.HDirection.TOCLIENT, 636, (m) => ctx.log('pong', m.getPacket().readInteger()));
 *       const p = ctx.ui.panel({ title: 'Hola' });
 *     },
 *   });
 *
 * Todo lo que el módulo crea a través de `ctx` (interceptores, paneles, overlays, bucles) se deshace
 * solo al desactivarlo. Si `setup` devuelve una función, también se llama al desactivar.
 */
import { Emitter } from './protocol/emitter';
import { Extension } from './client/extension';
import { HabboRoom, type Overlay, type OverlayContent, type OverlayOptions, type OverlayTarget, type DrawContext, type RoomObjectView } from './client/room';
import type { RoomAvatar, AvatarsStatus } from './client/avatars';
import type { ObjectTransform, ObjectTransformHandle } from './client/transform';
import type { DragHandle, DragOptions } from './overlay/drag';
import { createModuleLayer, type ModuleLayer } from './overlay/module-layer';
import type { Container } from 'pixi.js';
import type { PacketInfoJSON, PacketStructureJSON } from './protocol/packetinfo';
import { inject, type Injection } from './overlay';
import { h, ICONS, type Panel, type PanelOptions } from './overlay/ui';
import * as SDK from './index';
import { ModuleStorage, type StorageBackend } from './modules-storage';
import { ModuleNet, type NetApi, type NetBackend } from './modules-net';
import { peekModule, createToggleWatcher, userScriptsLabel, scanInvisibles, type ToggleWatcher } from './modules-peek';

export { ModuleStorage, localStorageStorage } from './modules-storage';
export type { StorageBackend, StorageApi } from './modules-storage';
export { ModuleNet, NetError, normalizeNetRequest } from './modules-net';
export type { NetApi, NetBackend, NetErrorCode, NetMethod, NetRequestInit, NetResponse, NetSecretStatus, NetAuthorizeOptions, NetWireRequest, NetWireResponse } from './modules-net';
export { peekModule, peekNetwork, isNetworkHost, NETWORK_MAX, createToggleWatcher, userScriptsLabel, USER_SCRIPTS_LABELS, scanInvisibles, INVISIBLE_RE } from './modules-peek';
export type { ToggleWatcher, ToggleWatcherOptions, InvisibleMark, InvisibleScan } from './modules-peek';
import { StatsCollector, createClientStats, createSeriesChart, makeDraggable, createViewGate, fmtBytes, fmtCount, fmtDuration, HUB_CSS, LATENCY_OUT, LATENCY_IN, type StatsSource } from './modules-hub';
export { StatsCollector, createViewGate, clampPos, fmtBytes, fmtDuration } from './modules-hub';
export type { StatsSource, StatsSnapshot, PacketEvent } from './modules-hub';

type Cleanup = () => void;

export interface ModuleDefinition {
  /** Identificador único y estable (se usa para guardar si está activo). */
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  /** Activo la primera vez que se ve. Por defecto false. */
  enabledByDefault?: boolean;
  /**
   * Hosts a los que el módulo puede conectarse con `ctx.net` (nombres en minúsculas, sin https://). Lista literal de textos:
   * Studio la lee del código sin ejecutarlo y el usuario la acepta al instalar. Máximo 20.
   */
  network?: string[];
  setup(ctx: ModuleContext): void | Cleanup | Promise<void | Cleanup>;
}

export interface ModuleContext {
  readonly id: string;
  /** Extension con la API de G-Node, ya conectada. Se desengancha al desactivar. */
  readonly ext: Extension;
  /** Sala: overlays y bucles que se limpian al desactivar. */
  readonly room: ScopedRoom;
  /** Interfaz: paneles que se cierran al desactivar. */
  readonly ui: ScopedUI;
  /**
   * Con Habbui Studio: el almacenamiento de la extensión, separado por módulo y cargado antes de `setup`. `get` es
   * síncrono; `set` se guarda de forma asíncrona. Sin Studio: localStorage de la página con el prefijo `habbui:<id>:`.
   * No es una barrera frente a código de la misma página que enganche el SDK o el propio módulo. No guardes contraseñas
   * ni tokens.
   */
  readonly storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
  /** Red del módulo: solo los hosts de `network`. Con Studio la hace la extensión, sin cookies; sin Studio, el `fetch` de la página. */
  readonly net: NetApi;
  log(...args: unknown[]): void;
  onCleanup(fn: Cleanup): void;
}

export interface ScopedRoom {
  readonly raw: HabboRoom;
  objects(): RoomObjectView[];
  object(id: string | number): RoomObjectView | undefined;
  /** Avatares de la sala con su índice y, si están disponibles, nombre y figura. `[]` hasta localizarlos. */
  avatars(): RoomAvatar[];
  avatar(id: string): RoomAvatar | null;
  avatarsStatus(): AvatarsStatus;
  overlay(target: OverlayTarget, content: OverlayContent, opts?: OverlayOptions): Overlay;
  renderOnObject(id: string | number, draw: (ctx: DrawContext) => void, opts?: OverlayOptions): Overlay;
  renderOnSprite(sprite: OverlayTarget, draw: (ctx: DrawContext) => void, opts?: OverlayOptions): Overlay;
  onFrame(cb: (objects: RoomObjectView[]) => void): Cleanup;
  /** Transformación visual local de un objeto; se quita sola al desactivar el módulo. */
  transformObject(id: string | number, t?: ObjectTransform): ObjectTransformHandle;
  /** Hace arrastrable un objeto dibujado; la pulsación que toma no llega al juego. Se quita sola al desactivar el módulo. */
  drag(node: Container, opts?: DragOptions): DragHandle;
}

/** @internal Para pruebas. */
export { createModuleLayer };
export type { ModuleLayer };

export interface ScopedUI {
  readonly raw: Injection;
  panel(opts?: PanelOptions): Panel;
  toast(message: string, ms?: number): void;
  h: typeof h;
  /** Capa Pixi nueva para este módulo, encima del juego. Cada llamada crea una; la última creada o subida queda encima. */
  layer(opts?: { label?: string }): ModuleLayer;
}

export interface ModuleState {
  readonly definition: ModuleDefinition;
  enabled: boolean;
  running: boolean;
  error: string | null;
}

export interface ManagerOptions {
  /** Tabla de nombres de paquetes para las Extension de los módulos. */
  packetNames?: PacketInfoJSON[];
  /** Estructuras por dirección y nombre (sin ids) para los nombres que llegan de Sulek. */
  packetStructures?: PacketStructureJSON[];
  /** Mostrar el panel del gestor. Por defecto true. */
  panel?: boolean;
  /** Título del panel. */
  title?: string;
  /** Índice del catálogo oficial. Por defecto https://habbui.deniolabs.dev/modules/index.json */
  catalogUrl?: string;
  /**
   * Módulos que antes venían integrados y ahora se instalan desde el catálogo. Si el usuario tenía guardado el estado
   * (activado o no) del integrado y el host aún no lo tiene, el menú ofrece instalarlo una sola vez.
   */
  movedModules?: Array<{ id: string; name: string; url: string }>;
  /** Versión que se muestra en la cabecera del hub. */
  version?: string;
  /** Ids de los módulos integrados: salen en «Integrados» con su botón «Abrir», aparte de «Tus módulos». */
  builtinIds?: string[];
  /** De dónde salen las estadísticas del hub (por defecto, la conexión real con el cliente). */
  stats?: StatsSource;
  /**
   * Quien guarda, instala y actualiza los módulos de terceros (Habbui Studio de la tienda: su service worker, con
   * `chrome.userScripts`). Con `host`, el gestor NUNCA evalúa texto: los módulos llegan por la cola
   * `globalThis.__habbuiQueue` y el almacenamiento y las actualizaciones se delegan. También desactiva la vigilancia
   * de archivos. Sin `host` todo funciona como siempre (con el subpath `habbui/modules/eval`).
   */
  host?: ModuleHost;
}

/** Registro de un módulo instalado en el host (sin el código). */
export interface HostModuleRecord {
  id: string;
  name: string;
  version?: string;
  origin: string;
  kind?: InstallKind;
  url?: string;
  hash?: string;
  enabled?: boolean;
  installedAt?: number;
  /** Hosts a los que el usuario dejó conectarse al módulo (`ctx.net`). */
  network?: string[];
  /** Studio lo ha desactivado porque el Market retiró esta versión. */
  revoked?: { at: number; version?: string };
  /** Firmado por el Market (Studio verificó la firma al instalarlo). */
  signed?: { keyId: string; version: string };
}

/** Petición de instalación de un módulo. Con `url` (kinds 'url' y 'catalog') el host descarga el código él mismo. */
export interface HostInstallRequest { source?: string; origin: string; kind?: InstallKind; url?: string }
/** Varios módulos a la vez (migración desde la versión anterior, que guardaba el código en localStorage). */
export interface HostInstallBatch { batch: Array<HostInstallRequest & { source: string }> }
/** El host no registra nada solo: abre una revisión donde el usuario lee el código y acepta. */
export interface HostInstallResult { status: 'review' }

/** Lo que implementa Studio (su service worker) para gestionar módulos de terceros sin evaluar texto. */
export interface ModuleHost {
  install(req: HostInstallRequest | HostInstallBatch): Promise<HostInstallResult>;
  uninstall(id: string): Promise<void>;
  list(): Promise<HostModuleRecord[]>;
  /** Módulos con versión nueva en su URL. */
  checkUpdates(): Promise<Array<{ id: string; version?: string }>>;
  /**
   * El host descarga la versión nueva desde la URL guardada; nunca recibe código de la página. `'review'`: la
   * actualización espera a que el usuario la acepte en la ventana de revisión del host.
   */
  applyUpdate(id: string): Promise<void | 'review'>;
  status(): Promise<{ userScripts: boolean }>;
  /** Abre los detalles de la extensión para activar el interruptor «Allow User Scripts» de Chrome. */
  openSettings?(): Promise<void>;
  /** Abre la guía ilustrada de la extensión para encontrar ese interruptor. */
  openGuide?(): Promise<void>;
  /** El host avisa de que su lista cambió (p. ej. tras aceptar una instalación). Devuelve la función para dejar de escuchar. */
  onChange?(cb: () => void): () => void;
}

/** Elemento de la cola `globalThis.__habbuiQueue`: lo empuja el user script de cada módulo. */
export interface QueueItem {
  id: string;
  factory: ModuleFactory;
  /** Primera instalación: el módulo arranca activado si el usuario no había elegido antes. */
  fresh?: boolean;
  /** Capacidad de almacenamiento del módulo (solo con Studio): el SDK la reclama una vez al recibir el elemento. */
  storage?: { claim(): StorageBackend };
  /** Capacidad de red del módulo (solo con Studio): el SDK la reclama una vez al recibir el elemento. */
  net?: { claim(): NetBackend };
}
export type ModuleFactory = (Habbui: any, module: { exports: any }, exports: any) => void;

/** Entrada del catálogo oficial de módulos. */
export interface CatalogModule {
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  url: string;
  /** Módulo de demostración (el catálogo lo marca; Studio muestra una etiqueta «Demo»). Opcional. */
  demo?: boolean;
}

/** Cómo llegó un módulo instalado: de ello depende cómo se actualiza. */
export type InstallKind = 'url' | 'file' | 'paste' | 'catalog';

export interface InstallMeta { kind?: InstallKind; url?: string }

const STORE = 'habbui:modules';
const INSTALLED = 'habbui:installed';
const CATALOG_URL = 'https://habbui.deniolabs.dev/modules/index.json';
const UPDATE_EVERY = 10 * 60 * 1000;

/** Módulo instalado por el usuario: su código queda guardado y se carga al abrir el juego. */
export interface InstalledModule {
  id: string;
  name: string;
  version?: string;
  /** De dónde salió: 'archivo x.js', 'código pegado' o la URL. */
  origin: string;
  source: string;
  installedAt: number;
  /** Cómo se instaló. Los registros antiguos no lo tienen: se deduce de `origin`. */
  kind?: InstallKind;
  /** URL de origen (kind 'url' o 'catalog'), para buscar actualizaciones. */
  url?: string;
  /** Huella SHA-256 del código guardado. */
  hash?: string;
  /** Solo con host: ver `HostModuleRecord`. */
  revoked?: { at: number; version?: string };
  signed?: { keyId: string; version: string };
}

/** Cómo se abre la revisión de un módulo que no es una instalación nueva. */
export type ReviewMode =
  | { kind: 'saved'; id: string }
  | { kind: 'update'; id: string; prevHash?: string; newHash: string; prevVersion?: string; newVersion?: string };

/** Huella del código (SHA-256 en hexadecimal; si no hay WebCrypto, una huella simple). */
async function hashText(text: string): Promise<string> {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    let a = 5381, b = 52711;
    for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = (a * 33) ^ c; b = (b * 31 + c) | 0; }
    return `x${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}${text.length}`;
  }
}

function kindOf(rec: InstalledModule): InstallKind {
  if (rec.kind) return rec.kind;
  if (/^https:\/\//.test(rec.origin)) return 'url';
  if (rec.origin.startsWith('archivo ')) return 'file';
  return 'paste';
}
const recUrl = (rec: InstalledModule) => rec.url ?? (/^https:\/\//.test(rec.origin) ? rec.origin : undefined);

const URL_MSG = 'La URL tiene que empezar por https:// y no llevar usuario ni contraseña.';

/** URL https sin usuario, contraseña ni fragmento, con el `href` que resuelve WHATWG URL. `undefined` si no cumple. */
/** Los tres métodos de avatares de `ctx.room`: delegan en la sala. */
export function avatarApi(room: Pick<HabboRoom, 'avatars' | 'avatar' | 'avatarsStatus'>): Pick<ScopedRoom, 'avatars' | 'avatar' | 'avatarsStatus'> {
  return { avatars: () => room.avatars(), avatar: (id) => room.avatar(id), avatarsStatus: () => room.avatarsStatus() };
}

export function normalizeModuleUrl(u: unknown): string | undefined {
  if (typeof u !== 'string') return undefined;
  let url: URL;
  try { url = new URL(u.trim()); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  url.hash = '';
  return url.href;
}

/** Mismo origin que `base`, ruta dentro de la de `base` y sin barras codificadas (%2f, %5c) que la camuflen. */
export function isUnderBase(url: string, base: string): boolean {
  let a: URL, b: URL;
  try { a = new URL(url); b = new URL(base); } catch { return false; }
  if (a.origin !== b.origin || !a.pathname.startsWith(b.pathname)) return false;
  return !/%2f|%5c/i.test(a.pathname);
}

/** Fuente oficial: viene del catálogo (no tecleada), con la misma URL que `origin`, y bajo la carpeta del catálogo. */
export function isOfficialSource(origin: string, meta: InstallMeta, base: string): boolean {
  if (meta.kind !== 'catalog' || !meta.url) return false;
  const u = normalizeModuleUrl(meta.url);
  return !!u && u === normalizeModuleUrl(origin) && isUnderBase(u, base);
}

/** ¿Es la misma fuente? URL contra URL (normalizadas); el resto (archivo, pegado) por igualdad de texto. */
function sameSource(a: string, b: string): boolean {
  const na = normalizeModuleUrl(a), nb = normalizeModuleUrl(b);
  return na || nb ? na === nb : a === b;
}

const STALE_EXT = 'Recarga Habbui Studio en chrome://extensions (la extensión y la página no coinciden)';

/** Huella corta y barata (djb2) de un texto: sirve de clave para las marcas de migración. */
function quickHash(text: string): string {
  let a = 5381;
  for (let i = 0; i < text.length; i++) a = ((a * 33) ^ text.charCodeAt(i)) >>> 0;
  return `${a.toString(36)}${text.length.toString(36)}`;
}

/** El interruptor de scripts de usuario de Chrome está apagado: nada de terceros puede instalarse ni cargarse. */
export class UserScriptsOffError extends Error {
  constructor(label: string = userScriptsLabel(globalThis.navigator?.language)) {
    super(`activa «${label}» en los detalles de la extensión`);
    this.name = 'UserScriptsOffError';
  }
}

const toInstalled = (r: HostModuleRecord): InstalledModule =>
  ({ id: r.id, name: r.name, version: r.version, origin: r.origin, source: '', installedAt: r.installedAt ?? 0, kind: r.kind, url: r.url, hash: r.hash, revoked: r.revoked, signed: r.signed });

/** Evalúa el texto de un módulo y devuelve su definición. Lo aporta `habbui/modules/eval`; con un host no se usa. */
export type Evaluator = (source: string) => ModuleDefinition;

/**
 * Ejecuta la fábrica de un módulo con el mismo shim que siempre (`Habbui`, `module`, `exports`) y devuelve su definición
 * sin registrarla. El módulo puede llamar a `Habbui.modules.register({...})` o asignar `module.exports = {...}`.
 */
export function runModuleFactory(factory: ModuleFactory): ModuleDefinition {
  const captured: ModuleDefinition[] = [];
  const shim = { ...SDK, modules: { register: (d: ModuleDefinition) => { captured.push(d); } } };
  const module = { exports: {} as any };
  factory(shim, module, module.exports);
  const def = captured[0] ?? module.exports?.default ?? module.exports;
  if (!def || typeof def.id !== 'string' || !def.id || typeof def.setup !== 'function') {
    throw new Error('el código no define un módulo: llama a Habbui.modules.register({ id, name, setup(ctx) { … } })');
  }
  return { ...def, name: def.name || def.id };
}

/**
 * Enlaza la cola `__habbuiQueue` de `g`: procesa lo que ya había y, desde entonces, cada `push` al momento.
 * Resuelve el orden entre el content script de Studio y los user scripts, que en `document_idle` no está garantizado.
 *
 * Sin `host` la cola también se procesa tal cual: quien empuja un módulo ya ejecuta JavaScript en esta página, así que
 * no gana nada que no tuviera. No se guarda: lo que llega por la cola no se vuelve a cargar en la sesión siguiente.
 */
export function bindQueue(g: { __habbuiQueue?: unknown }, handle: (item: QueueItem) => void): void {
  const q: QueueItem[] = Array.isArray(g.__habbuiQueue) ? (g.__habbuiQueue as QueueItem[]) : (g.__habbuiQueue = []) as QueueItem[];
  const safe = (it: QueueItem) => { try { handle(it); } catch (e) { console.error('[habbui] cola de módulos', e); } };
  const pending = q.splice(0);
  q.push = (...items: QueueItem[]) => { for (const it of items) safe(it); return q.length; };
  for (const it of pending) safe(it);
}

/**
 * Módulos guardados por la versión anterior de Studio (código en localStorage) que el host aún no tiene.
 * Descarta lo que no sea un registro con `id` y `source`; si un id se repite, gana el último.
 */
export function selectMigratable(legacy: unknown, present: Iterable<string>): InstalledModule[] {
  if (!Array.isArray(legacy)) return [];
  const have = new Set(present);
  const byId = new Map<string, InstalledModule>();
  for (const r of legacy) {
    if (!r || typeof r.id !== 'string' || !r.id || typeof r.source !== 'string' || !r.source.trim()) continue;
    if (have.has(r.id)) continue;
    byId.set(r.id, { ...r, name: typeof r.name === 'string' && r.name ? r.name : r.id, origin: typeof r.origin === 'string' ? r.origin : 'migrado' });
  }
  return [...byId.values()];
}

// ---------- IndexedDB: manejadores de archivo vigilados (no caben en localStorage) ----------
function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    try {
      const open = indexedDB.open('habbui', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('handles');
      open.onerror = () => resolve(undefined);
      open.onsuccess = () => {
        const tx = open.result.transaction('handles', mode);
        const req = run(tx.objectStore('handles'));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
        tx.oncomplete = () => open.result.close();
      };
    } catch { resolve(undefined); }
  });
}
const handleGet = (id: string) => idb<any>('readonly', (s) => s.get(id));
const handlePut = (id: string, h: unknown) => idb('readwrite', (s) => s.put(h, id));
const handleDel = (id: string) => idb('readwrite', (s) => s.delete(id));
export const canWatchFiles = (): boolean => typeof (globalThis as any).showOpenFilePicker === 'function';

interface Watcher { handle: any; last: number; state: 'on' | 'paused' }

export class ModuleManager extends Emitter {
  #modules = new Map<string, { definition: ModuleDefinition; enabled: boolean; running: boolean; error: string | null; cleanups: Cleanup[] }>();
  #started = false;
  #opts: ManagerOptions = {};
  /** Paneles abiertos por cada módulo: «Abrir» en el hub los enseña. */
  #panels = new Map<string, Panel[]>();
  #hubSync?: () => void;
  #hubChip?: () => void;
  /**
   * Sin host: módulos guardados en `localStorage['habbui:installed']` que NO se han ejecutado en esta sesión. Su código
   * solo se evalúa tras una revisión con clic (`#activateSaved`). Un script ajeno con acceso a esta página puede haber
   * cambiado lo guardado, así que arrancar sin preguntar sería ejecutar su código.
   */
  #dormant = new Map<string, { rec: InstalledModule; state: 'pending' | 'error'; error?: string }>();
  /** Lo fija `mountMenu`: abre la pestaña «Instalar» con la revisión de un módulo guardado o de una actualización. */
  #openReview?: (source: string, origin: string, meta: InstallMeta, mode?: ReviewMode) => void;
  #evaluator?: Evaluator;
  #ui?: Injection;
  #room?: HabboRoom;

  /** Registra un módulo. Si el gestor ya arrancó y el módulo estaba activo, lo arranca. */
  register(def: ModuleDefinition): void {
    if (!def?.id || typeof def.setup !== 'function') throw new Error('[habbui] módulo inválido: necesita id y setup()');
    const existing = this.#modules.get(def.id);
    if (existing) {
      // Mismo id: es una versión nueva del módulo (recarga en caliente). Se desmonta la anterior,
      // se cambia el código y, si estaba activo, se vuelve a arrancar. El estado activo se conserva.
      this.#cleanup(existing);
      existing.running = false;
      existing.error = null;
      existing.definition = def;
      this.emit('change');
      if (this.#started && existing.enabled) void this.#run(def.id);
      return;
    }
    const saved = this.#saved()[def.id];
    this.#modules.set(def.id, { definition: def, enabled: saved ?? !!def.enabledByDefault, running: false, error: null, cleanups: [] });
    this.emit('change');
    if (this.#started && this.#modules.get(def.id)!.enabled) void this.#run(def.id);
  }

  list(): ModuleState[] {
    return [...this.#modules.values()].map(({ cleanups: _c, ...s }) => s);
  }

  isEnabled(id: string): boolean { return !!this.#modules.get(id)?.enabled; }

  async enable(id: string): Promise<void> { await this.#set(id, true); }

  /** Enciende el módulo si hace falta y enseña sus paneles (desplegados y con un destello). */
  async openModule(id: string): Promise<void> {
    await this.enable(id);
    if (this.#hidden) this.setHidden(false);
    for (const p of this.#panels.get(id) ?? []) {
      p.collapse(false);
      p.root.classList.add('pi-ping');
      window.setTimeout(() => p.root.classList.remove('pi-ping'), 1300);
    }
  }
  async disable(id: string): Promise<void> { await this.#set(id, false); }
  async toggle(id: string): Promise<void> { await this.#set(id, !this.isEnabled(id)); }

  /** Quién evalúa el texto de los módulos cuando no hay `host`. `habbui/modules` (o `habbui/modules/eval`) lo configura. */
  useEvaluator(fn: Evaluator | undefined): void { this.#evaluator = fn; }

  /**
   * Ejecuta la fábrica de un módulo (la que empuja su user script a `__habbuiQueue`) con el shim de siempre y registra
   * la definición. No evalúa texto.
   */
  runFactory(factory: ModuleFactory): ModuleDefinition {
    const def = runModuleFactory(factory);
    this.register(def);
    return def;
  }

  /**
   * Enlaza la cola `__habbuiQueue` y el `host` sin conectar con el cliente ni montar interfaz (pruebas, entornos sin DOM).
   * `start()` y `mountMenu()` ya hacen esto.
   */
  attach(opts: ManagerOptions = {}): void {
    this.#opts = opts;
    this.#loadInstalled();
  }

  /** Conecta con el cliente, arranca los módulos activos y muestra el panel. Llamar una vez. */
  async start(opts: ManagerOptions = {}): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#opts = opts;
    [this.#ui, this.#room] = await Promise.all([inject(), HabboRoom.attach()]);
    this.#loadInstalled();
    if (opts.panel !== false) this.#showPanel();
    for (const [id, m] of this.#modules) if (m.enabled) await this.#run(id);
  }

  // ---------- interno ----------

  #saved(): Record<string, boolean> {
    try { return JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { return {}; }
  }
  #save() {
    // Se parte de lo guardado: con módulos que llegan por la cola, los que aún no se han registrado no pierden su estado.
    const o = this.#saved();
    // Un módulo dormido no se ha cargado: su estado guardado no se pisa con el `false` provisional.
    for (const [id, m] of this.#modules) if (!this.#dormant.has(id)) o[id] = m.enabled;
    localStorage.setItem(STORE, JSON.stringify(o));
  }

  async #set(id: string, on: boolean) {
    const m = this.#modules.get(id);
    if (!m || m.enabled === on) return;
    if (this.#dormant.has(id)) { if (on) this.#reviewSaved(id); return; }
    m.enabled = on;
    this.#save();
    if (this.#started) await (on ? this.#run(id) : this.#stop(id));
    this.emit('change');
  }

  async #run(id: string) {
    const m = this.#modules.get(id)!;
    if (m.running || this.#dormant.has(id)) return;
    m.error = null;
    const cleanups = m.cleanups;
    const track = <T>(value: T, undo: () => void): T => { cleanups.push(undo); return value; };
    const ext = new Extension(
      { name: m.definition.name, description: m.definition.description ?? '', version: m.definition.version ?? '0.0.0', author: m.definition.author ?? '' },
      { packetNames: this.#opts.packetNames, packetStructures: this.#opts.packetStructures },
    );
    track(ext, () => ext.dispose());
    const room = this.#room!;
    const ui = this.#ui!;
    // Se asigna antes de `setup`: con Studio hace falta la carga previa (asíncrona) del almacén del módulo.
    let storage: ModuleContext['storage'] | undefined;
    const ctx: ModuleContext = {
      id,
      ext,
      room: {
        raw: room,
        objects: () => room.objects(),
        object: (oid) => room.object(oid),
        ...avatarApi(room),
        overlay: (t, c, o) => { const ov = room.overlay(t, c, o); return track(ov, () => ov.destroy()); },
        renderOnObject: (oid, d, o) => { const ov = room.renderOnObject(oid, d, o); return track(ov, () => ov.destroy()); },
        renderOnSprite: (s, d, o) => { const ov = room.renderOnSprite(s, d, o); return track(ov, () => ov.destroy()); },
        onFrame: (cb) => { const off = room.onFrame((objs) => cb(objs)); track(off, off); return off; },
        transformObject: (oid, t) => { const th = room.transformObject(oid, t); return track(th, () => th.clear()); },
        drag: (n, o) => { const d = room.drag(n, o); return track(d, () => d.destroy()); },
      },
      ui: {
        raw: ui,
        // Cada panel de módulo: chincheta para fijarlo y una ✕ que apaga el módulo entero.
        panel: (o) => {
          const p = ui.panel({ persist: `module:${id}`, pinnable: true, closable: true, ...o, onClose: () => { o?.onClose?.(); void this.disable(id); } });
          const mine = this.#panels.get(id) ?? [];
          this.#panels.set(id, mine);
          mine.push(p);
          return track(p, () => { p.destroy(); const k = mine.indexOf(p); if (k >= 0) mine.splice(k, 1); });
        },
        toast: (msg, ms) => ui.toast(msg, ms),
        h,
        layer: (o) => {
          const l = createModuleLayer(() => ui.pixi.container, ui.target.containerClass(), o?.label ?? `habbui:module:${id}`);
          return track(l, () => l.destroy());
        },
      },
      storage: { get: (k, fallback) => storage!.get(k, fallback), set: (k, v) => storage!.set(k, v) },
      net: this.#net.api(id, m.definition, !!this.#opts.host, (fn) => { cleanups.push(fn); }),
      log: (...a) => console.log(`%c[${m.definition.name}]`, 'color:#8fd3ff', ...a),
      onCleanup: (fn) => { cleanups.push(fn); },
    };
    try {
      await ext.run();
      storage = await this.#storage.open(id, !!this.#opts.host);
      const undo = await m.definition.setup(ctx);
      if (typeof undo === 'function') cleanups.push(undo);
      m.running = true;
    } catch (e) {
      m.error = e instanceof Error ? e.message : String(e);
      console.error(`[habbui] el módulo ${id} falló al arrancar`, e);
      this.#cleanup(m);
    }
    this.emit('change');
  }

  async #stop(id: string) {
    const m = this.#modules.get(id)!;
    this.#cleanup(m);
    m.running = false;
    this.emit('change');
  }

  #cleanup(m: { cleanups: Cleanup[] }) {
    for (const fn of m.cleanups.splice(0).reverse()) { try { fn(); } catch (e) { console.error('[habbui] limpieza', e); } }
  }

  // ---------- módulos instalados por el usuario (JS) ----------

  #installedIds = new Set<string>();

  /** Registros del host (sin código): con un host son la única lista de módulos instalados. */
  #hostRecs: InstalledModule[] = [];
  #hostLoaded = new Set<string>();
  /** `undefined` hasta que el host contesta. */
  #userScripts?: boolean;
  #migration: InstalledModule[] = [];
  #migrationHash = '';
  /** El puente quedó huérfano (la extensión se recargó o actualizó): hay que recargar el juego. */
  #stale = false;
  /** Con host, nada se carga hasta conocer la lista de módulos del host (así un script ajeno no puede colarse por la cola). */
  #hostReady = false;
  #qbuf: QueueItem[] = [];
  #storage = new ModuleStorage((msg) => this.#toast(msg));
  #net = new ModuleNet();
  #placeholderTimer: unknown;
  /** Ids que Studio ha desactivado por una retirada del Market (se avisa una vez por carga). */
  #retired = new Set<string>();

  #readInstalled(): InstalledModule[] {
    if (this.#opts.host) return this.#hostRecs;
    try { return JSON.parse(localStorage.getItem(INSTALLED) ?? '[]'); } catch { return []; }
  }
  #writeInstalled(list: InstalledModule[]) { localStorage.setItem(INSTALLED, JSON.stringify(list)); }

  /** Módulos instalados por el usuario (código guardado). */
  installed(): InstalledModule[] { return this.#readInstalled(); }

  /**
   * Ejecuta el código de un módulo y devuelve su definición, sin registrarla. El código puede llamar a
   * `Habbui.modules.register({...})` o asignar `module.exports = {...}`.
   */
  evaluate(source: string): ModuleDefinition {
    if (this.#opts.host) throw new Error('[habbui] con un host los módulos no se evalúan: los ejecuta el navegador como scripts de usuario');
    if (!this.#evaluator) throw new Error("[habbui] evaluar texto necesita el subpath 'habbui/modules/eval' (o importar 'habbui/modules')");
    return this.#evaluator(source);
  }

  /**
   * Instala (o actualiza) un módulo desde su código. Queda guardado y activado.
   * `meta` (opcional) dice cómo llegó (`kind`, `url`) para poder buscar actualizaciones; sin él se deduce de `origin`.
   */
  async install(source: string, origin = 'pegado', meta: InstallMeta = {}): Promise<ModuleDefinition | undefined> {
    // Con host: no se registra nada aquí. El host abre su revisión y, tras el clic del usuario, el módulo llega por la cola.
    if (this.#opts.host) { await this.#hostInstall(source, origin, meta); return undefined; }
    const def = await this.#store(source, origin, meta);
    await this.enable(def.id);
    return def;
  }

  /** Evalúa, guarda el registro y registra el módulo (si ya existía, recarga en caliente y conserva si estaba activo). */
  async #store(source: string, origin: string, meta: InstallMeta = {}, expectId?: string): Promise<ModuleDefinition> {
    const def = this.evaluate(source);
    if (expectId && def.id !== expectId) throw new Error(`el código define «${def.id}», no «${expectId}»`);
    const prev = this.#readInstalled().find((m) => m.id === def.id);
    const isUrl = /^https:\/\//.test(origin);
    const kind: InstallKind = meta.kind ?? (isUrl ? 'url' : origin.startsWith('archivo ') ? 'file' : 'paste');
    const wantsUrl = kind === 'url' || kind === 'catalog';
    const url = normalizeModuleUrl(meta.url ?? (wantsUrl ? (isUrl ? origin : prev?.url) : undefined));
    if (wantsUrl) { if (!url) throw new Error(URL_MSG); origin = url; }
    const rec: InstalledModule = { id: def.id, name: def.name, version: def.version, origin, source, installedAt: Date.now(), kind, hash: await hashText(source) };
    if (url) rec.url = url;
    this.#writeInstalled([...this.#readInstalled().filter((m) => m.id !== def.id), rec]);
    this.#installedIds.add(def.id);
    this.#updates.delete(def.id);
    // Instalar o actualizar un módulo dormido es la revisión con clic: sustituye al marcador y lo activa.
    const wasDormant = this.#dormant.delete(def.id);
    this.register(def);
    if (wasDormant) await this.#set(def.id, true);
    return def;
  }

  /** Desinstala un módulo instalado: lo para, lo quita de la lista y borra su código guardado. */
  uninstall(id: string): void {
    const host = this.#opts.host;
    if (host) {
      this.#hostRecs = this.#hostRecs.filter((m) => m.id !== id);
      this.#hostLoaded.delete(id);
      this.#installedIds.delete(id);
      this.#updates.delete(id);
      this.#storage.drop(id);
      this.#net.drop(id);
      host.uninstall(id).catch((e) => this.#toast(`No se pudo desinstalar: ${e instanceof Error ? e.message : e}`));
      this.unregister(id);
      return;
    }
    this.#writeInstalled(this.#readInstalled().filter((m) => m.id !== id));
    this.#installedIds.delete(id);
    this.#dormant.delete(id);
    this.#updates.delete(id);
    this.#watchers.delete(id); this.#watchErr.delete(id);
    void handleDel(id);
    this.unregister(id);
  }

  /** Quita un módulo del gestor (deshaciendo todo lo que creó). */
  unregister(id: string): void {
    const m = this.#modules.get(id);
    if (!m) return;
    this.#cleanup(m);
    this.#modules.delete(id);
    const saved = this.#saved(); delete saved[id];
    localStorage.setItem(STORE, JSON.stringify(saved));
    this.emit('change');
  }

  /** Carga los módulos instalados guardados. Si uno falla, aparece en el menú con su error. */
  #loadInstalled() {
    bindQueue(G, (item) => this.#onQueue(item));
    const host = this.#opts.host;
    if (host) {
      host.onChange?.(() => void this.#syncHost());
      void this.#syncHost();
      return;
    }
    // Sin host no se ejecuta nada guardado al arrancar: cada módulo espera una revisión con clic (`#activateSaved`).
    for (const rec of this.#readInstalled()) {
      this.#installedIds.add(rec.id);
      this.#dormant.set(rec.id, { rec, state: 'pending' });
      this.register({ id: rec.id, name: rec.name, version: rec.version, description: 'Guardado · sin cargar en esta sesión', setup() { throw new Error('pendiente de revisión'); } });
      this.#modules.get(rec.id)!.enabled = false; // sin #save: lo guardado (activo o no) se conserva para cuando se cargue
    }
    void this.#restoreWatchers();
  }

  /** Módulos guardados que esperan revisión en esta sesión (solo sin host). */
  savedPending(): Array<{ id: string; name: string; version?: string; origin: string; state: 'pending' | 'error'; error?: string }> {
    return [...this.#dormant].map(([id, d]) => ({ id, name: d.rec.name, version: d.rec.version, origin: d.rec.origin, state: d.state, error: d.error }));
  }

  /** Abre la revisión del código guardado de un módulo dormido (necesita el menú montado). */
  #reviewSaved(id: string) {
    const dm = this.#dormant.get(id);
    if (!dm || !this.#openReview) return;
    const { rec } = dm;
    this.#openReview(rec.source, rec.origin, { kind: kindOf(rec), url: recUrl(rec) }, { kind: 'saved', id });
  }

  /**
   * Evalúa EL MISMO texto que el usuario acaba de revisar (no vuelve a leer localStorage) y, si define el módulo
   * esperado, lo registra y lo activa. Si falla, el módulo sigue dormido, con el error a la vista.
   */
  async #activateSaved(id: string, source: string): Promise<void> {
    const dm = this.#dormant.get(id);
    if (!dm || this.#opts.host) return;
    let def: ModuleDefinition;
    try {
      def = this.evaluate(source);
      if (def.id !== id) throw new Error(`el código define «${def.id}», no «${id}»`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      dm.state = 'error'; dm.error = msg;
      this.register({ id, name: dm.rec.name, version: dm.rec.version, description: `No se pudo cargar: ${msg}`, setup() { throw new Error(msg); } });
      this.emit('change');
      throw e;
    }
    this.#dormant.delete(id);
    this.register(def);
    await this.#set(id, true);
  }

  #toast(msg: string) { this.#ui?.toast(msg); }

  // ---------- host (Studio de la tienda): módulos que llegan por la cola ----------

  /**
   * Un user script empujó `{id, factory}`: se ejecuta con el shim y se registra. Nunca se evalúa texto. Sin host pasa lo
   * mismo (la cola no se guarda): quien empuja ya ejecuta JavaScript en la página, no gana nada con ello.
   */
  #onQueue(item: QueueItem) {
    const id = item?.id;
    if (typeof id !== 'string' || !id || typeof item.factory !== 'function') return;
    if (this.#opts.host) { this.#storage.claim(item); this.#net.claim(item); } // enseguida, antes de esperar a la lista: la capacidad es de un solo uso
    if (this.#opts.host && (!this.#hostReady || !this.#hostRecs.some((r) => r.id === id))) {
      // Aún no se sabe qué módulos tiene el host (o este id no figura): se espera a la lista y entonces se decide.
      if (this.#qbuf.length < 100) this.#qbuf.push(item);
      if (this.#hostReady) void this.#syncHost(); // quizá es una instalación recién aceptada que todavía no conocemos
      return;
    }
    this.#loadItem(item);
  }

  /** Tras leer la lista del host: carga lo que esperaba en la cola si el host lo conoce y descarta el resto. */
  #drainQueue() {
    const items = this.#qbuf.splice(0);
    for (const it of items) {
      if (this.#hostRecs.some((r) => r.id === it.id)) this.#loadItem(it);
      else { this.#storage.discard(it.id); this.#net.discard(it.id); console.warn(`[habbui] se ignora el módulo «${it.id}»: no está instalado en Studio`); }
    }
  }

  #loadItem(item: QueueItem) {
    const id = item.id;
    if (this.#hostRecs.find((r) => r.id === id)?.revoked) return; // retirado por el Market: no se carga aunque llegue por la cola
    this.#retired.delete(id);
    if (this.#opts.host) this.#storage.prefetch(id);
    this.#installedIds.add(id);
    this.#hostLoaded.add(id);
    try {
      const def = runModuleFactory(item.factory);
      if (def.id !== id) throw new Error(`el módulo declara el id «${def.id}», pero se instaló como «${id}»`);
      // Primera instalación: arranca activado si el usuario no había elegido antes. Un módulo que antes venía integrado
      // (movedModules) se reinstala a propósito: también arranca activado aunque quedara guardado su estado.
      const moved = (this.#opts.movedModules ?? []).some((m) => m.id === id);
      const first = item.fresh && (this.#saved()[id] === undefined || moved);
      this.register(def);
      if (first) void this.enable(id);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error(`[habbui] el módulo ${id} no se pudo cargar`, e);
      const rec = this.#hostRecs.find((m) => m.id === id);
      this.register({ id, name: rec?.name ?? id, version: rec?.version, description: 'No se pudo cargar.', setup() { throw new Error(msg); } });
    }
  }

  async #hostInstall(source: string, origin: string, meta: InstallMeta) {
    const host = this.#opts.host!;
    const st = await host.status();
    this.#setUserScripts(st.userScripts);
    if (!st.userScripts) throw new UserScriptsOffError();
    const kind = meta.kind ?? (/^https:\/\//.test(origin) ? 'url' : origin.startsWith('archivo ') ? 'file' : 'paste');
    // De una URL el host descarga el código él mismo: lo que se revisa es lo que se instala.
    const url = meta.url ?? (kind === 'url' || kind === 'catalog' ? origin : undefined);
    return host.install(url && (kind === 'url' || kind === 'catalog') ? { origin, kind, url } : { source, origin, kind });
  }

  /** ¿Hay que ofrecer este módulo que ya no es integrado? Tenía estado guardado, no está instalado y no se ha descartado. */
  #movedPending(id: string): boolean {
    if (this.#saved()[id] === undefined || this.#hostRecs.some((r) => r.id === id) || this.#modules.has(id)) return false;
    try { return localStorage.getItem(`habbui:moved:${id}`) == null; } catch { return false; }
  }

  #setUserScripts(on: boolean) {
    if (this.#userScripts === on) return;
    this.#userScripts = on;
    this.emit('change');
  }

  // ---------- interruptor «Allow User Scripts» de Chrome: avisar solo donde importa, y esperar a que se active ----------

  /** 'waiting' tras pulsar Activar; 'done' unos segundos tras detectar el interruptor encendido. */
  #toggle: 'idle' | 'waiting' | 'done' = 'idle';
  #toggleWatch?: ToggleWatcher;
  /** Lo último que el usuario intentó y no pudo por el interruptor: se repite solo al activarlo. */
  #afterToggle?: { run: () => unknown; label: 'instalación' | 'migración' };

  /** Botón «Activar»: abre los detalles de la extensión y se queda esperando a que el interruptor se encienda. */
  async #activate() {
    const host = this.#opts.host!;
    if (!host.openSettings) throw new Error(STALE_EXT);
    await host.openSettings();
    this.#toggle = 'waiting';
    this.emit('change');
    this.#toggleWatch ??= createToggleWatcher({
      check: async () => (await host.status()).userScripts,
      visible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
      onChange: (on) => this.#onToggle(on),
    });
    this.#toggleWatch.start();
  }

  #onToggle(on: boolean) {
    this.#setUserScripts(on);
    if (!on) return;
    this.#toggleOnReached();
    this.emit('change');
    void this.#syncHost();
  }

  /**
   * El interruptor acaba de verse encendido. Si había algo pendiente (instalar, migrar) NO se ejecuta solo: abrir una
   * ventana necesita un clic del usuario, y este no es uno. El aviso pasa a «Listo. ¿Seguimos?» con un botón que sí lo
   * es; la acción se guarda hasta ese clic o hasta cerrar el menú. Sin nada pendiente, el éxito dura unos segundos.
   */
  #toggleOnReached() {
    if (this.#afterToggle) { this.#toggle = 'done'; return; }
    if (this.#toggle !== 'waiting') return;
    this.#toggle = 'done';
    setTimeout(() => { if (this.#toggle === 'done' && !this.#afterToggle) { this.#toggle = 'idle'; this.emit('change'); } }, 4000);
  }

  /** Clic en «Continuar instalación|migración»: ahora sí hay gesto del usuario. */
  async #continuePending() {
    const pending = this.#afterToggle;
    this.#afterToggle = undefined;
    this.#toggle = 'idle';
    this.emit('change');
    if (pending) await pending.run();
  }

  /**
   * Aviso del interruptor. Solo se pinta donde el usuario lo necesita (la sección de instalar, y la lista de módulos si
   * hay instalados sin cargar), nunca como banner permanente. Se redibuja solo con cada cambio del gestor.
   */
  #toggleNotice(scope: 'install' | 'list'): HTMLElement {
    const el = h('div', { class: 'pi-install-warn pi-notice pi-toggle-notice', role: 'status' });
    el.hidden = true;
    // Los botones solo se recrean si lo que se ve cambia: un clic nunca cae en un nodo que se acaba de reemplazar.
    const gate = createViewGate();
    const draw = () => {
      const host = this.#opts.host;
      const show = !!host && (this.#toggle !== 'idle' || this.#userScripts === false) && (scope === 'install' || this.#hostRecs.length > 0 || this.#toggle !== 'idle');
      if (!gate.changed(`${show}|${this.#toggle}|${this.#afterToggle?.label ?? ''}`)) return;
      el.hidden = !show;
      if (!show || !host) { el.replaceChildren(); return; }
      const label = userScriptsLabel(globalThis.navigator?.language);
      if (this.#toggle === 'done') {
        const pending = this.#afterToggle;
        if (!pending) { el.replaceChildren(h('b', null, 'Listo: ya puedes instalar módulos')); return; }
        el.replaceChildren(h('b', null, 'Listo. ¿Seguimos?'),
          h('span', null, `El interruptor ya está activado. Pulsa para continuar con la ${pending.label}.`),
          h('div', { class: 'pi-row' }, h('button', { class: 'pi-btn', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.#continuePending()) }, `Continuar ${pending.label}`)));
        return;
      }
      if (this.#toggle === 'waiting') {
        el.replaceChildren(h('b', null, 'Esperando a que lo actives…'),
          h('span', null, `En la pestaña de Chrome que se ha abierto, activa «${label}». Esto se detecta solo.`),
          h('div', { class: 'pi-row' }, this.#guideLink(host)));
        return;
      }
      el.replaceChildren(h('b', null, 'Para módulos de terceros hace falta un interruptor de Chrome'),
        h('span', null, `Activa «${label}» en los detalles de Habbui Studio. Las herramientas integradas funcionan sin él.`),
        h('div', { class: 'pi-row' },
          h('button', { class: 'pi-btn', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.#activate()) }, 'Activar'),
          this.#guideLink(host)));
    };
    this.on('change', draw);
    draw();
    return el;
  }

  #guideLink(host: ModuleHost): HTMLElement {
    return h('button', { class: 'pi-pill pi-pill-ghost', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, async () => { if (!host.openGuide) throw new Error(STALE_EXT); await host.openGuide(); }) }, '¿No lo encuentras?');
  }

  /** Lee del host la lista de módulos y el estado del interruptor. */
  async #syncHost() {
    const host = this.#opts.host;
    if (!host) return;
    try {
      const [recs, st] = await Promise.all([host.list(), host.status()]);
      const was = this.#userScripts;
      this.#hostRecs = recs.map(toInstalled);
      this.#userScripts = st.userScripts;
      if (st.userScripts) this.#toggleOnReached();
      for (const r of recs) this.#installedIds.add(r.id);
      this.#stale = false;
      this.#hostReady = true;
      this.#drainQueue();
      if (st.userScripts) this.#schedulePlaceholders();
      if (!st.userScripts) {
        // Sin el interruptor no llegará ningún código: se listan para que se vean y se puedan quitar.
        for (const r of recs) if (!this.#modules.has(r.id)) this.register({ id: r.id, name: r.name, version: r.version, description: `No cargado: activa «${userScriptsLabel(globalThis.navigator?.language)}».`, setup() { throw new UserScriptsOffError(); } });
      } else if (was === false && recs.some((r) => !this.#hostLoaded.has(r.id))) {
        this.#toast('Recarga el juego para cargar tus módulos instalados');
      }
      this.#retireRevoked(recs);
      this.#checkMigration();
    } catch (e) {
      console.warn('[habbui] el host de módulos no contesta', e);
      this.#noteHostError(e);
    }
    this.emit('change');
  }

  /** El Market retiró estas versiones y Studio las desactivó: se paran aquí y quedan como marcador con «Quitar». */
  #retireRevoked(recs: HostModuleRecord[]) {
    for (const r of recs) {
      if (!r.revoked || (this.#retired.has(r.id) && this.#modules.has(r.id))) continue;
      if (this.#modules.has(r.id)) this.unregister(r.id);
      const first = !this.#retired.has(r.id);
      this.#retired.add(r.id);
      this.register({ id: r.id, name: r.name, version: r.version, description: 'Retirado por el Market · Studio lo ha desactivado', setup() { throw new Error('módulo retirado por el Market'); } });
      if (first) this.#toast(`Studio ha desactivado «${r.name}»: el Market lo ha retirado. Puedes quitarlo desde el menú.`);
    }
  }

  /** Si el error es «stale» (extensión actualizada), se avisa de recargar el juego; nunca se toma por «interruptor apagado». */
  #noteHostError(e: unknown) {
    if ((e as { code?: string } | null)?.code !== 'stale' || this.#stale) return;
    this.#stale = true;
    this.#toast(e instanceof Error ? e.message : 'Habbui Studio se ha actualizado: recarga el juego');
    this.emit('change');
  }

  /**
   * Un módulo instalado cuyo código no llega nunca a la cola (error de sintaxis, import/export, comentario sin cerrar…)
   * sería invisible e imposible de quitar: pasados unos segundos se lista con su error y con «Quitar».
   */
  #schedulePlaceholders() {
    if (this.#placeholderTimer) return;
    const t = globalThis.setTimeout(() => { this.#placeholderTimer = undefined; this.#placeholderPass(); }, 2500);
    (t as unknown as { unref?: () => void }).unref?.();
    this.#placeholderTimer = t;
  }

  #placeholderPass() {
    if (!this.#opts.host || this.#userScripts !== true) return;
    const now = Date.now();
    let later = false;
    for (const r of this.#hostRecs) {
      if (this.#hostLoaded.has(r.id) || this.#modules.has(r.id)) continue;
      if (now - (r.installedAt ?? 0) < 5000) { later = true; continue; } // recién aceptado: su script aún puede estar llegando
      const msg = 'el código del módulo no llegó a ejecutarse: revisa la consola y recarga el juego';
      this.register({ id: r.id, name: r.name, version: r.version, description: 'No se pudo cargar: error en el código (mira la consola) · Recarga el juego', setup() { throw new Error(msg); } });
    }
    if (later) this.#schedulePlaceholders();
  }

  /** Módulos de la versión anterior: si el host ya los tiene todos, se borra la clave; si no, se ofrece migrarlos. */
  #checkMigration() {
    // La clave `habbui:installed` también la usa el SDK suelto en este origen: nunca se borra. Una marca con la huella de
    // su contenido dice que ya se migró (o que el host ya lo tiene todo) y no se vuelve a ofrecer.
    let raw: string | null = null, legacy: unknown = null;
    try { raw = localStorage.getItem(INSTALLED); legacy = JSON.parse(raw ?? 'null'); } catch { legacy = null; }
    if (!raw || !Array.isArray(legacy) || !legacy.length) { this.#migration = []; return; }
    this.#migrationHash = quickHash(raw);
    try { if (localStorage.getItem(`habbui:migrated:${this.#migrationHash}`)) { this.#migration = []; return; } } catch { /* sin acceso */ }
    this.#migration = selectMigratable(legacy, this.#hostRecs.map((r) => r.id));
    if (!this.#migration.length) { try { localStorage.setItem(`habbui:migrated:${this.#migrationHash}`, '1'); } catch { /* sin acceso */ } }
  }

  async #migrate() {
    const items = this.#migration.map((r) => ({ source: r.source, origin: r.origin, kind: kindOf(r), url: recUrl(r) }));
    const host = this.#opts.host!;
    const st = await host.status();
    this.#setUserScripts(st.userScripts);
    if (!st.userScripts) { this.#afterToggle = { run: () => this.#migrate(), label: 'migración' }; throw new UserScriptsOffError(); }
    await host.install({ batch: items });
    this.#toast('Revisa los módulos en la ventana de instalación');
  }

  // ---------- actualizaciones de módulos instalados por URL ----------

  #updates = new Map<string, { source?: string; hash: string; version?: string }>();
  #lastCheck = 0;

  /** ¿Tiene este módulo una versión nueva disponible en su URL? */
  hasUpdate(id: string): boolean { return this.#updates.has(id); }

  /**
   * Busca versiones nuevas de los módulos instalados desde una URL (compara la huella del código, sin caché).
   * Limitado a una vez cada 10 minutos salvo `force`.
   */
  async checkUpdates(force = false): Promise<void> {
    if (!force && Date.now() - this.#lastCheck < UPDATE_EVERY) return;
    this.#lastCheck = Date.now();
    let changed = false;
    const host = this.#opts.host;
    if (host) {
      try {
        const ups = await host.checkUpdates();
        const next = new Map(ups.map((u) => [u.id, { hash: '', version: u.version }]));
        changed = next.size !== this.#updates.size || [...next].some(([id, u]) => this.#updates.get(id)?.version !== u.version);
        this.#updates = next;
      } catch { /* sin conexión: se reintenta más tarde */ }
      if (changed) this.emit('change');
      return;
    }
    await Promise.all(this.#readInstalled().map(async (rec) => {
      const k = kindOf(rec), url = recUrl(rec);
      if (!url || (k !== 'url' && k !== 'catalog')) return;
      try {
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) return;
        const source = await r.text();
        const hash = await hashText(source);
        if (hash !== (rec.hash ?? await hashText(rec.source))) {
          this.#updates.set(rec.id, { source, hash, version: peekModule(source).version }); changed = true;
        } else if (this.#updates.delete(rec.id)) changed = true;
      } catch { /* sin conexión: se reintenta más tarde */ }
    }));
    if (changed) this.emit('change');
  }

  /** Aplica la actualización pendiente de un módulo (la que encontró `checkUpdates`). */
  async applyUpdate(id: string): Promise<ModuleDefinition | undefined> {
    const up = this.#updates.get(id), rec = this.#readInstalled().find((m) => m.id === id);
    if (!up || !rec) return;
    const host = this.#opts.host;
    if (host) {
      // El host descarga la versión nueva desde la URL que guardó; la página no le pasa código.
      if ((await host.applyUpdate(id)) === 'review') {
        this.#toast(`Revisa la actualización de ${rec.name} en la ventana que se ha abierto`);
        return undefined;
      }
      this.#updates.delete(id);
      this.#toast(`${rec.name} actualizado`);
      this.emit('change');
      return undefined;
    }
    // Sin host la actualización no se aplica sola: el usuario revisa el código nuevo y la huella antes de aceptar.
    if (!this.#openReview) throw new Error('Abre el menú de Habbui para revisar la actualización.');
    this.#openReview(up.source!, recUrl(rec) ?? rec.origin, { kind: kindOf(rec), url: recUrl(rec) },
      { kind: 'update', id, prevHash: rec.hash, newHash: up.hash, prevVersion: rec.version, newVersion: up.version });
    return undefined;
  }

  // ---------- catálogo oficial ----------

  #catalog?: CatalogModule[];
  #catalogP?: Promise<CatalogModule[]>;

  /** Catálogo oficial de módulos. Se descarga una vez por sesión (`force` lo vuelve a pedir). Lanza si no hay conexión. */
  catalog(force = false): Promise<CatalogModule[]> {
    if (force) { this.#catalog = undefined; this.#catalogP = undefined; }
    if (this.#catalog) return Promise.resolve(this.#catalog);
    return this.#catalogP ??= (async () => {
      try {
        const base = this.#opts.catalogUrl ?? CATALOG_URL;
        const r = await fetch(base, { cache: 'no-cache' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = await r.json();
        const list: CatalogModule[] = (Array.isArray(data?.modules) ? data.modules : []).flatMap((m: any): CatalogModule[] => {
          if (!m || typeof m.id !== 'string' || typeof m.url !== 'string') return [];
          let url: string | undefined;
          try { url = normalizeModuleUrl(new URL(m.url, base).href); } catch { url = undefined; }
          return url ? [{ ...m, url, name: m.name || m.id }] : []; // https sin credenciales: lo demás se descarta
        });
        return (this.#catalog = list);
      } catch (e) { this.#catalogP = undefined; throw e; }
    })();
  }

  /** Prefijo de las URL que cuentan como fuente oficial (la carpeta del índice del catálogo). */
  get officialBase(): string { return new URL('.', this.#opts.catalogUrl ?? CATALOG_URL).href; }

  // ---------- vigilar un archivo (bucle de desarrollo) ----------

  #watchers = new Map<string, Watcher>();
  #watchErr = new Map<string, string>();
  #pollTimer = 0;

  /** Estado de la vigilancia de un módulo: 'on', 'paused' (falta permiso tras recargar la página) o undefined. */
  #canWatch(): boolean { return !this.#opts.host && canWatchFiles(); }

  watchState(id: string): 'on' | 'paused' | undefined { return this.#watchers.get(id)?.state; }
  watchError(id: string): string | undefined { return this.#watchErr.get(id); }

  /** Pide un archivo y recarga el módulo `id` cada vez que se guarda. Hay que llamarlo desde un gesto del usuario. */
  async watchFile(id: string): Promise<void> {
    const pick = (globalThis as any).showOpenFilePicker;
    if (this.#opts.host) throw new Error('Vigilar archivos no está disponible en la versión de la tienda.');
    if (typeof pick !== 'function') throw new Error('Este navegador no permite vigilar archivos.');
    const [handle] = await pick({ multiple: false, types: [{ description: 'Módulo JavaScript', accept: { 'text/javascript': ['.js', '.mjs'] } }] });
    await handlePut(id, handle);
    this.#watchErr.delete(id);
    this.#watchers.set(id, { handle, last: 0, state: 'on' });
    this.#startPolling();
    this.emit('change');
    await this.#poll();
    this.#toast('Vigilando el archivo: guarda y se recarga');
  }

  /** Tras recargar la página hay que volver a conceder permiso al archivo (requiere un gesto del usuario). */
  async resumeWatch(id: string): Promise<void> {
    const w = this.#watchers.get(id);
    if (!w) return;
    if ((await w.handle.requestPermission?.({ mode: 'read' })) !== 'granted') { this.#toast('Sin permiso para leer el archivo'); return; }
    w.state = 'on'; w.last = 0;
    this.emit('change');
    await this.#poll();
  }

  unwatchFile(id: string): void {
    this.#watchers.delete(id); this.#watchErr.delete(id);
    void handleDel(id);
    this.emit('change');
  }

  async #restoreWatchers() {
    if (!this.#canWatch()) return;
    for (const rec of this.#readInstalled()) {
      if (kindOf(rec) !== 'file') continue;
      const handle = await handleGet(rec.id);
      if (!handle) continue;
      // Siempre en pausa: leer el archivo y cargarlo sin un clic sería ejecutar código sin revisar. «Reanudar» es ese clic.
      this.#watchers.set(rec.id, { handle, last: 0, state: 'paused' });
    }
    if (this.#watchers.size) { this.#startPolling(); this.emit('change'); }
  }

  #startPolling() {
    if (this.#pollTimer) return;
    this.#pollTimer = window.setInterval(() => { if (document.visibilityState === 'visible') void this.#poll(); }, 1000);
  }

  #polling = false;
  async #poll() {
    if (this.#polling) return;
    this.#polling = true;
    try {
      for (const [id, w] of this.#watchers) {
        if (w.state !== 'on') continue;
        try {
          const file = await w.handle.getFile();
          if (file.lastModified === w.last) continue;
          w.last = file.lastModified;
          const source = await file.text();
          const rec = this.#readInstalled().find((m) => m.id === id);
          if (rec && rec.hash === await hashText(source) && !this.#dormant.has(id)) continue; // mismo código y ya cargado: nada que recargar
          const want = peekModule(source).id;
          if (want && want !== id) throw new Error(`el archivo define «${want}», no «${id}»`);
          const def = await this.#store(source, rec?.origin ?? `archivo ${file.name}`, { kind: 'file' });
          if (def.id !== id) throw new Error(`el archivo define «${def.id}», no «${id}»`);
          if (this.#watchErr.delete(id)) this.emit('change');
          this.#toast(`${def.name} recargado`);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (this.#watchErr.get(id) !== msg) { this.#watchErr.set(id, msg); this.#toast(`No se pudo recargar: ${msg}`); this.emit('change'); }
        }
      }
    } finally { this.#polling = false; }
  }

  // ---------- menú ----------

  #menuOpen = false;
  #hidden = false;
  #onOpen?: () => void;

  /** ¿Están ocultos los paneles de los módulos? (los overlays de la sala siguen visibles). */
  get hidden(): boolean { return this.#hidden; }

  /** Oculta o muestra de golpe los paneles de todos los módulos. */
  setHidden(v: boolean): void {
    this.#hidden = v;
    this.#ui?.dom.frame.classList.toggle('pi-hidden', v);
    localStorage.setItem('habbui:hidden', v ? '1' : '0');
    this.emit('visibility', v);
  }
  toggleHidden(): void { this.setHidden(!this.#hidden); }

  /** Abre o cierra el menú de Studio. Al abrirlo busca actualizaciones y carga el catálogo (con límite de frecuencia). */
  setMenuOpen(v: boolean): void {
    this.#menuOpen = v;
    this.#ui?.dom.frame.classList.toggle('pi-menu-open', v);
    localStorage.setItem('habbui:menu', v ? '1' : '0');
    if (v) this.#onOpen?.();
    else if (this.#afterToggle) {
      // Cerrar el menú abandona lo pendiente: no se retoma por sorpresa más tarde.
      this.#afterToggle = undefined;
      if (this.#toggle === 'done') { this.#toggle = 'idle'; this.emit('change'); }
    }
    this.#hubSync?.();
  }
  toggleMenu(): void { this.setMenuOpen(!this.#menuOpen); }

  /**
   * Monta solo el menú sobre una interfaz ya creada, sin conectar con el cliente (no arranca módulos).
   * Sirve para probar el menú fuera del juego; `start()` hace esto y mucho más.
   */
  mountMenu(ui: Pick<Injection, 'dom' | 'toast'>, opts: ManagerOptions = {}): void {
    this.#opts = opts;
    this.#ui = ui as Injection;
    this.#loadInstalled();
    this.#showPanel();
  }

  #showPanel() {
    const ui = this.#ui!;
    const frame = ui.dom.frame;
    ui.dom.addCss(MENU_CSS + HUB_CSS);

    // Botón con el icono, en el borde izquierdo.
    const launcher = h('button', {
      class: 'pi-launcher', type: 'button', title: `${this.#opts.title ?? 'Habbui'} (Alt+H)`, 'aria-label': 'Abrir el menú de Habbui',
      onclick: () => this.toggleMenu(),
    });
    launcher.innerHTML = ICON;

    // Menú: cabecera fija y UN solo contenedor con scroll para todo lo demás.
    const list = h('div', { class: 'pi-menu-list' });
    let query = '', filter: 'all' | 'on' | 'installed' = 'all';
    let flashId: string | null = null;
    const search = h('input', {
      class: 'pi-input pi-menu-search', type: 'search', placeholder: 'Buscar módulos', 'aria-label': 'Buscar módulos',
      oninput: () => { query = search.value.trim().toLowerCase(); render(); },
    }) as HTMLInputElement;
    search.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; query = ''; render(); }
    });
    const chip = (id: typeof filter, text: string) => h('button', {
      class: 'pi-chip', type: 'button', 'data-f': id, 'aria-pressed': String(filter === id),
      onclick: () => { filter = id; render(); },
    }, text);
    const chips = [chip('all', 'Todos'), chip('on', 'Activos'), chip('installed', 'Instalados')];
    const count = h('span', { class: 'pi-menu-count', role: 'status' });
    const allOff = h('button', { class: 'pi-mod-remove', type: 'button', onclick: () => { for (const m of this.list()) if (m.enabled) this.disable(m.definition.id); } }, 'Apagar todos');
    const tools = h('div', { class: 'pi-menu-tools' }, search, h('div', { class: 'pi-menu-filters' }, ...chips, count, allOff));
    const panelsSwitch = h('input', { type: 'checkbox', class: 'pi-switch', id: 'pi-panels', checked: true, onchange: () => this.setHidden(!panelsSwitch.checked) });

    const scroller = h('div', { class: 'pi-menu-scroll' });
    const drop = h('div', { class: 'pi-drop-hint', 'aria-hidden': 'true' }, 'Suelta el archivo .js para revisarlo');
    const install = this.#installSection(scroller, () => { flashId = null; }, (id) => { flashId = id; render(); });
    const catalog = this.#catalogSection(install.review);
    // Avisos del host: módulos de la versión anterior y módulos que dejaron de venir integrados. Solo se redibujan si cambian.
    const notices = h('div', { class: 'pi-notices' });
    const noticeGate = createViewGate();
    const drawNotices = () => {
      const host = this.#opts.host;
      const moved = (this.#opts.movedModules ?? []).filter((mv) => host && this.#movedPending(mv.id));
      const dismissKey = `habbui:migrate:dismissed:${this.#migrationHash}`;
      let dismissed = false;
      try { dismissed = !!localStorage.getItem(dismissKey); } catch { /* sin acceso */ }
      if (!noticeGate.changed(JSON.stringify([!!host, this.#migration.map((m) => m.id), dismissed, moved.map((m) => m.id), this.#stale, host ? 0 : this.#dormant.size]))) return;
      const nodes: HTMLElement[] = [];
      if (host && this.#stale) {
        nodes.push(h('div', { class: 'pi-install-warn pi-notice', role: 'alert' },
          h('b', null, 'Habbui Studio se ha actualizado'),
          h('span', null, 'Esta página sigue conectada a la versión anterior de la extensión. Recarga el juego para seguir instalando y cargando módulos.'),
          h('div', { class: 'pi-row' }, h('button', { class: 'pi-btn', type: 'button', onclick: () => location.reload() }, 'Recargar el juego'))));
      }
      if (!host && this.#dormant.size) {
        nodes.push(h('div', { class: 'pi-install-warn pi-notice', role: 'note' },
          h('b', null, 'Tus módulos guardados no se ejecutan solos'),
          h('span', null, 'Por seguridad, Habbui ya no ejecuta al abrir el juego el código guardado en esta página. Revisa cada módulo y cárgalo para esta sesión.')));
      }
      if (host && this.#migration.length && !dismissed) {
        const n = this.#migration.length;
        nodes.push(h('div', { class: 'pi-install-warn pi-notice', role: 'note' },
          h('b', null, `Tienes ${n} ${n === 1 ? 'módulo' : 'módulos'} de la versión anterior`),
          h('span', null, 'Se guardaban en la página del juego. Migrarlos los pasa a Studio, tras revisar su código.'),
          h('div', { class: 'pi-row' },
            h('button', { class: 'pi-btn', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.#migrate()) }, 'Migrar'),
            h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: () => { try { localStorage.setItem(dismissKey, '1'); } catch { /* sin acceso */ } render(); } }, 'Ahora no'))));
      }
      // Módulos que dejaron de venir integrados: se ofrecen una vez, sin alarma, si el usuario los tenía guardados.
      for (const mv of moved) {
        const done = () => { try { localStorage.setItem(`habbui:moved:${mv.id}`, '1'); } catch { /* sin acceso */ } render(); };
        nodes.push(h('div', { class: 'pi-install-warn pi-notice', role: 'note' },
          h('b', null, `${mv.name} ahora se instala desde el catálogo`),
          h('span', null, 'Ya no viene incluido en Studio. Instálalo desde el catálogo cuando quieras; verás su código antes de aceptar.'),
          h('div', { class: 'pi-row' },
            h('button', { class: 'pi-btn', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, async () => { await this.#hostInstall('', mv.url, { kind: 'catalog', url: mv.url }); this.#toast('Revisa el módulo en la ventana de instalación'); }) }, 'Instalar'),
            h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: done }, 'Ahora no'))));
      }
      notices.replaceChildren(...nodes);
    };

    // ---- secciones plegables (el estado se recuerda)
    const section = (id: string, title: string, body: HTMLElement, n?: HTMLElement) => {
      const key = `habbui:menu:sec:${id}`;
      let open = true;
      try { open = localStorage.getItem(key) !== '0'; } catch { /* sin acceso */ }
      const btn = h('button', { class: 'pi-hubsec-toggle', type: 'button', 'aria-expanded': String(open), 'aria-controls': `pi-sec-${id}` }, title, n ?? null);
      body.classList.add('pi-hubsec-body');
      body.id = `pi-sec-${id}`;
      body.hidden = !open;
      btn.addEventListener('click', () => {
        open = !open;
        btn.setAttribute('aria-expanded', String(open));
        body.hidden = !open;
        try { localStorage.setItem(key, open ? '1' : '0'); } catch { /* sin acceso */ }
      });
      return h('section', { class: 'pi-hubsec' }, btn, body);
    };

    // ---- Resumen: conexión y tráfico en vivo
    const stats = this.#opts.stats ?? (this.#started ? createClientStats({ packetNames: this.#opts.packetNames, packetStructures: this.#opts.packetStructures }) : undefined);
    const isPing = (dir: 'in' | 'out', id: number) => {
      const name = stats?.name?.(dir, id);
      if (name) return name === (dir === 'out' ? 'LatencyPingRequest' : 'LatencyPingResponse'); // con nombres, por nombre: los ids cambian en cada build
      return id === (dir === 'out' ? LATENCY_OUT : LATENCY_IN);
    };
    const collector = new StatsCollector(undefined, isPing);
    stats?.onPacket((p) => collector.push(p));
    const kvRow = (label: string) => {
      const dd = h('dd');
      const dt = h('dt', null, label);
      return { dt, dd, set(v: string | null, cls = '') { dt.hidden = dd.hidden = v == null; if (v != null) { dd.textContent = v; dd.className = cls; } } };
    };
    const rows = { state: kvRow('Estado'), hotel: kvRow('Hotel'), build: kvRow('Cliente'), session: kvRow('Sesión'), names: kvRow('Nombres de paquetes'), latency: kvRow('Latencia') };
    const kv = h('dl', { class: 'pi-kv' }, ...Object.values(rows).flatMap((r) => [r.dt, r.dd]));
    const chartPk = createSeriesChart({ title: 'Paquetes por segundo', unit: 'paq/s', describe: 'Paquetes recibidos y enviados por segundo, últimos 60 segundos' });
    const chartBy = createSeriesChart({ title: 'Bytes por segundo', unit: '/s', fmt: fmtBytes, describe: 'Bytes recibidos y enviados por segundo, últimos 60 segundos' });
    const tile = (label: string) => { const b = h('b', null, '0'), sub = h('span'); return { el: h('div', { class: 'pi-tile' }, b, h('span', null, label), sub), set(a: string, c: string) { b.textContent = a; sub.textContent = c; } }; };
    const tPk = tile('paquetes'), tBy = tile('bytes'), tTime = tile('sesión');
    const tiles = h('div', { class: 'pi-tiles' }, tPk.el, tBy.el, tTime.el);
    const noStats = h('p', { class: 'pi-hub-note' }, 'Las estadísticas aparecen cuando hay una conexión con el cliente.');
    noStats.hidden = !!stats;
    const refreshStats = () => {
      const snap = collector.snapshot();
      const info = stats?.info?.() ?? {};
      rows.state.set(info.connected === undefined ? null : info.connected ? 'Conectado' : 'Sin conexión', 'pi-state ' + (info.connected ? 'ok' : 'bad'));
      rows.hotel.set(info.hotel ?? null, 'mono');
      rows.build.set(info.build ?? null, 'mono');
      rows.session.set(stats ? fmtDuration(snap.sessionMs) : null);
      rows.names.set(info.namesCount ? `${info.namesSource ?? 'tabla'} · ${fmtCount(info.namesCount)}` : null);
      rows.latency.set(snap.latency ? `${Math.round(snap.latency.lastMs)} ms · media ${Math.round(snap.latency.avgMs)} ms (${snap.latency.samples})` : null);
      chartPk.update(snap.packetsIn, snap.packetsOut);
      chartBy.update(snap.bytesIn, snap.bytesOut);
      const t = snap.totals;
      tPk.set(fmtCount(t.packetsIn + t.packetsOut), `↓ ${fmtCount(t.packetsIn)} · ↑ ${fmtCount(t.packetsOut)}`);
      tBy.set(fmtBytes(t.bytesIn + t.bytesOut), `↓ ${fmtBytes(t.bytesIn)} · ↑ ${fmtBytes(t.bytesOut)}`);
      tTime.set(fmtDuration(snap.sessionMs), 'esta sesión');
    };
    refreshStats();
    const traffic = h('div', null, chartPk.el, chartBy.el, tiles);
    const summary = h('div', null, section('conexion', 'Conexión', h('div', null, kv, noStats)), section('trafico', 'Tráfico', traffic));

    // ---- Módulos: integrados + los tuyos
    const builtinList = h('div', { class: 'pi-menu-list' });
    const builtinCount = h('span', { class: 'pi-hubsec-n' }), mineCount = h('span', { class: 'pi-hubsec-n' });
    const secBuiltin = section('integrados', 'Integrados', builtinList, builtinCount);
    secBuiltin.hidden = !(this.#opts.builtinIds ?? []).length;
    const secMine = section('tus', 'Tus módulos', list, mineCount);
    const panelsRow = h('div', { class: 'pi-menu-row' }, h('label', { for: 'pi-panels' }, 'Mostrar los paneles', h('span', { class: 'pi-mod-meta', style: 'display:block' }, 'Los fijados se ven siempre')), panelsSwitch);
    const toggleList = this.#toggleNotice('list');
    const modulesTab = h('div', null, notices, toggleList, secBuiltin, secMine, panelsRow);
    this.on('visibility', (v: unknown) => { panelsSwitch.checked = !v; });

    // ---- pestañas (accesibles: flechas, Inicio/Fin, aria-selected)
    const TABS: Array<[string, string, HTMLElement]> = [
      ['resumen', 'Resumen', summary], ['modulos', 'Módulos', modulesTab], ['catalogo', 'Catálogo', catalog.el], ['instalar', 'Instalar', install.el],
    ];
    let tab = 'resumen';
    try { const t = localStorage.getItem('habbui:menu:tab'); if (t && TABS.some((x) => x[0] === t)) tab = t; } catch { /* sin acceso */ }
    const tabBtns = new Map<string, HTMLElement>();
    const panelsEl = new Map<string, HTMLElement>();
    const tablist = h('div', { class: 'pi-tabs', role: 'tablist', 'aria-label': 'Secciones de Studio' });
    for (const [id, label, content] of TABS) {
      const btn = h('button', { class: 'pi-tab', type: 'button', role: 'tab', id: `pi-tab-${id}`, 'aria-controls': `pi-tabpanel-${id}`, onclick: () => selectTab(id) }, label);
      const panel = h('div', { class: 'pi-tabpanel', role: 'tabpanel', id: `pi-tabpanel-${id}`, 'aria-labelledby': `pi-tab-${id}` }, content);
      tabBtns.set(id, btn); panelsEl.set(id, panel); tablist.append(btn);
      scroller.append(panel);
    }
    const selectTab = (id: string, focus = false) => {
      tab = id;
      for (const [k, b] of tabBtns) { b.setAttribute('aria-selected', String(k === id)); b.tabIndex = k === id ? 0 : -1; panelsEl.get(k)!.hidden = k !== id; }
      toolsWrap.hidden = id !== 'modulos' && id !== 'catalogo';
      tools.classList.toggle('pi-tools-lite', id === 'catalogo');
      try { localStorage.setItem('habbui:menu:tab', id); } catch { /* sin acceso */ }
      if (focus) tabBtns.get(id)?.focus();
      syncStats();
    };
    tablist.addEventListener('keydown', (e: KeyboardEvent) => {
      const ids = TABS.map((x) => x[0]), i = ids.indexOf(tab);
      const next = e.key === 'ArrowRight' ? ids[(i + 1) % ids.length] : e.key === 'ArrowLeft' ? ids[(i + ids.length - 1) % ids.length] : e.key === 'Home' ? ids[0] : e.key === 'End' ? ids[ids.length - 1] : null;
      if (next) { e.preventDefault(); selectTab(next, true); }
    });
    // La búsqueda y los filtros sirven a Módulos y a Catálogo.
    const toolsWrap = h('div', { class: 'pi-tools-wrap' }, tools);

    // Las estadísticas solo se dibujan con el hub abierto, en «Resumen» y con la pestaña visible.
    let statsTimer = 0;
    const syncStats = () => {
      const active = this.#menuOpen && tab === 'resumen' && document.visibilityState === 'visible';
      if (active && !statsTimer) { refreshStats(); statsTimer = window.setInterval(refreshStats, 1000); }
      else if (!active && statsTimer) { clearInterval(statsTimer); statsTimer = 0; }
    };
    this.#hubSync = () => { syncStats(); drag.apply(); };
    document.addEventListener('visibilitychange', syncStats);

    // ---- cabecera arrastrable, pie con enlaces
    const usChip = h('button', { class: 'pi-us-chip', type: 'button', hidden: true, onclick: (e: Event) => { if (this.#userScripts === false) void this.#guard(e.currentTarget as HTMLElement, () => this.#activate()); } }) as HTMLButtonElement;
    const head = h('div', { class: 'pi-menu-head pi-hub-head', tabindex: 0, title: 'Arrastra para mover · doble clic para recolocar', 'aria-label': `${this.#opts.title ?? 'Habbui'}: mover la ventana con las flechas (Mayús = más)` },
      h('span', { class: 'pi-menu-logo', innerHTML: ICON }),
      h('b', null, this.#opts.title ?? 'Habbui'),
      this.#opts.version ? h('span', { class: 'pi-hub-ver' }, `v${this.#opts.version}`) : null,
      usChip,
      h('span', { class: 'pi-menu-kbd' }, 'Alt+H'),
      h('button', { class: 'pi-panel-btn', type: 'button', title: 'Cerrar (Esc)', 'aria-label': 'Cerrar', innerHTML: ICONS.close, onclick: () => this.setMenuOpen(false) }));
    const link = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener noreferrer' }, text);
    const foot = h('div', { class: 'pi-hub-foot' },
      link('https://habbui.deniolabs.dev/modules', 'Marketplace'),
      link('https://github.com/denio4321/habbui/tree/main/docs', 'Docs'),
      link('https://github.com/denio4321/habbui/issues', 'Reportar un problema'),
      h('span', { class: 'pi-grow' }),
      h('button', { type: 'button', title: 'Devuelve la ventana a su sitio', onclick: () => drag.reset() }, 'Recolocar'));
    const menu = h('div', { class: 'pi-menu', role: 'dialog', 'aria-label': this.#opts.title ?? 'Habbui' }, head, tablist, toolsWrap, scroller, foot, drop);
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.setMenuOpen(false); });
    const drag = makeDraggable({ menu, head, frame, key: 'habbui:menu:pos' });
    this.#hubChip = () => {
      const host = this.#opts.host;
      const on = this.#userScripts;
      usChip.hidden = !host || on === undefined;
      if (usChip.hidden) return;
      usChip.className = `pi-us-chip ${on ? 'on' : 'off'}`;
      usChip.textContent = on ? 'Scripts: Activo' : 'Scripts: Inactivo';
      usChip.title = on ? 'Los módulos de terceros pueden ejecutarse' : 'Activa el interruptor de Chrome para usar módulos de terceros';
      usChip.disabled = !!on;
    };
    selectTab(tab);
    this.#openReview = (source, origin, meta, mode) => {
      if (!this.#menuOpen) this.setMenuOpen(true);
      selectTab('instalar');
      install.review(source, origin, meta, mode);
    };
    // Arrastrar un .js sobre el menú: resalta y va directo a la revisión.
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    let depth = 0;
    menu.addEventListener('dragenter', (e) => { if (hasFiles(e)) { e.preventDefault(); depth++; menu.classList.add('pi-drop'); } });
    menu.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; } });
    menu.addEventListener('dragleave', (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; menu.classList.remove('pi-drop'); } });
    menu.addEventListener('drop', async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; menu.classList.remove('pi-drop');
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      if (!/\.m?js$/i.test(f.name)) { install.fail('Solo se pueden revisar archivos .js'); return; }
      install.review(await f.text(), `archivo ${f.name}`, { kind: 'file' });
    });
    frame.append(launcher, menu);

    const builtinSet = new Set(this.#opts.builtinIds ?? []);
    const builtinGate = createViewGate(), mineGate = createViewGate();
    /** Una fila de módulo. Los integrados llevan «Abrir» y no se desinstalan. */
    const rowFor = (s: ModuleState, i: number, rec: InstalledModule | undefined, builtin: boolean) => {
      const d = s.definition;
      const dm = this.#dormant.get(d.id);
      const sw = h('input', { type: 'checkbox', class: 'pi-switch', id: `mod-${d.id}`, checked: s.enabled && !dm, disabled: !!dm, 'aria-label': d.name, onchange: () => this.toggle(d.id) });
      const meta = [d.version && `v${d.version}`, d.author, this.#installedIds.has(d.id) && 'instalado'].filter(Boolean).join(' · ');
      const sub: HTMLElement[] = [];
      if (dm) sub.push(h('button', { class: 'pi-pill', type: 'button', title: 'Lee el código guardado antes de ejecutarlo', onclick: () => this.#reviewSaved(d.id) }, dm.state === 'error' ? 'Revisar de nuevo' : 'Revisar y cargar'));
      const up = this.#updates.get(d.id);
      if (up) sub.push(h('button', { class: 'pi-pill', type: 'button', title: 'Hay una versión nueva en su URL', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.applyUpdate(d.id)) },
        up.version ? `Actualizar a v${up.version}` : 'Actualizar'));
      if (rec && kindOf(rec) === 'file' && this.#canWatch()) {
        const ws = this.watchState(d.id);
        if (ws === 'on') sub.push(h('button', { class: 'pi-pill pi-pill-live', type: 'button', title: 'Dejar de vigilar el archivo', onclick: () => this.unwatchFile(d.id) }, 'Vigilando · parar'));
        else if (ws === 'paused') sub.push(h('button', { class: 'pi-pill', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.resumeWatch(d.id)) }, 'Reanudar vigilancia'));
        else sub.push(h('button', { class: 'pi-pill pi-pill-ghost', type: 'button', title: 'Recarga el módulo cada vez que guardes el archivo', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.watchFile(d.id)) }, 'Vigilar archivo'));
      }
      const werr = this.watchError(d.id);
      return h('div', { class: 'pi-mod' + (s.enabled ? ' on' : ''), 'data-id': d.id, style: `--i:${Math.min(i, 8)}` },
        h('label', { for: `mod-${d.id}`, class: 'pi-mod-text' },
          h('span', { class: 'pi-mod-name' }, d.name),
          meta ? h('span', { class: 'pi-mod-meta' }, meta) : null,
          d.description ? h('span', { class: 'pi-mod-desc' }, d.description) : null,
          s.error ? h('span', { class: 'pi-mod-err' }, `Error: ${s.error}`) : null,
          werr ? h('span', { class: 'pi-mod-err' }, `Recarga: ${werr}`) : null),
        h('div', { class: 'pi-mod-actions' },
          builtin ? h('button', { class: 'pi-open', type: 'button', 'aria-label': `Abrir ${d.name}`, onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.openModule(d.id)) }, 'Abrir') : null,
          sw,
          !builtin && this.#installedIds.has(d.id) ? uninstallButton(d.name, () => this.uninstall(d.id)) : null),
        sub.length ? h('div', { class: 'pi-mod-sub' }, ...sub) : null);
    };
    /** Estado que dibuja una fila: si ninguna cambia, la lista no se toca (los botones no se recrean bajo el ratón). */
    const rowKey = (s: ModuleState) => [s.definition.id, s.definition.name, s.definition.version, s.definition.description, s.enabled, s.error, this.#installedIds.has(s.definition.id), this.#dormant.get(s.definition.id)?.state,
      this.#updates.get(s.definition.id)?.version ?? !!this.#updates.get(s.definition.id), this.watchState(s.definition.id), this.watchError(s.definition.id)];

    const render = () => {
      drawNotices();
      this.#hubChip?.();
      catalog.setQuery(query);
      const all = this.list();
      const on = all.filter((m) => m.enabled).length;
      const shown = all.filter((m) => {
        const d = m.definition;
        if (filter === 'on' && !m.enabled) return false;
        if (filter === 'installed' && !this.#installedIds.has(d.id)) return false;
        if (!query) return true;
        return [d.name, d.id, d.description, d.author].some((v) => v && String(v).toLowerCase().includes(query));
      });
      for (const c of chips) c.setAttribute('aria-pressed', String(c.dataset.f === filter));
      count.textContent = `${on} de ${all.length} activos`;
      allOff.hidden = on === 0;
      tools.classList.toggle('few', all.length < 6 && !query && filter === 'all');
      catalog.refresh();
      const builtin = shown.filter((m) => builtinSet.has(m.definition.id));
      const mine = shown.filter((m) => !builtinSet.has(m.definition.id));
      builtinCount.textContent = String(all.filter((m) => builtinSet.has(m.definition.id)).length);
      mineCount.textContent = String(all.filter((m) => !builtinSet.has(m.definition.id)).length);
      const recs = new Map(this.#readInstalled().map((r) => [r.id, r]));
      if (builtinGate.changed(JSON.stringify([builtin.map(rowKey), query, filter]))) {
        builtinList.replaceChildren(...(builtin.length ? builtin.map((s, i) => rowFor(s, i, recs.get(s.definition.id), true)) : [h('div', { class: 'pi-empty' }, 'Ningún integrado coincide.')]));
      }
      if (!mineGate.changed(JSON.stringify([mine.map(rowKey), query, filter, flashId]))) return;
      if (!mine.length) {
        list.replaceChildren(h('div', { class: 'pi-empty' }, query ? `Ningún módulo coincide con «${search.value.trim()}».` : filter === 'on' ? 'No hay módulos activos.' : 'No hay módulos instalados.'));
        return;
      }
      let flashEl: HTMLElement | null = null;
      list.replaceChildren(...mine.map((s, i) => {
        const row = rowFor(s, i, recs.get(s.definition.id), false);
        if (s.definition.id === flashId) flashEl = row;
        return row;
      }));
      if (flashEl) {
        const row = flashEl as HTMLElement;
        flashId = null;
        row.classList.add('pi-flash');
        window.setTimeout(() => row.classList.remove('pi-flash'), 1600);
        const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        row.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
      }
    };
    this.on('change', render);
    render();
    this.#onOpen = () => { if (this.#opts.host) void this.#syncHost(); void this.checkUpdates(); catalog.load(); };

    // Alt+H en fase de captura para que el juego no lo reciba.
    const win = frame.ownerDocument.defaultView ?? window;
    // Tras activar el interruptor en otra pestaña, al volver al juego se vuelve a preguntar al host.
    const recheck = () => {
      if (!this.#opts.host || document.visibilityState !== 'visible') return;
      if (this.#toggle === 'waiting') this.#toggleWatch?.poke();
      else if (this.#userScripts === false) void this.#syncHost();
    };
    win.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    win.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') { e.preventDefault(); e.stopImmediatePropagation(); this.toggleMenu(); }
    }, true);

    const hidden = localStorage.getItem('habbui:hidden') === '1';
    panelsSwitch.checked = !hidden;
    this.setHidden(hidden);
    this.setMenuOpen(localStorage.getItem('habbui:menu') !== '0'); // abierto la primera vez
    void this.checkUpdates(true);
  }

  /** Ejecuta una acción de un botón: lo desactiva mientras tanto y, si falla, avisa con un toast. */
  async #guard(btn: HTMLElement, run: () => Promise<unknown>) {
    (btn as HTMLButtonElement).disabled = true;
    try { await run(); }
    catch (e) {
      if ((e as any)?.name === 'AbortError') return; // el usuario cerró el selector de archivos
      this.#noteHostError(e);
      this.#toast(`Error: ${e instanceof Error ? e.message : e}`);
    }
    finally { (btn as HTMLButtonElement).disabled = false; }
  }

  /** Catálogo oficial: lista con Instalar / Actualizar / Instalado. Se descarga al abrir el menú, una vez por sesión. */
  #catalogSection(review: (source: string, origin: string, meta: InstallMeta) => void) {
    const body = h('div', { class: 'pi-cat-list' });
    const catErr = h('div', { class: 'pi-install-err', role: 'alert' });
    const el = h('section', { class: 'pi-cat' }, h('div', { class: 'pi-sec-title' }, 'Catálogo'), body, catErr);
    let state: 'idle' | 'loading' | 'ok' | 'error' = 'idle', error = '', items: CatalogModule[] = [], query = '';
    const gate = createViewGate();
    const draw = () => {
      const recsNow = this.#readInstalled();
      if (!gate.changed(JSON.stringify([state, error, query, items.map((m) => [m.id, m.version, m.demo]), recsNow.map((r) => [r.id, r.version])]))) return;
      if (state === 'loading' || state === 'idle') { body.replaceChildren(h('div', { class: 'pi-empty' }, 'Cargando el catálogo…')); return; }
      if (state === 'error') {
        body.replaceChildren(h('div', { class: 'pi-cat-err' }, h('span', null, `No se pudo cargar el catálogo (${error}).`),
          h('button', { class: 'pi-pill', type: 'button', onclick: () => load(true) }, 'Reintentar')));
        return;
      }
      if (!items.length) { body.replaceChildren(h('div', { class: 'pi-empty' }, 'El catálogo está vacío.')); return; }
      const recs = new Map(recsNow.map((r) => [r.id, r]));
      const q = query.trim().toLowerCase();
      const visible = q ? items.filter((m) => [m.name, m.id, m.description, m.author].some((v) => v && String(v).toLowerCase().includes(q))) : items;
      if (!visible.length) { body.replaceChildren(h('div', { class: 'pi-empty' }, `Ningún módulo del catálogo coincide con «${query.trim()}».`)); return; }
      body.replaceChildren(...visible.map((m) => {
        const cur = recs.get(m.id);
        const label = !cur ? 'Instalar' : cur.version !== m.version ? 'Actualizar' : 'Instalado';
        const btn = h('button', { class: 'pi-btn' + (label === 'Instalar' ? '' : ' pi-btn-ghost'), type: 'button', disabled: label === 'Instalado' }, label) as HTMLButtonElement;
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = 'Descargando…';
          try {
            // Con host, es el host quien descarga: lo que se revisa es lo que se instala.
            let text = '';
            if (!this.#opts.host) {
              const r = await fetch(m.url, { cache: 'no-store' });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              text = await r.text();
            }
            review(text, m.url, { kind: 'catalog', url: m.url });
          catErr.textContent = '';
          } catch (e) { catErr.textContent = `No se pudo descargar ${m.name}: ${e instanceof Error ? e.message : e}`; this.#toast(catErr.textContent); }
          btn.disabled = false; btn.textContent = label;
        });
        return h('div', { class: 'pi-cat-row' },
          h('div', { class: 'pi-mod-text' },
            h('span', { class: 'pi-mod-name' }, m.name, m.demo ? h('span', { class: 'pi-demo' }, 'Demo') : null),
            h('span', { class: 'pi-mod-meta' }, [m.version && `v${m.version}`, m.author, cur && cur.version !== m.version && `instalada v${cur.version ?? '?'}`].filter(Boolean).join(' · ')),
            m.description ? h('span', { class: 'pi-mod-desc' }, m.description) : null),
          btn);
      }));
    };
    const load = (force = false) => {
      if (state === 'loading' || (state === 'ok' && !force)) return;
      state = 'loading'; draw();
      this.catalog(force).then((l) => { items = l; state = 'ok'; draw(); },
        (e) => { error = e instanceof Error ? e.message : String(e); state = 'error'; draw(); });
    };
    draw();
    return { el, load: () => load(), refresh: () => { if (state === 'ok') draw(); }, setQuery: (q: string) => { query = q; draw(); } };
  }

  /**
   * Sección "Instalar módulo": tres entradas (archivo, URL, pegar) y una revisión que sustituye al formulario.
   * Devuelve el elemento, `review(source, origin, meta)` para entrar directo a la revisión (arrastrar, catálogo)
   * y `fail(msg)` para mostrar un error en el sitio.
   */
  #installSection(scroller: HTMLElement, onReset: () => void, onDone: (id: string) => void) {
    const err = h('div', { class: 'pi-install-err', role: 'alert' });
    const file = h('input', { type: 'file', accept: '.js,.mjs,text/javascript', style: 'display:none' }) as HTMLInputElement;
    const paste = h('textarea', { class: 'pi-input', rows: 5, spellcheck: false, placeholder: 'Habbui.modules.register({ id: …, name: …, setup(ctx) { … } })', 'aria-label': 'Código del módulo' }) as HTMLTextAreaElement;
    const url = h('input', { class: 'pi-input', type: 'url', placeholder: 'https://…/mi-modulo.js', 'aria-label': 'URL del módulo' }) as HTMLInputElement;
    const form = h('div', { class: 'pi-install-form' });
    const reviewBox = h('div', { class: 'pi-install-review' });
    const choices = h('div', { class: 'pi-install-choices', role: 'group', 'aria-label': 'Instalar módulo' });
    const root = h('section', { class: 'pi-install' }, h('div', { class: 'pi-sec-title' }, 'Instalar módulo'), this.#toggleNotice('install'), choices, form, err, reviewBox, file);
    let mode: 'url' | 'paste' | null = null;

    const fail = (msg: string) => { err.textContent = msg; this.#toast(msg); reveal(root); };
    const reset = () => {
      mode = null; err.textContent = ''; reviewBox.replaceChildren(); paste.value = ''; url.value = '';
      root.classList.remove('reviewing'); drawChoices(); form.replaceChildren(); onReset();
    };
    const reveal = (el: HTMLElement) => {
      // Dentro del único contenedor con scroll: se ve entero con los botones; si no cabe, empieza arriba.
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const run = (smooth: boolean) => {
        const s = scroller.getBoundingClientRect(), r = el.getBoundingClientRect();
        // Lo primero que se ve son los botones de abajo; si no cabe todo, nunca se pasa del principio.
        const bar = el.querySelector('.pi-install-review .pi-row')?.getBoundingClientRect() ?? r;
        const d = bar.bottom > s.bottom - 14 ? bar.bottom - s.bottom + 14 : 0;
        if (d) scroller.scrollTo({ top: scroller.scrollTop + d, behavior: smooth && !reduce ? 'smooth' : 'auto' });
      };
      // Una pasada suave y otra al terminar la animación, por si el tamaño cambió o el scroll suave se quedó corto.
      requestAnimationFrame(() => run(true)); window.setTimeout(() => run(false), 650);
    };
    const drawChoices = () => {
      const b = (id: 'file' | 'url' | 'paste', text: string) => h('button', {
        class: 'pi-btn pi-btn-ghost', type: 'button', 'aria-pressed': String(mode === id),
        onclick: () => { err.textContent = ''; if (id === 'file') { file.click(); return; } mode = id; drawChoices(); drawForm(); },
      }, text);
      choices.replaceChildren(b('file', 'Archivo .js'), b('url', 'Desde URL'), b('paste', 'Pegar código'));
    };
    const drawForm = () => {
      if (mode === 'url') {
        form.replaceChildren(h('div', { class: 'pi-row' }, url, h('button', { class: 'pi-btn', type: 'button', onclick: fetchUrl }, 'Revisar')));
        url.focus();
      } else if (mode === 'paste') {
        form.replaceChildren(paste, h('div', { class: 'pi-row' },
          h('button', { class: 'pi-btn', type: 'button', onclick: () => { if (paste.value.trim()) review(paste.value, 'código pegado', { kind: 'paste' }); else err.textContent = 'Pega el código del módulo primero.'; } }, 'Revisar código')));
        paste.focus();
      } else form.replaceChildren();
    };
    const fetchUrl = async () => {
      const raw = url.value.trim();
      if (this.#opts.host) {
        // Con host decide Studio (su política de URL); aquí solo se descarta lo que ni siquiera es una URL.
        let ok = true;
        try { new URL(raw); } catch { ok = false; }
        if (!ok) { err.textContent = 'La URL no es válida.'; return; }
        review('', raw, { kind: 'url', url: raw });
        return;
      }
      const u = normalizeModuleUrl(raw);
      if (!u) { err.textContent = URL_MSG; return; }
      err.textContent = 'Descargando…';
      try {
        const r = await fetch(u, { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        review(await r.text(), u, { kind: 'url', url: u });
      } catch (e) { fail(`No se pudo descargar: ${e instanceof Error ? e.message : e}`); }
    };
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') void fetchUrl(); });

    const review = (source: string, origin: string, meta: InstallMeta = {}, mode?: ReviewMode) => {
      err.textContent = '';
      if (this.#opts.host) {
        // Con host, la revisión (código completo, origen, aviso y casilla) es una ventana de la extensión; aquí solo se pide.
        err.textContent = 'Abriendo la revisión…';
        this.#hostInstall(source, origin, meta).then(
          () => { this.#toast('Revisa el módulo en la ventana de instalación'); reset(); },
          (e) => {
            // Sin el interruptor: se muestra el aviso aquí mismo y, al activarlo, se repite la petición sola.
            this.#noteHostError(e);
            if (e instanceof UserScriptsOffError) { this.#afterToggle = { run: () => review(source, origin, meta), label: 'instalación' }; err.textContent = ''; this.emit('change'); reveal(root); return; }
            fail(`No se pudo instalar: ${e instanceof Error ? e.message : e}`);
          },
        );
        return;
      }
      const info = peekModule(source);
      const saved = mode?.kind === 'saved' ? mode : undefined;
      const upd = mode?.kind === 'update' ? mode : undefined;
      const targetId = mode?.id ?? info.id;
      const existing = targetId ? this.#readInstalled().find((m) => m.id === targetId) : undefined;
      if (mode && !existing) { fail('El módulo ya no está instalado.'); return; }
      const wasDormant = !!existing && this.#dormant.has(existing.id);
      const official = isOfficialSource(origin, meta, this.officialBase);
      const sameOrigin = !!existing && sameSource(existing.origin, origin);
      const updating = !saved && !!existing && (sameOrigin || official);
      const needsConsent = !saved && !official && !updating;
      const label = saved ? 'Cargar en esta sesión' : upd ? (wasDormant ? 'Actualizar y cargar' : 'Actualizar') : updating ? 'Actualizar' : needsConsent ? 'Instalar y ejecutar' : 'Instalar';
      const go = h('button', { class: 'pi-btn' + (needsConsent ? ' pi-btn-danger' : ''), type: 'button', disabled: needsConsent }, label) as HTMLButtonElement;
      const agree = needsConsent ? h('input', { type: 'checkbox', class: 'pi-check', id: 'pi-install-agree', onchange: () => { go.disabled = !agree!.checked; } }) as HTMLInputElement : null;
      go.addEventListener('click', async () => {
        go.disabled = true; go.textContent = saved ? 'Cargando…' : updating || upd ? 'Actualizando…' : 'Instalando…';
        try {
          if (saved) {
            // Se evalúa el texto que se acaba de revisar, no lo que haya ahora en localStorage.
            await this.#activateSaved(saved.id, source);
            this.#toast(`${existing!.name} cargado en esta sesión`);
            reset();
            onDone(saved.id);
            return;
          }
          if (upd) {
            const def = await this.#store(source, existing!.origin, meta, upd.id);
            this.#toast(`${def.name} actualizado`);
            reset();
            onDone(def.id);
            return;
          }
          const def = await this.install(source, origin, meta);
          if (!def) return;
          this.#toast(`${def.name} ${updating ? 'actualizado' : 'instalado y activado'}`);
          reset();
          onDone(def.id);
        } catch (e) {
          const msg = `${saved ? 'No se pudo cargar' : upd ? 'No se pudo actualizar' : 'No se pudo instalar'}: ${e instanceof Error ? e.message : e}`;
          err.textContent = msg; this.#toast(msg); reveal(root);
          go.disabled = needsConsent && !agree?.checked; go.textContent = label;
        }
      });
      const title = saved ? 'Cargar módulo guardado' : upd ? `Actualizar ${existing!.name}` : info.name ?? info.id ?? 'Módulo sin nombre reconocible';
      const ver = existing?.version && info.version && existing.version !== info.version ? `v${existing.version} → v${info.version}` : info.version ? `v${info.version}` : '';
      const nodes: Array<HTMLElement | null> = [
        h('div', { class: 'pi-rev-head' },
          h('b', { class: 'pi-rev-name' }, title),
          h('span', { class: 'pi-mod-meta' }, [info.id && `id: ${info.id}`, upd ? '' : ver, updating && !upd && 'ya instalado'].filter(Boolean).join(' · '))),
        upd ? h('div', { class: 'pi-hash' }, `v${upd.prevVersion ?? '?'} → v${upd.newVersion ?? '?'} · SHA-256 ${upd.prevHash ?? '?'} → ${upd.newHash}`) : null,
        h('div', { class: 'pi-mod-meta' }, `${official ? 'Fuente oficial: ' + new URL(origin).host : origin} · ${(source.length / 1024).toFixed(1)} KB · ${lines(source)} líneas`),
        ...codeReview(source),
        saved
          ? h('div', { class: 'pi-install-warn', role: 'note' },
            h('span', null, 'Este código está guardado en la página del juego. Otra web o script con acceso a esta página podría haberlo cambiado: revísalo antes de cargarlo.'))
          : needsConsent
            ? h('div', { class: 'pi-install-warn', role: 'note' },
              h('b', null, 'Cuidado: el código de un módulo es peligroso si no sabes de dónde viene.'),
              h('span', null, 'Se ejecuta dentro del juego con tu sesión abierta: puede leer tus mensajes privados, hablar, comerciar o gastar créditos en tu nombre y mandar tus datos a otra web. Nadie revisa estos módulos. Si alguien te pide que pegues código aquí, no lo hagas.'))
            : h('div', { class: 'pi-install-note' }, official ? 'Fuente oficial de Habbui. Aun así, el módulo se ejecuta dentro del juego con tu sesión.' : 'Mismo origen que la versión instalada. Se ejecuta dentro del juego con tu sesión.'),
        agree ? h('label', { class: 'pi-install-agree', for: 'pi-install-agree' }, agree, 'He leído el código o confío en quien lo hizo, y entiendo que puede usar mi cuenta.') : null,
        h('div', { class: 'pi-row' }, go, h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: reset }, saved ? 'Ahora no' : 'Cancelar')),
      ];
      reviewBox.replaceChildren(...nodes.filter((n): n is HTMLElement => !!n));
      root.classList.add('reviewing');
      form.replaceChildren();
      reveal(root);
    };

    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      file.value = '';
      if (f) review(await f.text(), `archivo ${f.name}`, { kind: 'file' });
    });

    drawChoices();
    return { el: root, review, fail, reviewEl: reviewBox };
  }
}

const lines = (source: string) => source.split('\n').length;
const MARK_L = '\u27E6', MARK_R = '\u27E7';

/**
 * Código completo para revisar (sin recortes) con los caracteres invisibles o de dirección marcados a la vista, y un
 * aviso si hay alguno. Lo usan la instalación, la carga de un módulo guardado y la actualización.
 */
function codeReview(source: string): HTMLElement[] {
  const scan = scanInvisibles(source);
  const pre = h('pre', { class: 'pi-install-code' });
  for (const p of scan.parts) pre.append(typeof p === 'string' ? p : h('span', { class: 'inv', title: p.label }, `${MARK_L}${p.label}${MARK_R}`));
  const out: HTMLElement[] = [];
  if (scan.count > 0) {
    out.push(h('div', { class: 'pi-install-warn', role: 'alert' },
      h('span', null, `Atención: el código contiene ${scan.count} caracteres invisibles o de control de dirección (marcados como ${MARK_L}U+\u2026${MARK_R}). Pueden hacer que el código parezca distinto de lo que hace en realidad.`)));
  }
  out.push(h('details', { open: true }, h('summary', null, `Código completo (${lines(source)} líneas)`), pre));
  return out;
}

/** Botón de desinstalar en dos pasos (sin confirm(), que bloquea el juego): primer clic pregunta, segundo desinstala. */
function uninstallButton(name: string, run: () => void): HTMLElement {
  let armed = false, timer = 0;
  const b = h('button', { class: 'pi-mod-remove', type: 'button', 'aria-label': `Desinstalar ${name}` }, 'Quitar');
  b.addEventListener('click', () => {
    if (armed) { clearTimeout(timer); run(); return; }
    armed = true; b.textContent = '¿Seguro?'; b.classList.add('armed');
    timer = window.setTimeout(() => { armed = false; b.textContent = 'Quitar'; b.classList.remove('armed'); }, 3000);
  });
  return b;
}
const ICON = '<svg viewBox="0 0 100 100" aria-hidden="true"><polygon points="50,8 92,29 50,50 8,29" fill="#94aaff"/><polygon points="8,29 50,50 50,92 8,71" fill="#5c70e6"/><polygon points="50,50 92,29 92,71 50,92" fill="#3a48aa"/></svg>';

const MENU_CSS = `
.pi-launcher { z-index: 2147483000; position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: 26px; height: 54px; padding: 0;
  display: grid; place-items: center; cursor: pointer; color: var(--hb-text);
  border: 1px solid var(--hb-line); border-left: 0; border-radius: 0 10px 10px 0; background: rgba(18,22,30,.94);
  box-shadow: 0 6px 20px rgba(0,0,0,.35); opacity: .72;
  transition: opacity .16s var(--hb-ease-out), width .2s var(--hb-ease-out), background .16s var(--hb-ease-out); }
.pi-launcher:hover, .pi-launcher:focus-visible { opacity: 1; width: 32px; outline: none; }
.pi-launcher:focus-visible { box-shadow: 0 0 0 2px var(--hb-focus); }
.pi-frame.pi-menu-open .pi-launcher { opacity: 1; width: 32px; background: #20263a; }
.pi-launcher svg { width: 16px; height: 16px; transition: transform .28s var(--hb-ease-out); }
.pi-launcher:active svg { transform: scale(.9); }
.pi-frame.pi-menu-open .pi-launcher svg { transform: rotate(-8deg) scale(1.08); }

.pi-menu-head { display: flex; align-items: center; gap: 8px; padding: 12px 10px 12px 14px; border-bottom: 1px solid var(--hb-line-soft); }
.pi-menu-head b { flex: 1; font-size: 14px; letter-spacing: -.01em; }
.pi-menu-logo svg { width: 18px; height: 18px; display: block; }
.pi-menu-kbd { font: 11px var(--hb-mono); color: var(--hb-faint); border: 1px solid var(--hb-line); border-bottom-width: 2px; border-radius: 5px; padding: 0 5px; }
/* Un solo scroll: la cabecera queda fija y todo lo demás (lista, ajustes, instalar, catálogo) se desplaza junto. */
.pi-menu-head { flex: none; }
.pi-menu-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; scroll-padding: 8px; }
.pi-menu-list { padding: 6px; display: grid; gap: 2px; align-content: start; }
.pi-menu.pi-drop { border-color: var(--hb-accent); box-shadow: 0 16px 48px rgba(0,0,0,.55), 0 0 0 2px rgba(148,170,255,.45); }
.pi-drop-hint { position: absolute; inset: 0; z-index: 3; display: grid; place-items: center; text-align: center; padding: 20px; font-weight: 600;
  background: rgba(32,38,70,.88); border: 2px dashed var(--hb-accent); border-radius: 14px; pointer-events: none;
  opacity: 0; visibility: hidden; transition: opacity .14s var(--hb-ease-out), visibility 0s linear .14s; }
.pi-menu.pi-drop .pi-drop-hint { opacity: 1; visibility: visible; transition: opacity .14s var(--hb-ease-out), visibility 0s; }

.pi-mod { display: flex; gap: 12px; align-items: flex-start; padding: 9px 10px; border-radius: 9px;
  transition: background .14s var(--hb-ease-out), opacity .22s var(--hb-ease-out), transform .26s var(--hb-ease-out); }
.pi-mod { flex-wrap: wrap; }
.pi-mod:hover { background: rgba(255,255,255,.045); }
.pi-mod.pi-flash { animation: pi-flash 1.5s var(--hb-ease-out); }
@keyframes pi-flash { from { background: rgba(148,170,255,.34); } to { background: rgba(148,170,255,0); } }
.pi-mod-sub { flex: 1 0 100%; display: flex; gap: 6px; flex-wrap: wrap; }
.pi-pill { all: unset; cursor: pointer; font-size: 11px; font-weight: 600; padding: 3px 10px; border-radius: 999px; color: #0f1320; background: var(--hb-accent);
  transition: filter .14s var(--hb-ease-out), transform .14s var(--hb-ease-out); }
.pi-pill:hover { filter: brightness(1.12); }
.pi-pill:active { transform: scale(.96); }
.pi-pill:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 2px; }
.pi-pill[disabled] { opacity: .5; cursor: progress; }
.pi-pill-ghost { color: var(--hb-muted); background: transparent; border: 1px solid var(--hb-line); font-weight: 500; }
.pi-pill-live { color: #bdf7cf; background: rgba(70,200,120,.16); border: 1px solid rgba(70,200,120,.4); font-weight: 500; }
/* Escalonado muy corto al abrir el menú. */
.pi-frame:not(.pi-menu-open) .pi-mod { opacity: 0; transform: translateX(-6px); transition-duration: 0s; }
.pi-frame.pi-menu-open .pi-mod { transition-delay: calc(var(--i, 0) * 28ms + 40ms); }
.pi-mod-text { flex: 1; display: grid; gap: 2px; cursor: pointer; min-width: 0; }
.pi-mod-name { font-weight: 600; transition: color .14s; }
.pi-mod:not(.on) .pi-mod-name { color: var(--hb-muted); }
.pi-mod-meta { font-size: 11px; color: var(--hb-faint); }
.pi-mod-desc { font-size: 12px; color: var(--hb-muted); line-height: 1.4; }
.pi-mod-err { font-size: 12px; color: var(--hb-danger); }
.pi-mod-actions { display: flex; align-items: center; gap: 6px; padding-top: 1px; }
.pi-mod-remove { all: unset; cursor: pointer; font-size: 11px; padding: 3px 7px; border-radius: 6px; color: var(--hb-muted);
  transition: color .14s, background .14s; }
.pi-mod-remove:hover, .pi-mod-remove:focus-visible { color: var(--hb-text); background: rgba(255,255,255,.08); }
.pi-mod-remove:focus-visible { outline: 2px solid var(--hb-focus); }
.pi-mod-remove.armed { color: var(--hb-danger); background: rgba(255,138,138,.12); }

.pi-switch { appearance: none; -webkit-appearance: none; width: 34px; height: 20px; border-radius: 10px; margin: 0; cursor: pointer; flex: none;
  background: rgba(255,255,255,.16); position: relative; transition: background .2s var(--hb-ease-out); }
.pi-switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,.35); transition: transform .26s var(--hb-ease-out), width .14s var(--hb-ease-out); }
.pi-switch:active::after { width: 18px; }
.pi-switch:checked { background: var(--hb-accent); }
.pi-switch:checked::after { transform: translateX(14px); }
.pi-switch:checked:active::after { transform: translateX(10px); }
.pi-switch:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 2px; }

.pi-menu-row { display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-top: 1px solid var(--hb-line-soft); }
.pi-menu-row label { flex: 1; color: var(--hb-muted); cursor: pointer; }
.pi-install, .pi-cat { border-top: 1px solid var(--hb-line-soft); display: grid; gap: 8px; padding: 12px 14px 14px; }
.pi-sec-title { font-weight: 600; }
.pi-install-choices { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.pi-install-choices .pi-btn { padding-inline: 4px; white-space: nowrap; }
.pi-install-choices .pi-btn[aria-pressed="true"] { background: rgba(92,112,230,.28); border-color: rgba(148,170,255,.5); }
.pi-install.reviewing .pi-install-choices, .pi-install.reviewing .pi-install-form, .pi-install.reviewing > .pi-sec-title { display: none; }
.pi-install-form { display: grid; gap: 8px; animation: pi-panel-in .2s var(--hb-ease-out); }
.pi-install-form:empty { display: none; }
.pi-install .pi-input { width: 100%; box-sizing: border-box; font: 12px var(--hb-mono); }
.pi-install-err { font-size: 12px; color: var(--hb-danger); line-height: 1.4; }
.pi-install-err:empty { display: none; }
.pi-install-note { font-size: 12px; color: var(--hb-muted); line-height: 1.4; padding: 7px 10px; border-radius: 9px; background: rgba(148,170,255,.08); border: 1px solid rgba(148,170,255,.25); }
.pi-rev-head { display: grid; gap: 1px; }
.pi-rev-name { font-size: 14px; }
.pi-cat-list { display: grid; gap: 2px; }
.pi-cat-row { display: flex; gap: 10px; align-items: flex-start; padding: 7px 0; }
.pi-cat-row .pi-btn { flex: none; }
.pi-cat-err { display: flex; gap: 8px; align-items: center; justify-content: space-between; font-size: 12px; color: var(--hb-muted); }
.pi-cat .pi-empty { padding: 4px 0; }
@media (prefers-reduced-motion: reduce) {
  .pi-mod.pi-flash { animation: none; background: rgba(148,170,255,.2); }
  .pi-install-form, .pi-install-review { animation: none; }
}
.pi-install-warn { display: grid; gap: 4px; font-size: 12px; line-height: 1.45; color: var(--hb-text); padding: 9px 11px; border-radius: 9px;
  background: rgba(255,138,138,.09); border: 1px solid rgba(255,138,138,.32); }
.pi-install-warn b { color: var(--hb-danger); font-weight: 600; }
.pi-install-agree { display: flex; gap: 8px; align-items: flex-start; font-size: 12px; color: var(--hb-muted); line-height: 1.4; cursor: pointer; }
.pi-install-agree .pi-check { margin-top: 1px; flex: none; }
.pi-btn.pi-btn-danger { background: #c9474f; }
.pi-btn.pi-btn-danger:hover:not(:disabled) { background: #d9545c; }
.pi-btn:disabled { opacity: .45; cursor: not-allowed; }
.pi-menu-tools { display: grid; gap: 8px; padding: 10px 14px 4px; }
.pi-menu-tools.few .pi-menu-search, .pi-menu-tools.few .pi-chip { display: none; }
.pi-menu-search { width: 100%; box-sizing: border-box; }
.pi-menu-filters { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.pi-chip { all: unset; cursor: pointer; font-size: 11px; padding: 3px 9px; border-radius: 999px; color: var(--hb-muted);
  border: 1px solid var(--hb-line); transition: color .14s, background-color .14s, border-color .14s; }
.pi-chip:hover { color: var(--hb-text); }
.pi-chip[aria-pressed="true"] { color: var(--hb-text); background: rgba(92,112,230,.2); border-color: rgba(148,170,255,.4); }
.pi-chip:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 1px; }
.pi-menu-count { margin-left: auto; font-size: 11px; color: var(--hb-faint); font-variant-numeric: tabular-nums; }
.pi-menu-tools.few .pi-menu-count { margin-left: 0; }
.pi-install-code { margin: 0; overflow: auto; max-height: 320px; font: 11px/1.5 var(--hb-mono); background: rgba(0,0,0,.35); color: var(--hb-text);
  padding: 8px 10px; border-radius: 8px; white-space: pre-wrap; word-break: break-all; border: 1px solid var(--hb-line-soft);
  direction: ltr; unicode-bidi: isolate; }
.pi-install-code .inv { color: var(--hb-danger); background: rgba(255,138,138,.14); border-radius: 3px; padding: 0 2px; }
.pi-install-review summary { cursor: pointer; font-size: 12px; color: var(--hb-muted); margin-bottom: 4px; }
.pi-hash { font: 10px/1.5 var(--hb-mono); color: var(--hb-faint); word-break: break-all; }
.pi-install-review { display: grid; gap: 8px; animation: pi-panel-in .2s var(--hb-ease-out); }
.pi-install-review:empty { display: none; }
.pi-notices { display: grid; gap: 8px; padding: 10px 14px 0; }
.pi-notices:empty { display: none; }
.pi-demo { margin-left: 6px; padding: 0 6px; font-size: 10px; font-weight: 500; line-height: 16px; border-radius: 999px; vertical-align: 1px;
  color: var(--hb-muted); border: 1px solid var(--hb-line); }
.pi-notice { background: rgba(148,170,255,.09); border-color: rgba(148,170,255,.32); }
.pi-notice b { color: var(--hb-text); }
`;

const G = globalThis as any;
/** Gestor compartido por todos los scripts de la página. */
export const modules: ModuleManager = (G.__habbuiModules ??= new ModuleManager());

/**
 * Para los frames donde Studio no aloja módulos pero los user scripts (`allFrames`) sí dejan elementos en la cola:
 * reclama (quema) las capacidades de almacenamiento y red de cada uno y lo descarta, para que nadie la encuentre sin reclamar.
 */
export function burnQueue(g: { __habbuiQueue?: unknown } = globalThis as any): void {
  bindQueue(g, (item) => {
    try { item?.storage?.claim(); } catch { /* ya reclamada */ }
    try { item?.net?.claim(); } catch { /* ya reclamada */ }
  });
}
