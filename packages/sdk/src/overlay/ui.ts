/**
 * Kit mínimo de interfaz para la capa DOM. Sin dependencias: si quieres React, Svelte o Vue,
 * monta tu app dentro de `panel.body` y listo.
 */

type Child = Node | string | number | null | undefined | false | Child[];
type Props = Record<string, any> & { style?: Partial<CSSStyleDeclaration> | string; class?: string };

/** Hyperscript: h('button', { onclick: fn, class: 'x' }, 'Texto') */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props | null, ...children: Child[]): HTMLElementTagNameMap[K];
export function h(tag: string, props?: Props | null, ...children: Child[]): HTMLElement;
export function h(tag: string, props?: Props | null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k === 'style') typeof v === 'string' ? (el.style.cssText = v) : Object.assign(el.style, v);
    else if (k === 'class' || k === 'className') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'innerHTML' || k === 'textContent') (el as any)[k] = v;
    else if (k in el && typeof v !== 'string') (el as any)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  const add = (c: Child) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : String(c));
  };
  children.forEach(add);
  return el;
}

/** Iconos SVG de la interfaz (mismo trazo de 1.75 px, se tiñen con `color`). */
export const ICONS = {
  collapse: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8h8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" fill="none"/></svg>',
  expand: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 4v8M4 8h8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" fill="none"/></svg>',
  close: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" fill="none"/></svg>',
  pin: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 2.75h4M6.75 2.75v3.5L4.5 9h7L9.25 6.25v-3.5M8 9v4.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>',
  pinOn: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6.75 2.75h2.5v3.5L11.5 9h-7l2.25-2.75z" fill="currentColor"/><path d="M6 2.75h4M8 9v4.25" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" fill="none"/></svg>',
};

export const UI_CSS = `
.pi-frame {
  /* Tokens: un solo azul de marca y colores con significado fijo. */
  --hb-bg: #12161e; --hb-bg-raised: #1a1f2b; --hb-line: rgba(255,255,255,.12); --hb-line-soft: rgba(255,255,255,.07);
  --hb-text: #eef1f5; --hb-muted: #a3adc8; --hb-faint: #7d88a6;
  --hb-accent: #5c70e6; --hb-accent-hover: #6f82f0; --hb-accent-soft: #94aaff; --hb-focus: #9db8ff;
  --hb-in: #8fd3ff; --hb-out: #ffd38f; --hb-danger: #ff8a8a; --hb-ok: #7be0b0;
  --hb-mono: ui-monospace, "Cascadia Code", Consolas, monospace;
  --hb-ease-out: cubic-bezier(.16, 1, .3, 1); --hb-ease-in: cubic-bezier(.55, 0, .75, .2);
  accent-color: var(--hb-accent); caret-color: var(--hb-accent-soft); color-scheme: dark;
  /* Fuente propia: la página anfitriona (el juego) no puede cambiarla; los números y el código usan --hb-mono. */
  --hb-font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font: 400 13px/1.45 var(--hb-font); font-style: normal; letter-spacing: normal; text-transform: none; text-align: left; direction: ltr;
}
.pi-frame :is(button, input, select, textarea) { font-family: inherit; }
.pi-frame ::selection { background: rgba(92,112,230,.55); color: #fff; }
.pi-frame * { scrollbar-width: thin; scrollbar-color: rgba(255,255,255,.22) transparent; }
.pi-frame *::-webkit-scrollbar { width: 8px; height: 8px; }
.pi-frame *::-webkit-scrollbar-thumb { background: rgba(255,255,255,.2); border-radius: 8px; border: 2px solid transparent; background-clip: padding-box; }
.pi-frame *::-webkit-scrollbar-track { background: transparent; }
/* Sin backdrop-filter: encima de un canvas que se repinta cada fotograma cuesta GPU en cada fotograma. */
.pi-panel { box-sizing: border-box; position: absolute; min-width: 180px; max-width: 90%; background: rgba(18,22,30,.97);
  color: var(--hb-text); border: 1px solid var(--hb-line); border-radius: 10px; box-shadow: 0 8px 28px rgba(0,0,0,.45);
  overflow: hidden; user-select: none; }
.pi-panel-head { display: flex; align-items: center; gap: 4px; padding: 6px 6px 6px 10px; cursor: grab;
  background: rgba(255,255,255,.04); border-bottom: 1px solid var(--hb-line-soft); font-weight: 600; font-size: 13px; touch-action: none; }
.pi-panel.collapsed .pi-panel-head { border-bottom: 0; }
.pi-panel-head:active { cursor: grabbing; }
.pi-panel-title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pi-panel-btn { all: unset; cursor: pointer; width: 24px; height: 24px; display: grid; place-items: center;
  border-radius: 6px; color: var(--hb-muted); }
.pi-panel-btn svg { width: 14px; height: 14px; }
.pi-panel-btn:hover { color: var(--hb-text); background: rgba(255,255,255,.1); }
.pi-panel-btn.on { color: var(--hb-accent-soft); }
.pi-panel-btn svg { transition: transform .2s var(--hb-ease-out); }
.pi-panel-btn.on svg { transform: rotate(-20deg); }
.pi-panel-body { padding: 10px; user-select: text; display: grid; gap: 8px; align-content: start; font-size: 13px; min-height: 0; overflow: hidden;
  transition: padding .22s var(--hb-ease-out), opacity .18s var(--hb-ease-out); }
.pi-panel-clip { display: grid; grid-template-rows: 1fr; min-height: 0; transition: grid-template-rows .24s var(--hb-ease-out); }
.pi-panel.collapsed .pi-panel-clip { grid-template-rows: 0fr; transition-timing-function: var(--hb-ease-in); transition-duration: .16s; }
.pi-panel.collapsed .pi-panel-body { padding-top: 0; padding-bottom: 0; opacity: 0; }
/* Entrada, salida y ocultar todos (Alt+H / interruptor del menú): solo opacidad y transform. */
@keyframes pi-panel-in { from { opacity: 0; transform: translateY(6px) scale(.985); } }
@keyframes pi-toast-in { from { opacity: 0; transform: translateY(8px); } }
.pi-panel { animation: pi-panel-in .22s var(--hb-ease-out); transform-origin: top left;
  transition: opacity .16s var(--hb-ease-out), transform .2s var(--hb-ease-out), visibility 0s; }
.pi-panel.pi-leaving { opacity: 0; transform: translateY(4px) scale(.985); transition-duration: .14s; transition-timing-function: var(--hb-ease-in); pointer-events: none; }
.pi-frame.pi-hidden > .pi-panel, .pi-frame.pi-hidden > .pi-toasts { opacity: 0; visibility: hidden; transform: translateY(4px) scale(.985);
  pointer-events: none; transition: opacity .14s var(--hb-ease-in), transform .14s var(--hb-ease-in), visibility 0s linear .14s; }
/* Los fijados no se ocultan. */
.pi-frame.pi-hidden > .pi-panel.pinned { opacity: 1; visibility: visible; transform: none; pointer-events: auto;
  transition: opacity .16s var(--hb-ease-out), transform .2s var(--hb-ease-out), visibility 0s; }
.pi-panel.pinned { border-color: rgba(148,170,255,.35); }
.pi-muted { color: var(--hb-muted); font-size: 12px; }
.pi-empty { color: var(--hb-muted); font-size: 12px; padding: 14px 4px; text-align: center; }
.pi-mono { font-family: var(--hb-mono); font-variant-numeric: tabular-nums; }
.pi-panel.collapsed .pi-panel-resize { display: none; }
.pi-panel.sized { display: flex; flex-direction: column; }
.pi-panel.sized .pi-panel-clip { flex: 1; }
.pi-panel.sized .pi-panel-body { overflow: auto; }
.pi-panel.collapsed.sized { height: auto !important; }
.pi-panel-resize { position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; cursor: nwse-resize;
  touch-action: none; opacity: .45;
  background: linear-gradient(135deg, transparent 0 50%, rgba(255,255,255,.5) 50% 58%, transparent 58% 70%, rgba(255,255,255,.5) 70% 78%, transparent 78%); }
.pi-panel-resize:hover { opacity: .9; }
.pi-btn { all: unset; box-sizing: border-box; cursor: pointer; padding: 6px 12px; border-radius: 7px; background: var(--hb-accent);
  color: #fff; text-align: center; font-weight: 600; font-size: 13px; white-space: nowrap; transition: background .12s; }
.pi-btn:hover { background: var(--hb-accent-hover); }
.pi-btn:active { transform: translateY(1px); }
.pi-btn:disabled, .pi-btn[aria-disabled="true"] { opacity: .45; cursor: default; }
.pi-btn-ghost { background: rgba(255,255,255,.08); color: var(--hb-text); }
.pi-btn-ghost:hover { background: rgba(255,255,255,.14); }
.pi-btn:focus-visible, .pi-panel-btn:focus-visible, .pi-input:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 1px; }
.pi-row { display: flex; align-items: center; gap: 8px; }
.pi-row > label { flex: 1; }
.pi-input { all: unset; box-sizing: border-box; padding: 6px 8px; border-radius: 7px; color: var(--hb-text); font-size: 13px;
  background: rgba(255,255,255,.06); border: 1px solid var(--hb-line); min-width: 0; flex: 1; }
.pi-input::placeholder { color: var(--hb-faint); }
.pi-input:hover { border-color: rgba(255,255,255,.2); }
.pi-check { display: inline-flex; align-items: center; gap: 5px; color: var(--hb-muted); font-size: 12px; cursor: pointer; }
.pi-check:has(input:checked) { color: var(--hb-text); }
.pi-check input { margin: 0; }
.pi-tag { padding: 2px 6px; border-radius: 5px; background: rgba(18,22,30,.88); color: #fff;
  font-size: 12px; white-space: nowrap; border: 1px solid rgba(255,255,255,.15); }
.pi-toasts { z-index: 2147483002; position: absolute; left: 50%; bottom: 14px; transform: translateX(-50%); display: grid; gap: 6px;
  pointer-events: none !important; }
.pi-toast { padding: 7px 14px; border-radius: 8px; background: rgba(18,22,30,.97); color: var(--hb-text); font-size: 13px;
  border: 1px solid var(--hb-line); box-shadow: 0 6px 20px rgba(0,0,0,.4); animation: pi-toast-in .22s var(--hb-ease-out);
  transition: opacity .18s var(--hb-ease-in), transform .18s var(--hb-ease-in); }
.pi-toast.out { opacity: 0; transform: translateY(6px); }
@media (prefers-reduced-motion: reduce) {
  .pi-frame *, .pi-frame *::before, .pi-frame *::after { animation: none !important; transition: none !important; }
}
`;

export interface PanelOptions {
  title?: string;
  x?: number;
  y?: number;
  width?: number;
  /** Alto inicial; si no se da, el panel crece con su contenido hasta que lo redimensiones. */
  height?: number;
  draggable?: boolean;
  /** Redimensionable desde la esquina inferior derecha. Por defecto true. */
  resizable?: boolean;
  minWidth?: number;
  minHeight?: number;
  collapsible?: boolean;
  closable?: boolean;
  /** Botón de chincheta: un panel fijado se sigue viendo aunque se oculten todos los demás. */
  pinnable?: boolean;
  pinned?: boolean;
  collapsed?: boolean;
  /** Recordar posición y plegado en localStorage con esta clave. */
  persist?: string;
  onClose?: () => void;
}

export interface Panel {
  readonly root: HTMLDivElement;
  readonly body: HTMLDivElement;
  title(text: string): void;
  collapse(v?: boolean): void;
  moveTo(x: number, y: number): void;
  /** Cambia el tamaño (alto opcional: sin él vuelve a ajustarse al contenido). */
  resize(width: number, height?: number): void;
  /** Fija o suelta el panel (con pinnable). */
  pin(v?: boolean): void;
  destroy(): void;
}

export function createPanel(parent: HTMLElement, opts: PanelOptions = {}): Panel {
  const saved = opts.persist ? readJSON(`habbui:${opts.persist}`) : null;
  const titleEl = h('div', { class: 'pi-panel-title' }, opts.title ?? '');
  const head = h('div', { class: 'pi-panel-head' }, titleEl);
  const body = h('div', { class: 'pi-panel-body' });
  // El cuerpo va dentro de una rejilla cuya fila pasa de 1fr a 0fr: así el plegado anima la altura real.
  const root = h('div', { class: 'pi-panel', role: 'region', 'aria-label': opts.title ?? 'Panel' }, head, h('div', { class: 'pi-panel-clip' }, body));
  const minW = opts.minWidth ?? 160, minH = opts.minHeight ?? 60;

  const state: { x: number; y: number; w?: number; hgt?: number; collapsed: boolean; pinned: boolean } = {
    x: saved?.x ?? opts.x ?? 12, y: saved?.y ?? opts.y ?? 12,
    w: saved?.w ?? opts.width, hgt: saved?.hgt ?? opts.height,
    collapsed: saved?.collapsed ?? !!opts.collapsed,
    pinned: saved?.pinned ?? !!opts.pinned,
  };
  const save = () => opts.persist && localStorage.setItem(`habbui:${opts.persist}`, JSON.stringify(state));
  const bounds = () => parent.getBoundingClientRect();
  /** Mantiene el panel dentro del área: siempre queda a la vista la cabecera. */
  const moveTo = (x: number, y: number) => {
    const pr = bounds();
    if (pr.width > 0 && pr.height > 0) {
      x = clamp(x, -root.offsetWidth + 40, Math.max(0, pr.width - 40));
      y = clamp(y, 0, Math.max(0, pr.height - 24));
    }
    state.x = x; state.y = y;
    root.style.left = x + 'px'; root.style.top = y + 'px';
  };
  const resize = (w: number, hh?: number) => {
    const pr = bounds();
    const maxW = pr.width > 0 ? Math.max(minW, pr.width) : Infinity, maxH = pr.height > 0 ? Math.max(minH, pr.height) : Infinity;
    state.w = clamp(Math.round(w), minW, maxW);
    state.hgt = hh === undefined ? undefined : clamp(Math.round(hh), minH, maxH);
    root.style.width = state.w + 'px';
    root.style.height = state.hgt === undefined ? '' : state.hgt + 'px';
    root.classList.toggle('sized', state.hgt !== undefined);
  };
  let onCollapse = () => {};
  const collapse = (v = !state.collapsed) => { state.collapsed = v; root.classList.toggle('collapsed', v); onCollapse(); save(); };

  let pin = (_v?: boolean) => {};
  if (opts.pinnable) {
    const pb = h('button', { class: 'pi-panel-btn', type: 'button', onclick: () => pin() });
    pin = (v = !state.pinned) => {
      state.pinned = v;
      root.classList.toggle('pinned', v);
      pb.classList.toggle('on', v);
      pb.innerHTML = v ? ICONS.pinOn : ICONS.pin;
      pb.title = v ? 'Soltar (se ocultará con los demás)' : 'Fijar (se queda visible aunque ocultes el resto)';
      pb.setAttribute('aria-label', v ? 'Soltar panel' : 'Fijar panel');
      pb.setAttribute('aria-pressed', String(v));
      save();
    };
    pin(state.pinned);
    head.append(pb);
  }
  if (opts.collapsible !== false) {
    const fold = h('button', { class: 'pi-panel-btn', type: 'button', onclick: () => collapse() });
    const syncFold = () => {
      fold.innerHTML = state.collapsed ? ICONS.expand : ICONS.collapse;
      fold.title = state.collapsed ? 'Desplegar' : 'Plegar';
      fold.setAttribute('aria-label', fold.title);
      fold.setAttribute('aria-expanded', String(!state.collapsed));
    };
    onCollapse = syncFold;
    syncFold();
    head.append(fold);
  }
  if (opts.closable) {
    head.append(h('button', {
      class: 'pi-panel-btn', type: 'button', title: 'Cerrar', 'aria-label': 'Cerrar', innerHTML: ICONS.close,
      onclick: () => { panel.destroy(); opts.onClose?.(); },
    }));
  }

  if (opts.draggable !== false) {
    head.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement).closest('.pi-panel-btn') || e.button !== 0) return;
      e.preventDefault();
      head.setPointerCapture(e.pointerId);
      const sx = e.clientX - state.x, sy = e.clientY - state.y;
      dragWith(head, e, (ev) => moveTo(ev.clientX - sx, ev.clientY - sy), save);
    });
  }

  if (opts.resizable !== false) {
    const grip = h('div', { class: 'pi-panel-resize', title: 'Redimensionar', 'aria-hidden': 'true' });
    root.append(grip);
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const r = root.getBoundingClientRect();
      const sx = e.clientX - r.width, sy = e.clientY - r.height;
      dragWith(grip, e, (ev) => resize(ev.clientX - sx, ev.clientY - sy), save);
    });
    // Doble clic en la esquina: volver a ajustarse al contenido.
    grip.addEventListener('dblclick', () => { resize(state.w ?? root.offsetWidth); save(); });
  }

  if (state.w !== undefined) resize(state.w, state.hgt);
  root.classList.toggle('collapsed', state.collapsed);
  // El último panel que tocas (clic o arrastre) pasa por encima de los demás.
  const toFront = () => { const n = (zTop.get(parent) ?? 10) + 1; zTop.set(parent, n); root.style.zIndex = String(n); };
  root.addEventListener('pointerdown', toFront, true);
  toFront();
  parent.append(root);
  moveTo(state.x, state.y);

  // Si cambia el tamaño de la ventana (o del canvas), el panel no se queda fuera de la vista.
  const refit = () => {
    if (!root.isConnected) return;
    if (state.w !== undefined) resize(state.w, state.hgt);
    moveTo(state.x, state.y);
  };
  const win = parent.ownerDocument.defaultView ?? window;
  win.addEventListener('resize', refit);
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(refit) : null;
  ro?.observe(parent);

  const panel: Panel = {
    root, body,
    title: (t) => { titleEl.textContent = t; },
    collapse, moveTo, resize, pin: (v?: boolean) => pin(v),
    destroy: () => {
      win.removeEventListener('resize', refit); ro?.disconnect();
      // Salida corta y luego fuera del DOM (sin animación si el sistema pide reducir movimiento).
      root.classList.add('pi-leaving');
      const reduce = win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reduce) root.remove(); else setTimeout(() => root.remove(), 140);
    },
  };
  return panel;
}

export function createToaster(parent: HTMLElement) {
  let box: HTMLDivElement | null = null;
  return (message: string, ms = 2500) => {
    if (!box || !box.isConnected) { box = h('div', { class: 'pi-toasts' }); parent.append(box); }
    const t = h('div', { class: 'pi-toast', role: 'status' }, message);
    box.append(t);
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, ms);
  };
}

/** Orden de apilado de paneles por contenedor. */
const zTop = new WeakMap<HTMLElement, number>();

/** Arrastre con captura de puntero: `move` en cada movimiento, `done` al soltar. */
function dragWith(el: HTMLElement, start: PointerEvent, move: (e: PointerEvent) => void, done: () => void) {
  el.setPointerCapture(start.pointerId);
  const up = () => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    done();
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
}

function clamp(v: number, a: number, b: number) { return Math.min(b, Math.max(a, v)); }
function readJSON(key: string): any {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}
