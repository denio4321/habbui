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
import type { PacketInfoJSON } from './protocol/packetinfo';
import { inject, type Injection } from './overlay';
import { h, type Panel, type PanelOptions } from './overlay/ui';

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
}

const STORE = 'habbui:modules';

export class ModuleManager extends Emitter {
  #modules = new Map<string, { definition: ModuleDefinition; enabled: boolean; running: boolean; error: string | null; cleanups: Cleanup[] }>();
  #started = false;
  #opts: ManagerOptions = {};
  #ui?: Injection;
  #room?: HabboRoom;
  #panel?: Panel;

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
      },
      ui: {
        raw: ui,
        panel: (o) => { const p = ui.panel({ persist: `module:${id}`, ...o }); return track(p, () => p.destroy()); },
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

  #showPanel() {
    const panel = this.#ui!.panel({ title: this.#opts.title ?? 'Habbui · módulos', x: 16, y: 64, width: 300, persist: 'manager' });
    this.#panel = panel;
    const list = h('div', { style: 'display:grid;gap:8px' });
    panel.body.append(list);
    const render = () => {
      list.replaceChildren(...this.list().map((s) => {
        const d = s.definition;
        const box = h('input', { type: 'checkbox', id: `mod-${d.id}`, checked: s.enabled, onchange: () => this.toggle(d.id) });
        return h('div', { style: 'display:grid;grid-template-columns:auto 1fr;gap:2px 8px;align-items:start' },
          box,
          h('label', { for: `mod-${d.id}`, style: 'font-weight:600' }, d.name,
            h('span', { style: 'font-weight:400;opacity:.6;margin-left:6px;font-size:11px' }, [d.version && `v${d.version}`, d.author].filter(Boolean).join(' · '))),
          h('span'),
          h('div', { style: 'font-size:12px;opacity:.75' }, d.description ?? ''),
          s.error ? h('span') : null,
          s.error ? h('div', { style: 'font-size:12px;color:#ff7b7b' }, `Error: ${s.error}`) : null,
        );
      }));
    };
    this.on('change', render);
    render();
    this.#installToggle();
  }

  // ---------- mostrar / ocultar ----------

  #hidden = false;

  /** ¿Están ocultos los paneles? (los overlays de la sala siguen visibles). */
  get hidden(): boolean { return this.#hidden; }

  /** Oculta o muestra de golpe el gestor y los paneles de todos los módulos. */
  setHidden(v: boolean): void {
    this.#hidden = v;
    this.#ui?.dom.frame.classList.toggle('pi-hidden', v);
    localStorage.setItem('habbui:hidden', v ? '1' : '0');
    this.emit('visibility', v);
  }
  toggleHidden(): void { this.setHidden(!this.#hidden); }

  /** Pestaña en el borde izquierdo y atajo Alt+H. */
  #installToggle() {
    const frame = this.#ui!.dom.frame;
    this.#ui!.dom.addCss(`
      .pi-launcher { position: absolute; left: 0; top: 50%; transform: translateY(-50%); width: 22px; height: 46px;
        display: grid; place-items: center; cursor: pointer; border: 1px solid rgba(255,255,255,.14); border-left: 0;
        border-radius: 0 8px 8px 0; background: rgba(18,22,30,.82); opacity: .55; transition: opacity .15s, width .15s; }
      .pi-launcher:hover, .pi-launcher:focus-visible { opacity: 1; width: 26px; outline: none; }
      .pi-launcher svg { width: 14px; height: 14px; }
      .pi-frame.pi-hidden .pi-launcher { opacity: .35; }
    `);
    const btn = h('button', {
      class: 'pi-launcher', type: 'button', title: 'Mostrar u ocultar Habbui (Alt+H)', 'aria-label': 'Mostrar u ocultar Habbui',
      onclick: () => this.toggleHidden(),
    });
    btn.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><polygon points="50,8 92,29 50,50 8,29" fill="#94aaff"/><polygon points="8,29 50,50 50,92 8,71" fill="#5c70e6"/><polygon points="50,50 92,29 92,71 50,92" fill="#3a48aa"/></svg>';
    frame.append(btn);

    // Alt+H en fase de captura para que el juego no lo reciba.
    const win = frame.ownerDocument.defaultView ?? window;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') { e.preventDefault(); e.stopImmediatePropagation(); this.toggleHidden(); }
    };
    win.addEventListener('keydown', onKey, true);

    this.setHidden(localStorage.getItem('habbui:hidden') === '1');
  }
}

const G = globalThis as any;
/** Gestor compartido por todos los scripts de la página. */
export const modules: ModuleManager = (G.__habbuiModules ??= new ModuleManager());
