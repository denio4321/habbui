/**
 * Piezas del hub de Studio (el menú del juego): estadísticas de la conexión, gráficas SVG y arrastre de la ventana.
 * Sin dependencias; el gestor (`modules-core.ts`) las monta.
 */
import { Extension } from './client/extension';
import { h } from './overlay/ui';

// ---------- estadísticas de paquetes ----------

export interface PacketEvent { dir: 'in' | 'out'; id: number; bytes: number }

/** De dónde salen los datos del hub. Por defecto, la conexión real con el cliente; el playground pone una falsa. */
export interface StatsSource {
  /** Suscripción a cada paquete (descifrado, ya contado en bytes). Devuelve la función para darse de baja. */
  onPacket(cb: (p: PacketEvent) => void): () => void;
  /** Nombre del paquete o `null` si no se conoce. */
  name?(dir: 'in' | 'out', id: number): string | null;
  /** Lo que se sepa de la conexión; lo desconocido se omite en pantalla. */
  info?(): { connected?: boolean; hotel?: string; build?: string; namesSource?: string; namesCount?: number };
}

export interface StatsSnapshot {
  /** Última ventana de 60 s, de la más antigua a «ahora». */
  packetsIn: number[]; packetsOut: number[]; bytesIn: number[]; bytesOut: number[];
  totals: { packetsIn: number; packetsOut: number; bytesIn: number; bytesOut: number };
  sessionMs: number;
  /** Ida y vuelta medida del intercambio de latencia del cliente (ms). Ausente mientras no haya ninguna medida real. */
  latency?: { lastMs: number; avgMs: number; samples: number };
}

/**
 * Cabeceras del intercambio de latencia del cliente (build 114): el cliente envía 2103 (ping de latencia) y el servidor
 * contesta 636. Se miden solo si las dos aparecen en ese orden; nunca se inventa un número.
 *
 * Fuente preferida (pendiente de confirmar en vivo): lo que el propio cliente calcula para el comando `:showstats`.
 * No se pudo localizar offline (no hay código del cliente en el repo). Para cambiar a esa fuente: buscar, desde
 * `__habboAirLauncher` dentro del iframe, la función cuyo texto contenga «showstats», seguir el objeto de estadísticas que
 * lee (por forma de código, nunca por nombres ofuscados `_r…`/`_i…`) y devolver aquí su latencia en lugar de `pingOut`/`pingIn`.
 */
export const LATENCY_OUT = 2103, LATENCY_IN = 636;

interface Bucket { pi: number; po: number; bi: number; bo: number }

/** Contadores por segundo en un anillo de 60 s + totales + latencia. Barato: un incremento por paquete. */
export class StatsCollector {
  static readonly WINDOW = 60;
  readonly #now: () => number;
  readonly #t0: number;
  readonly #sec = new Map<number, Bucket>();
  readonly #tot = { packetsIn: 0, packetsOut: 0, bytesIn: 0, bytesOut: 0 };
  readonly #rtt: number[] = [];
  #pingAt: number | null = null;
  readonly #isPing: (dir: 'in' | 'out', id: number) => boolean;

  /** `isPing` decide si un paquete es el intercambio de latencia (por defecto 2103/636; con nombres conocidos se puede afinar). */
  constructor(now: () => number = () => Date.now(), isPing?: (dir: 'in' | 'out', id: number) => boolean) {
    this.#now = now; this.#t0 = now();
    this.#isPing = isPing ?? ((dir, id) => (dir === 'out' ? id === LATENCY_OUT : id === LATENCY_IN));
  }

  push(p: PacketEvent): void {
    const s = Math.floor(this.#now() / 1000);
    let b = this.#sec.get(s);
    if (!b) {
      b = { pi: 0, po: 0, bi: 0, bo: 0 };
      this.#sec.set(s, b);
      if (this.#sec.size > StatsCollector.WINDOW * 2) for (const k of this.#sec.keys()) if (k < s - StatsCollector.WINDOW) this.#sec.delete(k);
    }
    const bytes = p.bytes > 0 ? p.bytes : 0;
    if (p.dir === 'in') { b.pi++; b.bi += bytes; this.#tot.packetsIn++; this.#tot.bytesIn += bytes; }
    else { b.po++; b.bo += bytes; this.#tot.packetsOut++; this.#tot.bytesOut += bytes; }
    if (this.#isPing(p.dir, p.id)) {
      const t = this.#now();
      if (p.dir === 'out') this.#pingAt = t;
      else if (this.#pingAt != null) { this.#rtt.push(Math.max(0, t - this.#pingAt)); if (this.#rtt.length > 10) this.#rtt.shift(); this.#pingAt = null; }
    }
  }

  snapshot(): StatsSnapshot {
    const now = this.#now(), s = Math.floor(now / 1000), n = StatsCollector.WINDOW;
    const packetsIn: number[] = [], packetsOut: number[] = [], bytesIn: number[] = [], bytesOut: number[] = [];
    for (let i = 0; i < n; i++) {
      const b = this.#sec.get(s - (n - 1) + i);
      packetsIn.push(b?.pi ?? 0); packetsOut.push(b?.po ?? 0); bytesIn.push(b?.bi ?? 0); bytesOut.push(b?.bo ?? 0);
    }
    const r = this.#rtt;
    const latency = r.length ? { lastMs: r[r.length - 1], avgMs: r.reduce((a, b) => a + b, 0) / r.length, samples: r.length } : undefined;
    return { packetsIn, packetsOut, bytesIn, bytesOut, totals: { ...this.#tot }, sessionMs: now - this.#t0, latency };
  }
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
export function fmtDuration(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000)), hh = Math.floor(t / 3600), mm = Math.floor((t % 3600) / 60), ss = t % 60;
  const p = (x: number) => String(x).padStart(2, '0');
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}
export const fmtCount = (n: number) => n.toLocaleString('es');

/** Fuente real: una `Extension` propia del hub que cuenta los paquetes del registro del cliente. */
export function createClientStats(opts: { packetNames?: import('./protocol/packetinfo').PacketInfoJSON[]; packetStructures?: import('./protocol/packetinfo').PacketStructureJSON[] }): StatsSource {
  const listeners = new Set<(p: PacketEvent) => void>();
  let ext: Extension | undefined;
  let remote = 0;
  try {
    const e = new Extension({ name: 'Habbui Studio', description: 'Estadísticas del hub', version: '0.0.0', author: 'Habbui' }, { packetNames: opts.packetNames, packetStructures: opts.packetStructures });
    e.on('packetinfo', (n: number) => { remote = n; });
    ext = e;
    e.run().then(() => {
      e.onPacketLog((en) => {
        const bytes = en.packet.length() + 4;
        const p: PacketEvent = { dir: en.direction === 0 ? 'in' : 'out', id: en.headerId, bytes };
        for (const cb of listeners) cb(p);
      });
    }).catch((err) => console.warn('[habbui] estadísticas del hub', err));
  } catch (err) { console.warn('[habbui] estadísticas del hub', err); }
  return {
    onPacket(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    name: (dir, id) => ext?.packetName(dir === 'in' ? 0 : 1, id) ?? null,
    info() {
      const i = ext?.bridge?.info;
      const local = opts.packetNames?.length ?? 0;
      const count = local + remote;
      return {
        connected: !!i?.hotelVersion || !!i?.host,
        hotel: i?.host || undefined,
        build: i?.hotelVersion || undefined,
        namesSource: count ? [local && 'Studio', remote && 'Sulek'].filter(Boolean).join(' + ') : undefined,
        namesCount: count || undefined,
      };
    },
  };
}

// ---------- gráficas ----------

const NS = 'http://www.w3.org/2000/svg';
const svgEl = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] => {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
};

const W = 300, H = 64, PAD_T = 4, PAD_B = 2;

export interface SeriesChart {
  el: HTMLElement;
  update(inSeries: number[], outSeries: number[]): void;
  /** Para pruebas y accesibilidad: filas de la tabla alternativa. */
  rows(): Array<[string, number, number]>;
}

/**
 * Gráfica de dos series (recibidos ↓ y enviados ↑) de los últimos 60 s en UN solo eje, con área al 12 %, línea de 2 px,
 * leyenda, valor actual en tinta de texto, cursor con tooltip y vista de tabla. Los colores salen de variables CSS.
 */
export function createSeriesChart(o: { title: string; unit: string; fmt?: (v: number) => string; describe: string }): SeriesChart {
  const fmt = o.fmt ?? ((v: number) => fmtCount(Math.round(v * 10) / 10));
  const areaIn = svgEl('path', { class: 'pi-area in' }), areaOut = svgEl('path', { class: 'pi-area out' });
  const lineIn = svgEl('path', { class: 'pi-line in' }), lineOut = svgEl('path', { class: 'pi-line out' });
  const base = svgEl('line', { class: 'pi-axis', x1: 0, x2: W, y1: H - PAD_B, y2: H - PAD_B });
  const cursor = svgEl('line', { class: 'pi-cursor', y1: 0, y2: H, x1: 0, x2: 0, visibility: 'hidden' });
  const dotIn = svgEl('circle', { class: 'pi-dot in', r: 3.5, visibility: 'hidden' }), dotOut = svgEl('circle', { class: 'pi-dot out', r: 3.5, visibility: 'hidden' });
  const hit = svgEl('rect', { x: 0, y: 0, width: W, height: H, fill: 'transparent' });
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'pi-chart-svg', role: 'img', 'aria-label': o.describe });
  svg.append(base, areaIn, areaOut, lineIn, lineOut, cursor, dotIn, dotOut, hit);

  const nowIn = h('b', { class: 'pi-chart-now' }, '0'), nowOut = h('b', { class: 'pi-chart-now' }, '0');
  const peak = h('span', { class: 'pi-chart-peak' });
  const tip = h('div', { class: 'pi-chart-tip', role: 'status', hidden: true });
  const plot = h('div', { class: 'pi-chart-plot' }, svg, tip);
  const axis = h('div', { class: 'pi-chart-x' }, h('span', null, '−60 s'), h('span', null, 'ahora'));
  const legend = h('div', { class: 'pi-legend' },
    h('span', { class: 'pi-key in' }, h('i'), `↓ Recibidos `, nowIn, ` ${o.unit}`),
    h('span', { class: 'pi-key out' }, h('i'), `↑ Enviados `, nowOut, ` ${o.unit}`));
  const tbody = h('tbody');
  const table = h('details', { class: 'pi-chart-table' }, h('summary', null, 'Ver como tabla'),
    h('table', null, h('thead', null, h('tr', null, h('th', null, 'Hace'), h('th', null, `↓ ${o.unit}`), h('th', null, `↑ ${o.unit}`))), tbody));
  const el = h('div', { class: 'pi-chart' }, h('div', { class: 'pi-chart-head' }, h('b', null, o.title), peak), legend, plot, axis, table);

  let a: number[] = [], b: number[] = [], max = 1;
  const x = (i: number) => (i / (StatsCollector.WINDOW - 1)) * W;
  const y = (v: number) => H - PAD_B - (v / max) * (H - PAD_T - PAD_B);
  const line = (s: number[]) => s.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const area = (s: number[]) => `${line(s)}L${W},${H - PAD_B}L0,${H - PAD_B}Z`;

  const update = (inS: number[], outS: number[]) => {
    a = inS; b = outS;
    max = Math.max(1, ...inS, ...outS);
    lineIn.setAttribute('d', line(inS)); lineOut.setAttribute('d', line(outS));
    areaIn.setAttribute('d', area(inS)); areaOut.setAttribute('d', area(outS));
    nowIn.textContent = fmt(inS[inS.length - 1] ?? 0); nowOut.textContent = fmt(outS[outS.length - 1] ?? 0);
    peak.textContent = `pico ${fmt(max === 1 && !inS.some(Boolean) && !outS.some(Boolean) ? 0 : max)} ${o.unit}`;
    if (table.open) {
      tbody.replaceChildren(...rows().slice(-12).reverse().map(([t, i, ou]) => h('tr', null, h('td', null, t), h('td', null, fmt(i)), h('td', null, fmt(ou)))));
    }
  };
  const rows = (): Array<[string, number, number]> => a.map((v, i) => [i === a.length - 1 ? 'ahora' : `${a.length - 1 - i} s`, v, b[i] ?? 0]);
  table.addEventListener('toggle', () => update(a, b));

  const move = (ev: PointerEvent) => {
    if (!a.length) return;
    const r = svg.getBoundingClientRect();
    const i = Math.min(a.length - 1, Math.max(0, Math.round(((ev.clientX - r.left) / Math.max(1, r.width)) * (a.length - 1))));
    const cx = x(i);
    cursor.setAttribute('x1', String(cx)); cursor.setAttribute('x2', String(cx)); cursor.setAttribute('visibility', 'visible');
    dotIn.setAttribute('cx', String(cx)); dotIn.setAttribute('cy', String(y(a[i]))); dotIn.setAttribute('visibility', 'visible');
    dotOut.setAttribute('cx', String(cx)); dotOut.setAttribute('cy', String(y(b[i] ?? 0))); dotOut.setAttribute('visibility', 'visible');
    tip.hidden = false;
    tip.textContent = `${i === a.length - 1 ? 'ahora' : `hace ${a.length - 1 - i} s`} · ↓ ${fmt(a[i])} · ↑ ${fmt(b[i] ?? 0)} ${o.unit}`;
    const frac = cx / W;
    tip.style.left = `${Math.min(Math.max(frac * r.width, 70), Math.max(70, r.width - 70))}px`;
  };
  const leave = () => { for (const e of [cursor, dotIn, dotOut]) e.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  hit.addEventListener('pointermove', move);
  hit.addEventListener('pointerleave', leave);
  hit.addEventListener('pointercancel', leave);
  update(new Array(StatsCollector.WINDOW).fill(0), new Array(StatsCollector.WINDOW).fill(0));
  return { el, update, rows };
}

// ---------- ventana arrastrable ----------

export interface Pos { x: number; y: number }

/** Recorta una posición para que la ventana quede entera dentro del marco (con 8 px de margen si cabe). */
export function clampPos(p: Pos, frame: { w: number; h: number }, size: { w: number; h: number }): Pos {
  const maxX = Math.max(0, frame.w - size.w), maxY = Math.max(0, frame.h - size.h);
  return { x: Math.min(Math.max(0, Math.round(p.x)), maxX), y: Math.min(Math.max(0, Math.round(p.y)), maxY) };
}

export interface DragOptions {
  menu: HTMLElement; head: HTMLElement; frame: HTMLElement; key: string;
  /** Se llama tras mover o recolocar (para recalcular lo que dependa de la posición). */
  onMove?: () => void;
}

/** Arrastre por la cabecera (ratón y táctil), teclado (flechas 16 px, Mayús 64 px), doble clic para recolocar y reajuste al cambiar el tamaño. */
export function makeDraggable(o: DragOptions) {
  const { menu, head, frame, key } = o;
  let pos: Pos | null = null;
  try { const s = JSON.parse(localStorage.getItem(key) ?? 'null'); if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) pos = { x: s.x, y: s.y }; } catch { /* sin guardado */ }

  const frameSize = () => { const r = frame.getBoundingClientRect(); return { w: r.width, h: r.height }; };
  const apply = () => {
    menu.classList.toggle('pi-menu-pos', !!pos);
    if (!pos) { menu.style.removeProperty('--hub-x'); menu.style.removeProperty('--hub-y'); return; }
    // De alto solo se exige que la cabecera y algo de contenido queden a la vista. No se mide la ventana: su alto máximo depende
    // de esta misma posición (max-height) y, medida pegada al borde de abajo, daría una altura mínima y la dejaría ahí.
    const fh = frameSize().h;
    const size = { w: menu.offsetWidth, h: Math.min(260, Math.max(120, fh - 16)) };
    pos = clampPos(pos, frameSize(), size);
    menu.style.setProperty('--hub-x', `${pos.x}px`);
    menu.style.setProperty('--hub-y', `${pos.y}px`);
  };
  const save = () => { try { if (pos) localStorage.setItem(key, JSON.stringify(pos)); else localStorage.removeItem(key); } catch { /* sin acceso */ } };
  const current = (): Pos => {
    if (pos) return pos;
    const r = menu.getBoundingClientRect(), f = frame.getBoundingClientRect();
    return { x: r.left - f.left, y: r.top - f.top };
  };
  const set = (p: Pos) => { pos = p; apply(); o.onMove?.(); };

  let drag: { dx: number; dy: number; id: number } | null = null;
  head.addEventListener('pointerdown', (e: PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button, a, input')) return;
    const r = menu.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, id: e.pointerId };
    if (!pos) { const f = frame.getBoundingClientRect(); pos = { x: r.left - f.left, y: r.top - f.top }; apply(); }
    head.setPointerCapture(e.pointerId);
    menu.classList.add('pi-menu-dragging');
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    const f = frame.getBoundingClientRect();
    set({ x: e.clientX - f.left - drag.dx, y: e.clientY - f.top - drag.dy });
  });
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null; menu.classList.remove('pi-menu-dragging'); save();
  };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
  head.addEventListener('dblclick', (e) => { if (!(e.target as HTMLElement).closest('button, a, input')) reset(); });
  head.addEventListener('keydown', (e: KeyboardEvent) => {
    const step = e.shiftKey ? 64 : 16;
    const d = e.key === 'ArrowLeft' ? [-step, 0] : e.key === 'ArrowRight' ? [step, 0] : e.key === 'ArrowUp' ? [0, -step] : e.key === 'ArrowDown' ? [0, step] : null;
    if (!d || e.target !== head) return;
    e.preventDefault(); e.stopPropagation();
    const c = current();
    set({ x: c.x + d[0], y: c.y + d[1] });
    save();
  });

  const reset = () => { pos = null; apply(); save(); o.onMove?.(); };
  const win = frame.ownerDocument.defaultView ?? window;
  win.addEventListener('resize', () => { if (pos) { apply(); save(); } });
  apply();
  return { apply, reset, get pos() { return pos; } };
}

export const HUB_CSS = `
.pi-frame > .pi-menu { z-index: 2147483001; position: absolute; left: 42px; top: 50%; width: 360px; max-width: calc(100% - 16px); max-height: min(720px, calc(100% - 16px));
  display: flex; flex-direction: column; overflow: hidden; color: var(--hb-text); font-size: 13px;
  background: rgba(18,22,30,.98); border: 1px solid var(--hb-line); border-radius: 14px; box-shadow: 0 16px 48px rgba(0,0,0,.55);
  transform-origin: left center; transform: translate(-10px, -50%) scale(.97); opacity: 0; visibility: hidden; pointer-events: none;
  transition: opacity .14s var(--hb-ease-in), transform .14s var(--hb-ease-in), visibility 0s linear .14s; }
.pi-frame.pi-menu-open > .pi-menu { transform: translate(0, -50%); opacity: 1; visibility: visible; pointer-events: auto;
  transition: opacity .2s var(--hb-ease-out), transform .28s var(--hb-ease-out), visibility 0s; }
/* Colocado a mano (arrastrado o con flechas): top/left en px y el alto nunca pasa del borde de abajo. */
.pi-frame > .pi-menu.pi-menu-pos { left: var(--hub-x, 42px); top: var(--hub-y, 0px); max-height: min(720px, calc(100% - var(--hub-y, 0px) - 8px)); transform-origin: top left; transform: translate(-8px, 0) scale(.97); }
.pi-frame.pi-menu-open > .pi-menu.pi-menu-pos { transform: none; }
.pi-menu.pi-menu-dragging { transition: none !important; user-select: none; }
@media (prefers-reduced-motion: reduce) {
  .pi-frame > .pi-menu, .pi-frame.pi-menu-open > .pi-menu { transition: none; transform: translate(0, -50%); }
  .pi-frame > .pi-menu.pi-menu-pos, .pi-frame.pi-menu-open > .pi-menu.pi-menu-pos { transform: none; }
}
.pi-hub-head { cursor: grab; touch-action: none; user-select: none; flex: none; flex-wrap: nowrap; }
.pi-menu-dragging .pi-hub-head { cursor: grabbing; }
.pi-hub-head:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: -2px; border-radius: 12px 12px 0 0; }
.pi-hub-head b { white-space: nowrap; }
.pi-hub-ver { font: 11px var(--hb-mono); color: var(--hb-faint); }
.pi-us-chip { all: unset; box-sizing: border-box; cursor: default; font-size: 11px; line-height: 18px; padding: 0 8px; border-radius: 999px; border: 1px solid var(--hb-line); color: var(--hb-muted); white-space: nowrap; }
.pi-us-chip.on { color: #7be0b0; border-color: rgba(123,224,176,.4); }
button.pi-us-chip.off { cursor: pointer; color: #ffd38f; border-color: rgba(255,211,143,.45); }
button.pi-us-chip.off:hover { background: rgba(255,211,143,.1); }
button.pi-us-chip:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 1px; }
.pi-us-chip[hidden], .pi-toggle-notice[hidden], .pi-tools-wrap[hidden], .pi-menu-tools[hidden] { display: none; }
.pi-tabs { display: flex; gap: 2px; padding: 6px 8px 0; border-bottom: 1px solid var(--hb-line-soft); flex: none; }
.pi-tab { all: unset; box-sizing: border-box; cursor: pointer; padding: 7px 10px; font-size: 12.5px; color: var(--hb-muted); border-bottom: 2px solid transparent; border-radius: 6px 6px 0 0; margin-bottom: -1px; }
.pi-tab:hover { color: var(--hb-text); }
.pi-tab[aria-selected="true"] { color: var(--hb-text); border-bottom-color: var(--hb-accent); }
.pi-tab:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: -2px; }
.pi-tabpanel[hidden] { display: none; }
.pi-tools-lite .pi-menu-filters { display: none; }
.pi-hub-foot { flex: none; display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 8px 14px; border-top: 1px solid var(--hb-line-soft); font-size: 12px; }
.pi-hub-foot a, .pi-hub-foot button { all: unset; cursor: pointer; color: var(--hb-muted); text-decoration: underline; text-underline-offset: 2px; }
.pi-hub-foot a:hover, .pi-hub-foot button:hover { color: var(--hb-text); }
.pi-hub-foot a:focus-visible, .pi-hub-foot button:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 2px; border-radius: 3px; }
.pi-hub-foot .pi-grow { flex: 1; }
.pi-hubsec { border-top: 1px solid var(--hb-line-soft); }
.pi-hubsec:first-child { border-top: 0; }
.pi-hubsec-toggle { all: unset; box-sizing: border-box; width: 100%; display: flex; align-items: center; gap: 8px; padding: 9px 14px; cursor: pointer; font-weight: 600; font-size: 12.5px; }
.pi-hubsec-toggle::before { content: ""; width: 6px; height: 6px; border-right: 2px solid var(--hb-muted); border-bottom: 2px solid var(--hb-muted); transform: rotate(45deg); transition: transform .16s var(--hb-ease-out); margin: -3px 2px 0 0; }
.pi-hubsec-toggle[aria-expanded="false"]::before { transform: rotate(-45deg); margin-top: 0; }
.pi-hubsec-toggle:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: -2px; }
.pi-hubsec-toggle .pi-hubsec-n { margin-left: auto; font-weight: 400; font-size: 11px; color: var(--hb-faint); font-variant-numeric: tabular-nums; }
.pi-hubsec-body { padding: 0 6px 8px; }
.pi-hubsec-body[hidden] { display: none; }
@media (prefers-reduced-motion: reduce) { .pi-hubsec-toggle::before { transition: none; } }
.pi-kv { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; padding: 2px 8px 4px; font-size: 12px; }
.pi-kv dt { color: var(--hb-muted); } .pi-kv dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.pi-kv dd.mono { font-family: var(--hb-mono); font-size: 11px; }
.pi-state { display: inline-flex; align-items: center; gap: 6px; }
.pi-state::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--hb-faint); }
.pi-state.ok::before { background: #7be0b0; } .pi-state.bad::before { background: #ff8a8a; }
.pi-chart { display: grid; gap: 4px; padding: 4px 8px 8px; --c-in: #3987e5; --c-out: #d95926; }
.pi-chart-head { display: flex; align-items: baseline; justify-content: space-between; font-size: 12px; }
.pi-chart-peak { color: var(--hb-faint); font-size: 11px; font-variant-numeric: tabular-nums; }
.pi-legend { display: flex; gap: 12px; flex-wrap: wrap; font-size: 11.5px; color: var(--hb-muted); }
.pi-key { display: inline-flex; align-items: center; gap: 5px; }
.pi-key i { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
.pi-key.in i { background: var(--c-in); } .pi-key.out i { background: var(--c-out); }
.pi-chart-now { color: var(--hb-text); font-variant-numeric: tabular-nums; font-weight: 600; }
.pi-chart-plot { position: relative; }
.pi-chart-svg { display: block; width: 100%; height: 64px; overflow: visible; touch-action: pan-y; }
.pi-axis { stroke: var(--hb-line); stroke-width: 1; vector-effect: non-scaling-stroke; }
.pi-line { fill: none; stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; vector-effect: non-scaling-stroke; }
.pi-line.in { stroke: var(--c-in); } .pi-line.out { stroke: var(--c-out); }
.pi-area.in { fill: var(--c-in); fill-opacity: .12; } .pi-area.out { fill: var(--c-out); fill-opacity: .12; }
.pi-cursor { stroke: var(--hb-muted); stroke-width: 1; stroke-dasharray: 2 3; vector-effect: non-scaling-stroke; }
.pi-dot.in { fill: var(--c-in); } .pi-dot.out { fill: var(--c-out); }
.pi-dot { stroke: rgba(18,22,30,1); stroke-width: 2; vector-effect: non-scaling-stroke; }
.pi-chart-tip { position: absolute; top: -6px; transform: translate(-50%, -100%); white-space: nowrap; pointer-events: none; font-size: 11px; padding: 3px 7px; border-radius: 6px;
  background: var(--hb-bg-raised); border: 1px solid var(--hb-line); color: var(--hb-text); font-variant-numeric: tabular-nums; }
.pi-chart-tip[hidden] { display: none; }
.pi-chart-x { display: flex; justify-content: space-between; font-size: 10.5px; color: var(--hb-faint); }
.pi-chart-table summary { cursor: pointer; font-size: 11px; color: var(--hb-muted); }
.pi-chart-table table { width: 100%; border-collapse: collapse; font-size: 11px; font-variant-numeric: tabular-nums; margin-top: 4px; }
.pi-chart-table th, .pi-chart-table td { text-align: right; padding: 1px 4px; } .pi-chart-table th:first-child, .pi-chart-table td:first-child { text-align: left; }
.pi-chart-table th { color: var(--hb-muted); font-weight: 500; }
.pi-tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding: 2px 8px 8px; }
.pi-tile { background: var(--hb-bg-raised); border: 1px solid var(--hb-line-soft); border-radius: 9px; padding: 7px 9px; display: grid; gap: 1px; min-width: 0; }
.pi-tile b { font-size: 15px; font-variant-numeric: tabular-nums; } .pi-tile span { font-size: 10.5px; color: var(--hb-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
.pi-hub-note { padding: 2px 14px 8px; font-size: 11.5px; color: var(--hb-faint); }
.pi-open { all: unset; cursor: pointer; font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--hb-line); color: var(--hb-muted); }
.pi-open:hover { color: var(--hb-text); border-color: var(--hb-accent); }
.pi-open:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 1px; }
.pi-ping { animation: pi-ping 1.1s var(--hb-ease-out); }
@keyframes pi-ping { 0% { box-shadow: 0 0 0 0 rgba(148,170,255,.8); } 100% { box-shadow: 0 0 0 10px rgba(148,170,255,0); } }
@media (prefers-reduced-motion: reduce) { .pi-ping { animation: none; outline: 2px solid var(--hb-accent); } }
`;

/**
 * Puerta de redibujado: `changed(clave)` es verdadero solo si la clave difiere de la anterior. Cada sección calcula una
 * clave con lo que de verdad pinta; si no cambió, no se recrean sus botones (un clic nunca cae en un nodo recién
 * reemplazado, aunque lleguen ráfagas de eventos `change`).
 */
export function createViewGate() {
  let last: string | undefined;
  return {
    changed(key: string): boolean { if (key === last) return false; last = key; return true; },
    reset() { last = undefined; },
  };
}
