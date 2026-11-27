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
.pi-panel { position: absolute; min-width: 180px; max-width: 90%; background: rgba(18,22,30,.92);
  border: 1px solid rgba(255,255,255,.12); border-radius: 8px; box-shadow: 0 6px 24px rgba(0,0,0,.4);
  backdrop-filter: blur(6px); overflow: hidden; user-select: none; }
.pi-panel-head { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: grab;
  background: rgba(255,255,255,.05); font-weight: 600; touch-action: none; }
.pi-panel-head:active { cursor: grabbing; }
.pi-panel-title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pi-panel-btn { all: unset; cursor: pointer; width: 18px; height: 18px; display: grid; place-items: center;
  border-radius: 4px; opacity: .7; }
.pi-panel-btn:hover { opacity: 1; background: rgba(255,255,255,.12); }
.pi-panel-body { padding: 8px; user-select: text; display: grid; gap: 6px; }
.pi-panel.collapsed .pi-panel-body { display: none; }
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
  draggable?: boolean;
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
  destroy(): void;
}

export function createPanel(parent: HTMLElement, opts: PanelOptions = {}): Panel {
  const saved = opts.persist ? readJSON(`habbui:${opts.persist}`) : null;
  const titleEl = h('div', { class: 'pi-panel-title' }, opts.title ?? '');
  const head = h('div', { class: 'pi-panel-head' }, titleEl);
  const body = h('div', { class: 'pi-panel-body' });
  const root = h('div', { class: 'pi-panel' }, head, body);
  if (opts.width) root.style.width = opts.width + 'px';

  const state = { x: saved?.x ?? opts.x ?? 12, y: saved?.y ?? opts.y ?? 12, collapsed: saved?.collapsed ?? !!opts.collapsed };
  const save = () => opts.persist && localStorage.setItem(`habbui:${opts.persist}`, JSON.stringify(state));
  const moveTo = (x: number, y: number) => {
    state.x = x; state.y = y;
    root.style.left = x + 'px'; root.style.top = y + 'px';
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
      const move = (ev: PointerEvent) => {
        const pr = parent.getBoundingClientRect();
        const maxX = Math.max(0, pr.width - 40), maxY = Math.max(0, pr.height - 24);
        moveTo(clamp(ev.clientX - sx, -root.offsetWidth + 40, maxX), clamp(ev.clientY - sy, 0, maxY));
      };
      const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); save(); };
      head.addEventListener('pointermove', move);
      head.addEventListener('pointerup', up);
      head.addEventListener('pointercancel', up);
    });
  }

  moveTo(state.x, state.y);
  root.classList.toggle('collapsed', state.collapsed);
  parent.append(root);

  const panel: Panel = {
    root, body,
    title: (t) => { titleEl.textContent = t; },
    collapse, moveTo,
    destroy: () => root.remove(),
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

function clamp(v: number, a: number, b: number) { return Math.min(b, Math.max(a, v)); }
function readJSON(key: string): any {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; }
}
