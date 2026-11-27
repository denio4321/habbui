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
const INSTALLED = 'habbui:installed';

/** Módulo instalado por el usuario: su código queda guardado y se carga al abrir el juego. */
export interface InstalledModule {
  id: string;
  name: string;
  version?: string;
  /** De dónde salió: 'archivo x.js', 'código pegado' o la URL. */
  origin: string;
  source: string;
  installedAt: number;
}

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

  /** Instala (o actualiza) un módulo desde su código. Queda guardado y activado. */
  async install(source: string, origin = 'pegado'): Promise<ModuleDefinition> {
    const def = this.evaluate(source);
    const list = this.#readInstalled().filter((m) => m.id !== def.id);
    list.push({ id: def.id, name: def.name, version: def.version, origin, source, installedAt: Date.now() });
    this.#writeInstalled(list);
    this.#installedIds.add(def.id);
    this.register(def);
    await this.enable(def.id);
    return def;
  }

  /** Desinstala un módulo instalado: lo para, lo quita de la lista y borra su código guardado. */
  uninstall(id: string): void {
    this.#writeInstalled(this.#readInstalled().filter((m) => m.id !== id));
    this.#installedIds.delete(id);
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
  }

  // ---------- menú ----------

  #menuOpen = false;
  #hidden = false;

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

  /** Abre o cierra el menú de Studio. */
  setMenuOpen(v: boolean): void {
    this.#menuOpen = v;
    this.#ui?.dom.frame.classList.toggle('pi-menu-open', v);
    localStorage.setItem('habbui:menu', v ? '1' : '0');
  }
  toggleMenu(): void { this.setMenuOpen(!this.#menuOpen); }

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

    // Menú.
    const list = h('div', { class: 'pi-menu-list' });
    // Buscador y filtros: con muchos módulos, encontrar uno sin recorrer la lista.
    let query = '', filter: 'all' | 'on' | 'installed' = 'all';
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
    const install = this.#installSection();
    const menu = h('div', { class: 'pi-menu', role: 'dialog', 'aria-label': this.#opts.title ?? 'Habbui' },
      h('div', { class: 'pi-menu-head' },
        h('span', { class: 'pi-menu-logo', innerHTML: ICON }),
        h('b', null, this.#opts.title ?? 'Habbui'),
        h('span', { class: 'pi-menu-kbd' }, 'Alt+H'),
        h('button', { class: 'pi-panel-btn', type: 'button', title: 'Cerrar (Esc)', 'aria-label': 'Cerrar', innerHTML: ICONS.close, onclick: () => this.setMenuOpen(false) })),
      tools,
      list,
      h('div', { class: 'pi-menu-row' }, h('label', { for: 'pi-panels' }, 'Mostrar los paneles', h('span', { class: 'pi-mod-meta', style: 'display:block' }, 'Los fijados se ven siempre')), panelsSwitch),
      install,
    );
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.setMenuOpen(false); });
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
      // Con pocos módulos el buscador sobra.
      tools.classList.toggle('few', all.length < 6 && !query && filter === 'all');
      if (!shown.length) {
        list.replaceChildren(h('div', { class: 'pi-empty' }, query ? `Ningún módulo coincide con «${search.value.trim()}».` : filter === 'on' ? 'No hay módulos activos.' : 'No hay módulos instalados.'));
        return;
      }
      list.replaceChildren(...shown.map((s, i) => {
        const d = s.definition;
        const sw = h('input', { type: 'checkbox', class: 'pi-switch', id: `mod-${d.id}`, checked: s.enabled, 'aria-label': d.name, onchange: () => this.toggle(d.id) });
        const meta = [d.version && `v${d.version}`, d.author, this.#installedIds.has(d.id) && 'instalado'].filter(Boolean).join(' · ');
        return h('div', { class: 'pi-mod' + (s.enabled ? ' on' : ''), style: `--i:${Math.min(i, 8)}` },
          h('label', { for: `mod-${d.id}`, class: 'pi-mod-text' },
            h('span', { class: 'pi-mod-name' }, d.name),
            meta ? h('span', { class: 'pi-mod-meta' }, meta) : null,
            d.description ? h('span', { class: 'pi-mod-desc' }, d.description) : null,
            s.error ? h('span', { class: 'pi-mod-err' }, `Error: ${s.error}`) : null),
          h('div', { class: 'pi-mod-actions' },
            sw,
            this.#installedIds.has(d.id)
              ? uninstallButton(d.name, () => this.uninstall(d.id))
              : null));
      }));
    };
    this.on('change', render);
    render();

    // Alt+H en fase de captura para que el juego no lo reciba.
    const win = frame.ownerDocument.defaultView ?? window;
    win.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') { e.preventDefault(); e.stopImmediatePropagation(); this.toggleMenu(); }
    }, true);

    const hidden = localStorage.getItem('habbui:hidden') === '1';
    panelsSwitch.checked = !hidden;
    this.setHidden(hidden);
    this.setMenuOpen(localStorage.getItem('habbui:menu') !== '0'); // abierto la primera vez
  }

  /** Sección "Instalar módulo": archivo .js, pegar código o URL, con confirmación antes de ejecutar. */
  #installSection(): HTMLElement {
    const status = h('div', { class: 'pi-install-status', role: 'status' });
    const review = h('div', { class: 'pi-install-review' });
    const file = h('input', { type: 'file', accept: '.js,.mjs,text/javascript', style: 'display:none' });
    const paste = h('textarea', { class: 'pi-input', rows: 5, spellcheck: false, placeholder: 'Habbui.modules.register({ id: …, name: …, setup(ctx) { … } })' });
    const url = h('input', { class: 'pi-input', type: 'url', placeholder: 'https://…/mi-modulo.js' });

    const ask = (source: string, origin: string) => {
      status.textContent = '';
      const preview = source.split('\n').slice(0, 8).join('\n');
      const lines = source.split('\n').length;
      const agree = h('input', { type: 'checkbox', class: 'pi-check', id: 'pi-install-agree', onchange: () => { go.disabled = !agree.checked; } }) as HTMLInputElement;
      const go = h('button', { class: 'pi-btn pi-btn-danger', disabled: true, onclick: async () => {
            review.replaceChildren();
            try { const d = await this.install(source, origin); status.textContent = `Instalado: ${d.name}`; paste.value = ''; url.value = ''; }
            catch (e) { status.textContent = `No se pudo instalar: ${e instanceof Error ? e.message : e}`; }
          } }, 'Instalar y ejecutar') as HTMLButtonElement;
      review.replaceChildren(
        h('div', { class: 'pi-mod-meta' }, `${origin} · ${(source.length / 1024).toFixed(1)} KB · ${lines} líneas`),
        h('pre', { class: 'pi-install-code' }, preview + (lines > 8 ? '\n…' : '')),
        h('label', { class: 'pi-install-agree', for: 'pi-install-agree' }, agree, 'He leído el código o confío en quien lo hizo, y entiendo que puede usar mi cuenta.'),
        h('div', { class: 'pi-row' }, go,
          h('button', { class: 'pi-btn pi-btn-ghost', onclick: () => { review.replaceChildren(); } }, 'Cancelar')),
      );
    };

    file.addEventListener('change', async () => {
      const f = file.files?.[0];
      if (f) ask(await f.text(), `archivo ${f.name}`);
      file.value = '';
    });

    return h('details', { class: 'pi-install' },
      h('summary', null, 'Instalar módulo'),
      h('div', { class: 'pi-install-body' },
        h('div', { class: 'pi-install-warn', role: 'note' },
          h('b', null, 'Cuidado: el código de un módulo es peligroso si no sabes de dónde viene.'),
          h('span', null, 'Se ejecuta dentro del juego con tu sesión abierta: puede leer tus mensajes privados, hablar, comerciar o gastar créditos en tu nombre y mandar tus datos a otra web. Nadie revisa estos módulos. Si alguien te pide que pegues código aquí, no lo hagas.')),
        h('div', { class: 'pi-row' },
          h('button', { class: 'pi-btn', onclick: () => file.click() }, 'Desde archivo .js'),
          file),
        paste,
        h('button', { class: 'pi-btn pi-btn-ghost', onclick: () => { if (paste.value.trim()) ask(paste.value, 'código pegado'); } }, 'Revisar código pegado'),
        h('div', { class: 'pi-row' }, url,
          h('button', { class: 'pi-btn pi-btn-ghost', onclick: async () => {
            const u = url.value.trim();
            if (!/^https:\/\//.test(u)) { status.textContent = 'La URL tiene que empezar por https://'; return; }
            status.textContent = 'Descargando…';
            try {
              const r = await fetch(u, { cache: 'no-store' });
              if (!r.ok) throw new Error(`HTTP ${r.status}`);
              ask(await r.text(), u);
            } catch (e) { status.textContent = `No se pudo descargar: ${e instanceof Error ? e.message : e}`; }
          } }, 'Revisar')),
        review,
        status));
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
.pi-menu-list { overflow: auto; padding: 6px; display: grid; gap: 2px; align-content: start; flex: 1 1 auto; min-height: 64px; }
.pi-menu > :not(.pi-menu-list) { flex: none; }
.pi-install[open] { max-height: 55%; overflow: auto; }

.pi-mod { display: flex; gap: 12px; align-items: flex-start; padding: 9px 10px; border-radius: 9px;
  transition: background .14s var(--hb-ease-out), opacity .22s var(--hb-ease-out), transform .26s var(--hb-ease-out); }
.pi-mod:hover { background: rgba(255,255,255,.045); }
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
.pi-install { border-top: 1px solid var(--hb-line-soft); }
.pi-install summary { cursor: pointer; padding: 11px 14px; font-weight: 600; list-style: none; display: flex; align-items: center; gap: 8px; }
.pi-install summary::-webkit-details-marker { display: none; }
.pi-install summary::before { content: ""; width: 6px; height: 6px; border-right: 1.75px solid currentColor; border-bottom: 1.75px solid currentColor;
  transform: rotate(-45deg); transition: transform .2s var(--hb-ease-out); opacity: .7; }
.pi-install[open] summary::before { transform: rotate(45deg); }
.pi-install summary:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: -2px; border-radius: 8px; }
.pi-install-body { display: grid; gap: 8px; padding: 0 14px 14px; animation: pi-panel-in .22s var(--hb-ease-out); }
.pi-install-body .pi-input { width: 100%; font: 12px var(--hb-mono); }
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
.pi-install-code { margin: 0; max-height: 140px; overflow: auto; font: 11px/1.5 var(--hb-mono); background: rgba(0,0,0,.35); color: var(--hb-text);
  padding: 8px 10px; border-radius: 8px; white-space: pre-wrap; word-break: break-all; border: 1px solid var(--hb-line-soft); }
.pi-install-review { display: grid; gap: 8px; animation: pi-panel-in .2s var(--hb-ease-out); }
.pi-install-review:empty { display: none; }
.pi-install-status { font-size: 12px; color: var(--hb-muted); }
.pi-install-status:empty { display: none; }
`;

const G = globalThis as any;
/** Gestor compartido por todos los scripts de la página. */
export const modules: ModuleManager = (G.__habbuiModules ??= new ModuleManager());
