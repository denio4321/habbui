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

export const UI_CSS = `
.pi-panel { box-sizing: border-box; position: absolute; min-width: 180px; max-width: 90%; background: rgba(18,22,30,.92);
  border: 1px solid rgba(255,255,255,.12); border-radius: 8px; box-shadow: 0 6px 24px rgba(0,0,0,.4);
  backdrop-filter: blur(6px); overflow: hidden; user-select: none; }
.pi-panel-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: grab;
  background: rgba(255,255,255,.05); font-weight: 600; touch-action: none; }
.pi-panel-head:active { cursor: grabbing; }
.pi-panel-title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pi-panel-btn { all: unset; cursor: pointer; width: 18px; height: 18px; display: grid; place-items: center;
  border-radius: 4px; opacity: .7; }
.pi-panel-btn:hover { opacity: 1; background: rgba(255,255,255,.12); }
.pi-panel-body { padding: 8px; user-select: text; display: grid; gap: 6px; align-content: start; }
.pi-panel.collapsed .pi-panel-body, .pi-panel.collapsed .pi-panel-resize { display: none; }
.pi-panel.sized { display: flex; flex-direction: column; }
.pi-panel.sized .pi-panel-body { flex: 1; min-height: 0; overflow: auto; }
.pi-panel.collapsed.sized { height: auto !important; }
.pi-panel-resize { position: absolute; right: 0; bottom: 0; width: 14px; height: 14px; cursor: nwse-resize;
  touch-action: none; opacity: .45;
  background: linear-gradient(135deg, transparent 0 50%, rgba(255,255,255,.5) 50% 58%, transparent 58% 70%, rgba(255,255,255,.5) 70% 78%, transparent 78%); }
.pi-panel-resize:hover { opacity: .9; }
.pi-btn { all: unset; cursor: pointer; padding: 5px 10px; border-radius: 5px; background: #3b6cf6; color: #fff;
  text-align: center; font-weight: 500; }
.pi-btn:hover { background: #4f7cff; }
.pi-btn:focus-visible, .pi-panel-btn:focus-visible { outline: 2px solid #9db8ff; outline-offset: 1px; }
.pi-row { display: flex; align-items: center; gap: 8px; }
.pi-row > label { flex: 1; }
.pi-input { all: unset; box-sizing: border-box; padding: 4px 6px; border-radius: 4px;
  background: rgba(255,255,255,.08); border: 1px solid rgba(255,255,255,.12); min-width: 0; }
.pi-tag { padding: 2px 6px; border-radius: 4px; background: rgba(18,22,30,.85); color: #fff;
  font-size: 12px; white-space: nowrap; border: 1px solid rgba(255,255,255,.15); }
.pi-toasts { position: absolute; left: 50%; bottom: 12px; transform: translateX(-50%); display: grid; gap: 6px;
  pointer-events: none !important; }
.pi-toast { padding: 6px 12px; border-radius: 6px; background: rgba(18,22,30,.92); color: #fff;
  border: 1px solid rgba(255,255,255,.12); transition: opacity .2s, transform .2s; }
.pi-toast.out { opacity: 0; transform: translateY(6px); }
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
  destroy(): void;
}

export function createPanel(parent: HTMLElement, opts: PanelOptions = {}): Panel {
  const saved = opts.persist ? readJSON(`habbui:${opts.persist}`) : null;
  const titleEl = h('div', { class: 'pi-panel-title' }, opts.title ?? '');
  const head = h('div', { class: 'pi-panel-head' }, titleEl);
  const body = h('div', { class: 'pi-panel-body' });
  const root = h('div', { class: 'pi-panel' }, head, body);
  const minW = opts.minWidth ?? 160, minH = opts.minHeight ?? 60;

  const state: { x: number; y: number; w?: number; hgt?: number; collapsed: boolean } = {
    x: saved?.x ?? opts.x ?? 12, y: saved?.y ?? opts.y ?? 12,
    w: saved?.w ?? opts.width, hgt: saved?.hgt ?? opts.height,
    collapsed: saved?.collapsed ?? !!opts.collapsed,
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
  const collapse = (v = !state.collapsed) => { state.collapsed = v; root.classList.toggle('collapsed', v); save(); };

  if (opts.collapsible !== false) {
    head.append(h('button', { class: 'pi-panel-btn', title: 'Plegar', 'aria-label': 'Plegar', onclick: () => collapse() }, '–'));
  }
  if (opts.closable) {
    head.append(h('button', {
      class: 'pi-panel-btn', title: 'Cerrar', 'aria-label': 'Cerrar',
      onclick: () => { panel.destroy(); opts.onClose?.(); },
    }, '×'));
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
    collapse, moveTo, resize,
    destroy: () => { win.removeEventListener('resize', refit); ro?.disconnect(); root.remove(); },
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
