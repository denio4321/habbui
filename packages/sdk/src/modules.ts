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
import type { ObjectTransform, ObjectTransformHandle } from './client/transform';
import type { PacketInfoJSON } from './protocol/packetinfo';
import { inject, type Injection } from './overlay';
import { h, ICONS, type Panel, type PanelOptions } from './overlay/ui';
import * as SDK from './index';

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
  /** Almacenamiento propio del módulo (localStorage). */
  readonly storage: { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void };
  log(...args: unknown[]): void;
  onCleanup(fn: Cleanup): void;
}

export interface ScopedRoom {
  readonly raw: HabboRoom;
  objects(): RoomObjectView[];
  object(id: string | number): RoomObjectView | undefined;
  overlay(target: OverlayTarget, content: OverlayContent, opts?: OverlayOptions): Overlay;
  renderOnObject(id: string | number, draw: (ctx: DrawContext) => void, opts?: OverlayOptions): Overlay;
  renderOnSprite(sprite: OverlayTarget, draw: (ctx: DrawContext) => void, opts?: OverlayOptions): Overlay;
  onFrame(cb: (objects: RoomObjectView[]) => void): Cleanup;
  /** Transformación visual local de un objeto; se quita sola al desactivar el módulo. */
  transformObject(id: string | number, t?: ObjectTransform): ObjectTransformHandle;
}

export interface ScopedUI {
  readonly raw: Injection;
  panel(opts?: PanelOptions): Panel;
  toast(message: string, ms?: number): void;
  h: typeof h;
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
  /** Mostrar el panel del gestor. Por defecto true. */
  panel?: boolean;
  /** Título del panel. */
  title?: string;
  /** Índice del catálogo oficial. Por defecto https://habbui.deniolabs.dev/modules/index.json */
  catalogUrl?: string;
}

/** Entrada del catálogo oficial de módulos. */
export interface CatalogModule {
  id: string;
  name: string;
  description?: string;
  version?: string;
  author?: string;
  url: string;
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
}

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

/** Datos para mostrar antes de ejecutar nada: se leen con regex, sin evaluar el código. */
export function peekModule(source: string): { id?: string; name?: string; version?: string } {
  const pick = (k: string) => source.match(new RegExp('(?<![\\w$.])' + k + '\\s*:\\s*([\'"`])((?:(?!\\1).)+)\\1'))?.[2];
  return { id: pick('id'), name: pick('name'), version: pick('version') };
}

function kindOf(rec: InstalledModule): InstallKind {
  if (rec.kind) return rec.kind;
  if (/^https:\/\//.test(rec.origin)) return 'url';
  if (rec.origin.startsWith('archivo ')) return 'file';
  return 'paste';
}
const recUrl = (rec: InstalledModule) => rec.url ?? (/^https:\/\//.test(rec.origin) ? rec.origin : undefined);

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
  async disable(id: string): Promise<void> { await this.#set(id, false); }
  async toggle(id: string): Promise<void> { await this.#set(id, !this.isEnabled(id)); }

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
    const o: Record<string, boolean> = {};
    for (const [id, m] of this.#modules) o[id] = m.enabled;
    localStorage.setItem(STORE, JSON.stringify(o));
  }

  async #set(id: string, on: boolean) {
    const m = this.#modules.get(id);
    if (!m || m.enabled === on) return;
    m.enabled = on;
    this.#save();
    if (this.#started) await (on ? this.#run(id) : this.#stop(id));
    this.emit('change');
  }

  async #run(id: string) {
    const m = this.#modules.get(id)!;
    if (m.running) return;
    m.error = null;
    const cleanups = m.cleanups;
    const track = <T>(value: T, undo: () => void): T => { cleanups.push(undo); return value; };
    const ext = new Extension(
      { name: m.definition.name, description: m.definition.description ?? '', version: m.definition.version ?? '0.0.0', author: m.definition.author ?? '' },
      { packetNames: this.#opts.packetNames },
    );
    track(ext, () => ext.dispose());
    const room = this.#room!;
    const ui = this.#ui!;
    const ctx: ModuleContext = {
      id,
      ext,
      room: {
        raw: room,
        objects: () => room.objects(),
        object: (oid) => room.object(oid),
        overlay: (t, c, o) => { const ov = room.overlay(t, c, o); return track(ov, () => ov.destroy()); },
        renderOnObject: (oid, d, o) => { const ov = room.renderOnObject(oid, d, o); return track(ov, () => ov.destroy()); },
        renderOnSprite: (s, d, o) => { const ov = room.renderOnSprite(s, d, o); return track(ov, () => ov.destroy()); },
        onFrame: (cb) => { const off = room.onFrame((objs) => cb(objs)); track(off, off); return off; },
        transformObject: (oid, t) => { const th = room.transformObject(oid, t); return track(th, () => th.clear()); },
      },
      ui: {
        raw: ui,
        // Cada panel de módulo: chincheta para fijarlo y una ✕ que apaga el módulo entero.
        panel: (o) => {
          const p = ui.panel({ persist: `module:${id}`, pinnable: true, closable: true, ...o, onClose: () => { o?.onClose?.(); void this.disable(id); } });
          return track(p, () => p.destroy());
        },
        toast: (msg, ms) => ui.toast(msg, ms),
        h,
      },
      storage: {
        get: (k, fallback) => { try { const v = localStorage.getItem(`habbui:${id}:${k}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
        set: (k, v) => localStorage.setItem(`habbui:${id}:${k}`, JSON.stringify(v)),
      },
      log: (...a) => console.log(`%c[${m.definition.name}]`, 'color:#8fd3ff', ...a),
      onCleanup: (fn) => { cleanups.push(fn); },
    };
    try {
      await ext.run();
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

  #readInstalled(): InstalledModule[] {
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
    const captured: ModuleDefinition[] = [];
    const shim = { ...SDK, modules: { register: (d: ModuleDefinition) => { captured.push(d); } } };
    const module = { exports: {} as any };
    // eslint-disable-next-line no-new-func
    new Function('Habbui', 'module', 'exports', `"use strict";\n${source}\n//# sourceURL=habbui-module.js`)(shim, module, module.exports);
    const def = captured[0] ?? module.exports?.default ?? module.exports;
    if (!def || typeof def.id !== 'string' || !def.id || typeof def.setup !== 'function') {
      throw new Error('el código no define un módulo: llama a Habbui.modules.register({ id, name, setup(ctx) { … } })');
    }
    return { ...def, name: def.name || def.id };
  }

  /**
   * Instala (o actualiza) un módulo desde su código. Queda guardado y activado.
   * `meta` (opcional) dice cómo llegó (`kind`, `url`) para poder buscar actualizaciones; sin él se deduce de `origin`.
   */
  async install(source: string, origin = 'pegado', meta: InstallMeta = {}): Promise<ModuleDefinition> {
    const def = await this.#store(source, origin, meta);
    await this.enable(def.id);
    return def;
  }

  /** Evalúa, guarda el registro y registra el módulo (si ya existía, recarga en caliente y conserva si estaba activo). */
  async #store(source: string, origin: string, meta: InstallMeta = {}): Promise<ModuleDefinition> {
    const def = this.evaluate(source);
    const prev = this.#readInstalled().find((m) => m.id === def.id);
    const isUrl = /^https:\/\//.test(origin);
    const kind: InstallKind = meta.kind ?? (isUrl ? 'url' : origin.startsWith('archivo ') ? 'file' : 'paste');
    const url = meta.url ?? (kind === 'url' || kind === 'catalog' ? (isUrl ? origin : prev?.url) : undefined);
    const rec: InstalledModule = { id: def.id, name: def.name, version: def.version, origin, source, installedAt: Date.now(), kind, hash: await hashText(source) };
    if (url) rec.url = url;
    this.#writeInstalled([...this.#readInstalled().filter((m) => m.id !== def.id), rec]);
    this.#installedIds.add(def.id);
    this.#updates.delete(def.id);
    this.register(def);
    return def;
  }

  /** Desinstala un módulo instalado: lo para, lo quita de la lista y borra su código guardado. */
  uninstall(id: string): void {
    this.#writeInstalled(this.#readInstalled().filter((m) => m.id !== id));
    this.#installedIds.delete(id);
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
    for (const rec of this.#readInstalled()) {
      this.#installedIds.add(rec.id);
      try {
        this.register(this.evaluate(rec.source));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        this.register({ id: rec.id, name: rec.name, version: rec.version, description: `No se pudo cargar (${rec.origin}).`, setup() { throw new Error(msg); } });
      }
    }
    void this.#restoreWatchers();
  }

  #toast(msg: string) { this.#ui?.toast(msg); }

  // ---------- actualizaciones de módulos instalados por URL ----------

  #updates = new Map<string, { source: string; hash: string; version?: string }>();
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
    const def = await this.#store(up.source, rec.origin, { kind: kindOf(rec), url: recUrl(rec) });
    this.#toast(`${def.name} actualizado`);
    return def;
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
        const list: CatalogModule[] = (Array.isArray(data?.modules) ? data.modules : [])
          .filter((m: any) => m && typeof m.id === 'string' && typeof m.url === 'string')
          .map((m: any) => ({ ...m, url: new URL(m.url, base).href, name: m.name || m.id }));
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
  watchState(id: string): 'on' | 'paused' | undefined { return this.#watchers.get(id)?.state; }
  watchError(id: string): string | undefined { return this.#watchErr.get(id); }

  /** Pide un archivo y recarga el módulo `id` cada vez que se guarda. Hay que llamarlo desde un gesto del usuario. */
  async watchFile(id: string): Promise<void> {
    const pick = (globalThis as any).showOpenFilePicker;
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
    if (!canWatchFiles()) return;
    for (const rec of this.#readInstalled()) {
      if (kindOf(rec) !== 'file') continue;
      const handle = await handleGet(rec.id);
      if (!handle) continue;
      const granted = (await handle.queryPermission?.({ mode: 'read' })) === 'granted';
      this.#watchers.set(rec.id, { handle, last: 0, state: granted ? 'on' : 'paused' });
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
          if (rec && rec.hash === await hashText(source)) continue; // mismo código: nada que recargar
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
    ui.dom.addCss(MENU_CSS);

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
    scroller.append(
      tools,
      list,
      h('div', { class: 'pi-menu-row' }, h('label', { for: 'pi-panels' }, 'Mostrar los paneles', h('span', { class: 'pi-mod-meta', style: 'display:block' }, 'Los fijados se ven siempre')), panelsSwitch),
      install.el,
      catalog.el,
    );
    const menu = h('div', { class: 'pi-menu', role: 'dialog', 'aria-label': this.#opts.title ?? 'Habbui' },
      h('div', { class: 'pi-menu-head' },
        h('span', { class: 'pi-menu-logo', innerHTML: ICON }),
        h('b', null, this.#opts.title ?? 'Habbui'),
        h('span', { class: 'pi-menu-kbd' }, 'Alt+H'),
        h('button', { class: 'pi-panel-btn', type: 'button', title: 'Cerrar (Esc)', 'aria-label': 'Cerrar', innerHTML: ICONS.close, onclick: () => this.setMenuOpen(false) })),
      scroller,
      drop,
    );
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.setMenuOpen(false); });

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

    const render = () => {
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
      if (!shown.length) {
        list.replaceChildren(h('div', { class: 'pi-empty' }, query ? `Ningún módulo coincide con «${search.value.trim()}».` : filter === 'on' ? 'No hay módulos activos.' : 'No hay módulos instalados.'));
        return;
      }
      const recs = new Map(this.#readInstalled().map((r) => [r.id, r]));
      let flashEl: HTMLElement | null = null;
      list.replaceChildren(...shown.map((s, i) => {
        const d = s.definition, rec = recs.get(d.id);
        const sw = h('input', { type: 'checkbox', class: 'pi-switch', id: `mod-${d.id}`, checked: s.enabled, 'aria-label': d.name, onchange: () => this.toggle(d.id) });
        const meta = [d.version && `v${d.version}`, d.author, this.#installedIds.has(d.id) && 'instalado'].filter(Boolean).join(' · ');
        const sub: HTMLElement[] = [];
        const up = this.#updates.get(d.id);
        if (up) sub.push(h('button', { class: 'pi-pill', type: 'button', title: 'Hay una versión nueva en su URL', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.applyUpdate(d.id)) },
          up.version ? `Actualizar a v${up.version}` : 'Actualizar'));
        if (rec && kindOf(rec) === 'file' && canWatchFiles()) {
          const ws = this.watchState(d.id);
          if (ws === 'on') sub.push(h('button', { class: 'pi-pill pi-pill-live', type: 'button', title: 'Dejar de vigilar el archivo', onclick: () => this.unwatchFile(d.id) }, 'Vigilando · parar'));
          else if (ws === 'paused') sub.push(h('button', { class: 'pi-pill', type: 'button', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.resumeWatch(d.id)) }, 'Reanudar vigilancia'));
          else sub.push(h('button', { class: 'pi-pill pi-pill-ghost', type: 'button', title: 'Recarga el módulo cada vez que guardes el archivo', onclick: (e: Event) => this.#guard(e.currentTarget as HTMLElement, () => this.watchFile(d.id)) }, 'Vigilar archivo'));
        }
        const werr = this.watchError(d.id);
        const row = h('div', { class: 'pi-mod' + (s.enabled ? ' on' : ''), 'data-id': d.id, style: `--i:${Math.min(i, 8)}` },
          h('label', { for: `mod-${d.id}`, class: 'pi-mod-text' },
            h('span', { class: 'pi-mod-name' }, d.name),
            meta ? h('span', { class: 'pi-mod-meta' }, meta) : null,
            d.description ? h('span', { class: 'pi-mod-desc' }, d.description) : null,
            s.error ? h('span', { class: 'pi-mod-err' }, `Error: ${s.error}`) : null,
            werr ? h('span', { class: 'pi-mod-err' }, `Recarga: ${werr}`) : null),
          h('div', { class: 'pi-mod-actions' },
            sw,
            this.#installedIds.has(d.id)
              ? uninstallButton(d.name, () => this.uninstall(d.id))
              : null),
          sub.length ? h('div', { class: 'pi-mod-sub' }, ...sub) : null);
        if (d.id === flashId) flashEl = row;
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
    this.#onOpen = () => { void this.checkUpdates(); catalog.load(); };

    // Alt+H en fase de captura para que el juego no lo reciba.
    const win = frame.ownerDocument.defaultView ?? window;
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
      this.#toast(`Error: ${e instanceof Error ? e.message : e}`);
    }
    finally { (btn as HTMLButtonElement).disabled = false; }
  }

  /** Catálogo oficial: lista con Instalar / Actualizar / Instalado. Se descarga al abrir el menú, una vez por sesión. */
  #catalogSection(review: (source: string, origin: string, meta: InstallMeta) => void) {
    const body = h('div', { class: 'pi-cat-list' });
    const catErr = h('div', { class: 'pi-install-err', role: 'alert' });
    const el = h('section', { class: 'pi-cat' }, h('div', { class: 'pi-sec-title' }, 'Módulos oficiales'), body, catErr);
    let state: 'idle' | 'loading' | 'ok' | 'error' = 'idle', error = '', items: CatalogModule[] = [];
    const draw = () => {
      if (state === 'loading' || state === 'idle') { body.replaceChildren(h('div', { class: 'pi-empty' }, 'Cargando el catálogo…')); return; }
      if (state === 'error') {
        body.replaceChildren(h('div', { class: 'pi-cat-err' }, h('span', null, `No se pudo cargar el catálogo (${error}).`),
          h('button', { class: 'pi-pill', type: 'button', onclick: () => load(true) }, 'Reintentar')));
        return;
      }
      if (!items.length) { body.replaceChildren(h('div', { class: 'pi-empty' }, 'El catálogo está vacío.')); return; }
      const recs = new Map(this.#readInstalled().map((r) => [r.id, r]));
      body.replaceChildren(...items.map((m) => {
        const cur = recs.get(m.id);
        const label = !cur ? 'Instalar' : cur.version !== m.version ? 'Actualizar' : 'Instalado';
        const btn = h('button', { class: 'pi-btn' + (label === 'Instalar' ? '' : ' pi-btn-ghost'), type: 'button', disabled: label === 'Instalado' }, label) as HTMLButtonElement;
        btn.addEventListener('click', async () => {
          btn.disabled = true; btn.textContent = 'Descargando…';
          try {
            const r = await fetch(m.url, { cache: 'no-store' });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            review(await r.text(), m.url, { kind: 'catalog', url: m.url });
          catErr.textContent = '';
          } catch (e) { catErr.textContent = `No se pudo descargar ${m.name}: ${e instanceof Error ? e.message : e}`; this.#toast(catErr.textContent); }
          btn.disabled = false; btn.textContent = label;
        });
        return h('div', { class: 'pi-cat-row' },
          h('div', { class: 'pi-mod-text' },
            h('span', { class: 'pi-mod-name' }, m.name),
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
    return { el, load: () => load(), refresh: () => { if (state === 'ok') draw(); } };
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
    const root = h('section', { class: 'pi-install' }, h('div', { class: 'pi-sec-title' }, 'Instalar módulo'), choices, form, err, reviewBox, file);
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
      const u = url.value.trim();
      if (!/^https:\/\//.test(u)) { err.textContent = 'La URL tiene que empezar por https://'; return; }
      err.textContent = 'Descargando…';
      try {
        const r = await fetch(u, { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        review(await r.text(), u, { kind: 'url', url: u });
      } catch (e) { fail(`No se pudo descargar: ${e instanceof Error ? e.message : e}`); }
    };
    url.addEventListener('keydown', (e) => { if (e.key === 'Enter') void fetchUrl(); });

    const review = (source: string, origin: string, meta: InstallMeta = {}) => {
      err.textContent = '';
      const info = peekModule(source);
      const existing = info.id ? this.#readInstalled().find((m) => m.id === info.id) : undefined;
      const official = origin.startsWith(this.officialBase);
      const sameOrigin = !!existing && existing.origin === origin;
      const updating = !!existing && (sameOrigin || official);
      const needsConsent = !official && !updating;
      const lines = source.split('\n').length;
      const preview = source.split('\n').slice(0, 8).join('\n');
      const go = h('button', { class: 'pi-btn' + (needsConsent ? ' pi-btn-danger' : ''), type: 'button', disabled: needsConsent }, updating ? 'Actualizar' : needsConsent ? 'Instalar y ejecutar' : 'Instalar') as HTMLButtonElement;
      const agree = needsConsent ? h('input', { type: 'checkbox', class: 'pi-check', id: 'pi-install-agree', onchange: () => { go.disabled = !agree!.checked; } }) as HTMLInputElement : null;
      go.addEventListener('click', async () => {
        go.disabled = true; go.textContent = updating ? 'Actualizando…' : 'Instalando…';
        try {
          const def = await this.install(source, origin, meta);
          this.#toast(`${def.name} ${updating ? 'actualizado' : 'instalado y activado'}`);
          reset();
          onDone(def.id);
        } catch (e) {
          const msg = `No se pudo instalar: ${e instanceof Error ? e.message : e}`;
          err.textContent = msg; this.#toast(msg); reveal(root);
          go.disabled = needsConsent && !agree?.checked; go.textContent = updating ? 'Actualizar' : needsConsent ? 'Instalar y ejecutar' : 'Instalar';
        }
      });
      const title = info.name ?? info.id ?? 'Módulo sin nombre reconocible';
      const ver = existing?.version && info.version && existing.version !== info.version ? `v${existing.version} → v${info.version}` : info.version ? `v${info.version}` : '';
      const nodes: Array<HTMLElement | null> = [
        h('div', { class: 'pi-rev-head' },
          h('b', { class: 'pi-rev-name' }, title),
          h('span', { class: 'pi-mod-meta' }, [info.id && `id: ${info.id}`, ver, updating && 'ya instalado'].filter(Boolean).join(' · '))),
        h('div', { class: 'pi-mod-meta' }, `${official ? 'Fuente oficial: ' + new URL(origin).host : origin} · ${(source.length / 1024).toFixed(1)} KB · ${lines} líneas`),
        h('pre', { class: 'pi-install-code' }, preview + (lines > 8 ? '\n…' : '')),
        needsConsent
          ? h('div', { class: 'pi-install-warn', role: 'note' },
            h('b', null, 'Cuidado: el código de un módulo es peligroso si no sabes de dónde viene.'),
            h('span', null, 'Se ejecuta dentro del juego con tu sesión abierta: puede leer tus mensajes privados, hablar, comerciar o gastar créditos en tu nombre y mandar tus datos a otra web. Nadie revisa estos módulos. Si alguien te pide que pegues código aquí, no lo hagas.'))
          : h('div', { class: 'pi-install-note' }, official ? 'Fuente oficial de Habbui. Aun así, el módulo se ejecuta dentro del juego con tu sesión.' : 'Mismo origen que la versión instalada. Se ejecuta dentro del juego con tu sesión.'),
        agree ? h('label', { class: 'pi-install-agree', for: 'pi-install-agree' }, agree, 'He leído el código o confío en quien lo hizo, y entiendo que puede usar mi cuenta.') : null,
        h('div', { class: 'pi-row' }, go, h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: reset }, 'Cancelar')),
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

/* Menú: siempre en el DOM; se abre y se cierra con opacidad y transform desde el botón. */
.pi-frame > .pi-menu { z-index: 2147483001; position: absolute; left: 42px; top: 50%; width: 324px; max-height: min(80%, 660px);
  display: flex; flex-direction: column; overflow: hidden; color: var(--hb-text); font-size: 13px;
  background: rgba(18,22,30,.98); border: 1px solid var(--hb-line); border-radius: 14px; box-shadow: 0 16px 48px rgba(0,0,0,.55);
  transform-origin: left center; transform: translate(-10px, -50%) scale(.97); opacity: 0; visibility: hidden; pointer-events: none;
  transition: opacity .14s var(--hb-ease-in), transform .14s var(--hb-ease-in), visibility 0s linear .14s; }
.pi-frame.pi-menu-open > .pi-menu { transform: translate(0, -50%); opacity: 1; visibility: visible; pointer-events: auto;
  transition: opacity .2s var(--hb-ease-out), transform .28s var(--hb-ease-out), visibility 0s; }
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
.pi-install-code { margin: 0; overflow: hidden; max-height: 84px; font: 11px/1.5 var(--hb-mono); background: rgba(0,0,0,.35); color: var(--hb-text);
  padding: 8px 10px; border-radius: 8px; white-space: pre-wrap; word-break: break-all; border: 1px solid var(--hb-line-soft); }
.pi-install-review { display: grid; gap: 8px; animation: pi-panel-in .2s var(--hb-ease-out); }
.pi-install-review:empty { display: none; }
`;

const G = globalThis as any;
/** Gestor compartido por todos los scripts de la página. */
export const modules: ModuleManager = (G.__habbuiModules ??= new ModuleManager());
