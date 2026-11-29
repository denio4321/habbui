// The room demo as a piece any page can mount (demo/demo.js):
//
//   import { mountRoom } from './demo/demo.js';
//   const room = mountRoom(document.querySelector('#room'), { overlays: true, logger: false });
//
// A Habbo room drawn by braindance's engine (the AIR client's RoomEngine in WebAssembly), .Denio
// walking where you click, and Habbui on top: the room inspector's labels and Studio's packet
// logger. Everything it loads resolves next to this file (engine/, data/), so it works from any
// page of the site; furni and clothes come from images.habbo.com. Nothing is downloaded until the
// container gets near the viewport, and it stops drawing while it's off screen.
import { UI_CSS, createToaster, h } from '../../../packages/sdk/src/overlay/ui';
import { HDirection } from '../../../packages/sdk/src/protocol/hdirection';
import { HPacket } from '../../../packages/sdk/src/protocol/hpacket';
import { CATEGORY, Engine } from './engine';
import { onLang, pickLang, setLang, t, type Lang } from './i18n';
import { LOGGER_CSS, Logger } from './logger';
import {
  DENIO_FIGURE, FURNI, ME, PLAN, START, WALL, dirTo, findPath, furniAt, headerLines, line, roomLines, userChange, userUpdate, walkable,
} from './room';

export interface RoomOptions {
  /** Room inspector: the id over every object and the box round the avatar. Default true. */
  overlays?: boolean;
  /** Studio's packet logger. Floats over the room's right side when the room is 760 px wide or more; below it otherwise. Default false. */
  logger?: boolean;
  /** Where the logger goes on narrow screens (default: right below the room, inside the container). */
  loggerDock?: HTMLElement;
  /** Click a tile (or use the arrow keys) and .Denio walks there. Default true. */
  interactive?: boolean;
  /** Wait until the container is near the viewport to download anything. Default true. */
  lazy?: boolean;
  /** 'es' | 'en' | 'pt'. Default: ?lang, localStorage habbui:lang, the browser's languages. */
  lang?: Lang;
  /** Fixed height in CSS px; 'auto' (default) is the room's own height at its scale. */
  height?: number | 'auto';
  /** Cap for the 'auto' height, CSS px. Default 80% of the window's height. */
  maxHeight?: number;
  /** Border, rounded corners and shadow, like the site's media. Default true. */
  frame?: boolean;
  /** Light presentation for white pages: transparent canvas (no dark fill), no border or shadow, and a loading state in dark ink. Default false. */
  light?: boolean;
  /** 'auto' (default): the logger floats over the room's right side when the room is 760 px wide or more. 'dock': always in `loggerDock` (or below the room). */
  loggerPlacement?: 'auto' | 'dock';
  /** Loading progress: `pct` 0-100 over the whole start-up; `loaded`/`total` are the engine's bytes (content-length of the WebAssembly download). */
  onProgress?: (p: { phase: string; pct: number; loaded: number; total: number }) => void;
}

export interface RoomHandle {
  /** Resolves once the room is drawn with its furni and avatar (rejects if it can't load). */
  readonly ready: Promise<void>;
  setOverlays(on: boolean): void;
  setLogger(on: boolean): void;
  setLang(lang: Lang): void;
  /** Dresses .Denio as a user of habbo.<hotel> (public API). Rejects with Error('notfound' | 'private' | …). */
  useAvatar(hotel: string, name: string): Promise<{ name: string; figure: string }>;
  resetAvatar(): void;
  /** Changes the cap of the 'auto' height (CSS px) and re-fits, for pages whose available height changes. */
  setMaxHeight(px: number): void;
  /** Starts loading now, even if the container is still far from the viewport. */
  load(): void;
  destroy(): void;
}

// MoveAvatar isn't in build 114's table (packages/studio/src/packet-names.ts): an example header,
// and the logger says so
const MOVE_AVATAR = 3320;
const STEP_MS = 500; // the server moves walkers once per 500 ms tick
const WASM_SIZE = 7_676_325;
const ENGINE = new URL('./engine/', import.meta.url);
const DATA = new URL('./data/', import.meta.url);

// pi-switch, from the module menu's CSS (packages/sdk/src/modules.ts)
const SWITCH_CSS = `
.pi-switch { appearance: none; -webkit-appearance: none; width: 34px; height: 20px; border-radius: 10px; margin: 0; cursor: pointer; flex: none;
  background: rgba(255,255,255,.16); position: relative; transition: background .2s var(--hb-ease-out); }
.pi-switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 14px; height: 14px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 3px rgba(0,0,0,.35); transition: transform .26s var(--hb-ease-out), width .14s var(--hb-ease-out); }
.pi-switch:active::after { width: 18px; }
.pi-switch:checked { background: var(--hb-accent); }
.pi-switch:checked::after { transform: translateX(14px); }
.pi-switch:checked:active::after { transform: translateX(10px); }
.pi-switch:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 2px; }
`;

// The room's own CSS. Labels and box: the SDK's DOM label (client/room.ts) and the room
// inspector's box (studio/src/modules/room-inspector.ts)
const ROOM_CSS = `
.hb-room { position: relative; background: #0a0d18; overflow: hidden; }
.hb-room [hidden], .hb-dock [hidden] { display: none !important; }
.hb-room.hb-framed { border: 1px solid #26304d; border-radius: 14px; box-shadow: 0 28px 70px -32px rgba(0,0,0,.75); }
.hb-room canvas { display: block; image-rendering: pixelated; image-rendering: crisp-edges; }
.hb-room.hb-interactive canvas { cursor: pointer; touch-action: manipulation; }
.hb-room canvas:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: -2px; }
.hb-layer { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.hb-label { position: absolute; left: 0; top: 0; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
  background: rgba(10,12,20,.96); color: #eef1f5; font: 600 11px ui-monospace, Consolas, monospace; font-variant-numeric: tabular-nums;
  line-height: normal; padding: 1px 6px; border-radius: 5px; border: 1px solid rgba(255,255,255,.14); }
.hb-label i { width: 6px; height: 6px; border-radius: 50%; background: #94aaff; }
.hb-label.hb-name { background: rgb(52,66,190); color: #fff; }
.hb-box { position: absolute; left: 0; top: 0; border: 2px solid rgba(108,140,255,.9); border-radius: 6px; box-sizing: border-box; }
.hb-room.hb-no-overlays .hb-layer { display: none; }
.hb-loading { position: absolute; inset: 0; display: grid; place-content: center; justify-items: center; gap: 10px; text-align: center;
  padding: 20px; background: #0a0d18; color: var(--hb-muted); font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; z-index: 30;
  transition: opacity .35s var(--hb-ease-out), visibility 0s linear .35s; }
.hb-loading.hb-done { opacity: 0; visibility: hidden; }
.hb-loading strong { color: var(--hb-text); font-weight: 600; font-size: 15px; }
.hb-bar { width: min(240px, 60%); height: 4px; border-radius: 4px; background: rgba(255,255,255,.1); overflow: hidden; }
.hb-bar span { display: block; height: 100%; width: 0; background: var(--hb-accent-soft); border-radius: 4px; transition: width .3s var(--hb-ease-out); }
.hb-room.hb-light { background: transparent; }
.hb-light .hb-loading { background: transparent; color: var(--hb-light-muted, #6b7385); }
.hb-light .hb-loading strong { color: var(--hb-light-ink, #161a26); }
.hb-light .hb-bar { background: var(--hb-light-line, #e6e8ef); }
.hb-light .hb-bar span { background: var(--hb-light-accent, #4b5fd6); }
.hb-light .hb-loading.hb-failed strong { color: var(--hb-light-danger, #b42318); }
.hb-light .hb-loading .pi-btn { color: var(--hb-light-ink, #161a26); border-color: var(--hb-light-line, #e6e8ef); background: transparent; }
.hb-loading.hb-failed strong { color: #b42318; }
.hb-light .hb-loading .pi-btn { color: #161a26; border-color: #e6e8ef; background: #fff; }
.hb-loading.hb-failed strong { color: var(--hb-danger); }
.hb-loading.hb-failed .hb-bar { display: none; }
.hb-room .pi-input::placeholder, .hb-dock .pi-input::placeholder { color: #a3adc8; opacity: 1; }
.hb-room .pi-check, .hb-dock .pi-check { min-height: 24px; }
.hb-room .pi-check input, .hb-dock .pi-check input { width: 16px; height: 16px; }
.hb-dock { margin-top: 14px; }
.hb-dock:empty { display: none; }
.hb-dock .pi-panel { position: relative !important; left: auto !important; top: auto !important; width: auto !important; max-width: none;
  height: auto !important; z-index: auto !important; animation: none; }
.hb-dock .pi-panel-head { cursor: default; }
.hb-dock .pi-panel-resize { display: none; }
.hb-dock .pl-list { max-height: 260px; }
@media (prefers-reduced-motion: reduce) { .hb-loading, .hb-bar span { transition: none; } }
`;

let styled = false;
const style = () => {
  if (styled) return;
  styled = true;
  document.head.append(h('style', { 'data-habbui-room': '' }, UI_CSS + LOGGER_CSS + SWITCH_CSS + ROOM_CSS));
};

// The engine's own downloads (gamedata, libraries) are counted for the progress bar. Transparent
// for everything else on the page
let pending = 0;
let fetched = 0;
const realFetch = window.fetch.bind(window);
let counting = false;
const countFetches = () => {
  if (counting) return;
  counting = true;
  window.fetch = async (...args: Parameters<typeof fetch>) => {
    pending++;
    try {
      return await realFetch(...args);
    } finally {
      pending--;
      fetched++;
    }
  };
};

let genders: Promise<Map<string, string>> | null = null;
const genderOf = async (figure: string) => {
  genders ??= (async () => {
    const map = new Map<string, string>();
    try {
      const manifest = await (await realFetch(new URL('manifest.json', DATA))).json();
      const xml = new DOMParser().parseFromString(await (await realFetch(new URL(manifest.figuredata, DATA))).text(), 'text/xml');
      for (const set of xml.querySelectorAll('settype[type="hd"] set')) map.set(set.getAttribute('id')!, set.getAttribute('gender') ?? 'U');
    } catch { /* sin figuredata: M */ }
    return map;
  })();
  const hd = /(?:^|\.)hd-(\d+)/.exec(figure)?.[1];
  return (hd && (await genders).get(hd)) === 'F' ? 'F' : 'M';
};

interface Step { t: number; packet: HPacket; at: [number, number]; final: boolean }

export function mountRoom(container: HTMLElement, options: RoomOptions = {}): RoomHandle {
  const opts = { overlays: true, logger: false, interactive: true, lazy: true, height: 'auto' as number | 'auto', frame: !options.light, light: false, loggerPlacement: 'auto' as 'auto' | 'dock', ...options };
  style();
  if (opts.lang) setLang(opts.lang);
  else setLang(pickLang());

  // ---------- DOM ----------
  const canvas = h('canvas', { role: 'img', 'aria-label': 'Habbo room' });
  const layer = h('div', { class: 'hb-layer', 'aria-hidden': 'true' });
  const loadTitle = h('strong');
  const loadStep = h('span');
  const bar = h('span');
  const loading = h('div', { class: 'hb-loading', role: 'status', 'aria-live': 'polite' }, loadTitle, loadStep, h('div', { class: 'hb-bar' }, bar));
  const stage = h('div', { class: `hb-room pi-frame${opts.frame ? ' hb-framed' : ''}${opts.light ? ' hb-light' : ''}${opts.interactive ? ' hb-interactive' : ''}` }, canvas, layer, loading);
  const dock = opts.loggerDock ?? h('div', { class: 'hb-dock pi-frame' });
  if (opts.loggerDock) dock.classList.add('hb-dock', 'pi-frame');
  container.append(stage);
  if (!opts.loggerDock) container.append(dock);
  const ctx = canvas.getContext('2d')!;
  const engine = new Engine();
  const logger = new Logger(stage, { x: 0, y: 12, width: 340 }, createToaster(stage), MOVE_AVATAR);
  const cleanups: (() => void)[] = [() => stage.remove(), () => logger.panel.root.remove()];

  // ---------- carga ----------
  let phase: 'idle' | 'engine' | 'data' | 'libs' | 'ready' | 'failed' = 'idle';
  let wasmLoaded = 0;
  let wasmTotal = WASM_SIZE;
  let resolveReady!: () => void, rejectReady!: (e: unknown) => void;
  const ready = new Promise<void>((res, rej) => { resolveReady = res; rejectReady = rej; });
  ready.catch(() => {});
  const showStep = () => {
    if (phase === 'failed') return;
    loadTitle.textContent = t('loading.title');
    canvas.setAttribute('aria-label', t('room.label'));
    if (phase === 'ready') { opts.onProgress?.({ phase, pct: 100, loaded: wasmLoaded, total: wasmTotal }); return; }
    loadStep.textContent = phase === 'idle' ? '' : t(`loading.${phase}`);
    const engineShare = Math.min(1, wasmLoaded / wasmTotal) * 0.6;
    const rest = phase === 'idle' || phase === 'engine' ? 0 : phase === 'data' ? 0.1 : 0.15 + 0.25 * (fetched / Math.max(1, fetched + pending));
    const pct = Math.round((engineShare + rest) * 100);
    bar.style.width = `${pct}%`;
    opts.onProgress?.({ phase, pct, loaded: wasmLoaded, total: wasmTotal });
  };
  const fail = (err: unknown) => {
    console.error('[habbui demo]', err);
    phase = 'failed';
    loading.classList.add('hb-failed');
    loading.classList.remove('hb-done');
    loadTitle.textContent = t('loading.failed');
    loadStep.textContent = err instanceof Error ? err.message : String(err);
    loading.append(h('button', { class: 'pi-btn pi-btn-ghost', type: 'button', onclick: () => location.reload() }, t('loading.retry')));
    rejectReady(err);
  };
  cleanups.push(onLang(showStep));

  async function fetchWasm(url: URL): Promise<ArrayBuffer> {
    const r = await realFetch(url);
    if (!r.ok || !r.body) throw new Error(`${url.pathname}: HTTP ${r.status}`);
    const len = Number(r.headers.get('content-length'));
    if (len > 0) wasmTotal = len;
    const reader = r.body.getReader();
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      wasmLoaded += value.length;
      showStep();
    }
    const out = new Uint8Array(wasmLoaded);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out.buffer;
  }

  // ---------- tamaño ----------
  let k = 1; // device pixels per engine pixel: a whole number, so the room's pixels stay square
  let dpr = 1;
  let reserve = 0; // CSS px kept free at the right for the floating logger
  let roomSize: [number, number] = [368, 307]; // floor and walls in engine px, measured once drawn
  let wide: boolean | null = null;
  let loggerOn = opts.logger;

  function fit() {
    dpr = window.devicePixelRatio || 1;
    const cssW = stage.clientWidth;
    if (!cssW) return;
    const nowWide = cssW >= 760 && opts.loggerPlacement !== 'dock';
    logger.panel.root.hidden = !loggerOn;
    if (nowWide !== wide) {
      wide = nowWide;
      (wide ? stage : dock).append(logger.panel.root);
    }
    const floating = wide && loggerOn;
    reserve = floating ? 340 + 24 : 0;
    const [rw, rh] = [roomSize[0] + 4, roomSize[1] + 24];
    const fixed = typeof opts.height === 'number' ? opts.height : 0;
    const maxH = fixed || opts.maxHeight || Math.max(300, window.innerHeight * 0.8);
    k = Math.max(1, Math.floor(((cssW - reserve) * dpr) / rw));
    while (k > 1 && (rh * k) / dpr > maxH) k--;
    const cssH = fixed || Math.max(Math.round((rh * k) / dpr), floating ? 420 : 0);
    const bw = Math.round(cssW * dpr), bh = Math.round(cssH * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    engine.resize(Math.ceil(bw / k), Math.ceil(bh / k));
    if (floating) {
      logger.panel.resize(340, cssH - 24);
      logger.panel.moveTo(cssW - 340 - 12, 12);
    }
  }
  const ro = new ResizeObserver(() => fit());
  ro.observe(stage);
  cleanups.push(() => ro.disconnect());

  // Keeps the room centred in the space left of the logger (the engine moves it by its screen offset)
  function centre() {
    const b = engine.roomBounds();
    const o = engine.screenOffset();
    if (!b || !o) return;
    if (Math.abs(b[2] - roomSize[0]) > 1 || Math.abs(b[3] - roomSize[1]) > 1) {
      roomSize = [b[2], b[3]];
      fit();
    }
    const cx = ((canvas.width / dpr - reserve) / 2) * (dpr / k);
    const dx = Math.round(cx - (b[0] + b[2] / 2));
    const dy = Math.round(engine.size[1] / 2 - (b[1] + b[3] / 2));
    if (dx || dy) engine.setScreenOffset(o[0] + dx, o[1] + dy);
  }

  // Screen ↔ tile, with the room engine's geometry at scale 64: tile (x, y) at height z has its
  // top corner at origin + ((x − y) · 32, (x + y) · 16 − z · 32) and is a 64 × 32 diamond. The
  // origin is where the engine puts tile (0, 0): a fixed distance from the corner of the room's
  // bounds for this floor plan (ORIGIN, below). All tiles of this plan are at height 0, but the
  // math takes each tile's height from the plan, both ways
  const origin = (): [number, number] | null => {
    const b = engine.roomBounds();
    return b ? [b[0] + ORIGIN[0], b[1] + ORIGIN[1]] : null;
  };
  // The floor tile whose diamond holds the point, the frontmost if several (heights)
  const tileAt = (ex: number, ey: number): [number, number] | null => {
    const o = origin();
    if (!o) return null;
    let best: [number, number] | null = null;
    for (let y = 0; y < PLAN.length; y++)
      for (let x = 0; x < PLAN[y].length; x++) {
        if (!onFloor(x, y)) continue;
        const cx = o[0] + (x - y) * 32, cy = o[1] + (x + y) * 16 - tileZ(x, y) * 32 + 16;
        if (Math.abs(ex - cx) / 32 + Math.abs(ey - cy) / 16 <= 1 && (!best || x + y > best[0] + best[1])) best = [x, y];
      }
    return best;
  };

  // ---------- .Denio ----------
  let queue: Step[] = [];
  let here: [number, number] = [START[0], START[1]];
  let lastStepAt = 0;
  let walking = false;
  let myName = ME.name;

  function walkTo(tx: number, ty: number) {
    const now = Date.now();
    // What the client sends: MoveAvatar with the tile
    logger.log(HDirection.TOSERVER, 'MoveAvatar', new HPacket(MOVE_AVATAR).appendInt(tx).appendInt(ty), 'ii');
    // The server answers on its next tick, from the tile he's stepping onto
    const from: [number, number] = walking && queue.length ? queue[0].at : here;
    const path = findPath(from[0], from[1], tx, ty);
    if (!path || !path.length) return;
    const start = walking ? Math.max(now, lastStepAt + STEP_MS) : now + 120;
    const steps: Step[] = [];
    let prev = from;
    let dir = 4;
    path.forEach(([x, y], i) => {
      dir = dirTo(x - prev[0], y - prev[1]);
      steps.push({ t: start + i * STEP_MS, packet: userUpdate(prev[0], prev[1], 0, dir, [`mv ${x},${y},0.0`]), at: [x, y], final: false });
      prev = [x, y];
    });
    const seat = furniAt(tx, ty);
    const end = seat?.sit !== undefined ? userUpdate(tx, ty, 0, seat.dir, [`sit ${seat.sit.toFixed(1)} 1`]) : userUpdate(tx, ty, 0, dir);
    steps.push({ t: start + path.length * STEP_MS, packet: end, at: [tx, ty], final: true });
    queue = steps;
    walking = true;
  }

  function runQueue(now: number) {
    while (queue.length && queue[0].t <= now) {
      const s = queue.shift()!;
      engine.addLines(line(now, s.packet));
      logger.log(HDirection.TOCLIENT, 'UserUpdate', s.packet, 'iiiiSiiiS');
      lastStepAt = now;
      here = s.at;
      if (s.final) walking = false;
    }
  }

  // A tile of the heightmap: inside the model and not 'x'
  const onFloor = (x: number, y: number) => y >= 0 && y < PLAN.length && x >= 0 && x < PLAN[y].length && /[0-9a-w]/i.test(PLAN[y][x]);
  const tileZ = (x: number, y: number) => parseInt(PLAN[y][x], 36);
  const canGo = (x: number, y: number) => walkable(x, y) || furniAt(x, y)?.sit !== undefined;
  const toEngine = (e: PointerEvent): [number, number] => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * dpr) / k, ((e.clientY - r.top) * dpr) / k];
  };
  if (opts.interactive) {
    let down: [number, number] | null = null;
    canvas.tabIndex = 0;
    canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 8 || phase !== 'ready') return;
      down = null;
      const tile = tileAt(...toEngine(e));
      if (tile && canGo(tile[0], tile[1])) walkTo(tile[0], tile[1]);
    });
    // The client's tile cursor follows the mouse, but only over the floor: anywhere else (no tile,
    // outside the model) the engine is told the pointer is off the canvas, so nothing is lit
    const OFF: [number, number] = [-10000, -10000];
    canvas.addEventListener('pointermove', (e) => {
      const p = toEngine(e);
      const tile = tileAt(...p);
      hoverTile = e.pointerType === 'mouse' ? tile : null;
      if (e.pointerType === 'mouse') engine.mouse('mouseMove', ...(tile ? p : OFF), false);
    });
    canvas.addEventListener('pointerleave', () => { hoverTile = null; engine.mouse('mouseMove', ...OFF, false); });
    canvas.addEventListener('keydown', (e) => {
      const d = ({ ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as Record<string, [number, number]>)[e.key];
      if (!d || phase !== 'ready') return;
      e.preventDefault();
      const from = walking && queue.length ? queue[queue.length - 1].at : here;
      if (canGo(from[0] + d[0], from[1] + d[1])) walkTo(from[0] + d[0], from[1] + d[1]);
    });
  }

  // The hover tile, drawn like the client's tile cursor: a thin light outline on the tile's four
  // edges, in the room's own pixels (2:1 steps), at the tile's height
  let hoverTile: [number, number] | null = null;
  function drawCursor() {
    const o = origin();
    if (!hoverTile || !o || phase !== 'ready') return;
    const [x, y] = hoverTile;
    const cx = Math.round(o[0] + (x - y) * 32), top = Math.round(o[1] + (x + y) * 16 - tileZ(x, y) * 32);
    ctx.save();
    ctx.fillStyle = 'rgba(255,255,255,.7)';
    for (let d = 0; d < 16; d++) {
      const w = 2 * d;
      for (const [px, py] of [[cx - w - 2, top + d], [cx + w, top + d], [cx - w - 2, top + 31 - d], [cx + w, top + 31 - d]]) ctx.fillRect(px * k, py * k, 2 * k, k);
    }
    ctx.restore();
  }

  // ---------- Room inspector ----------
  const labels = new Map<string, HTMLElement>();
  const label = (key: string, text: string, cls = '', dot = false) => {
    let el = labels.get(key);
    if (!el) {
      el = h('span', { class: `hb-label ${cls}` }, dot ? h('i') : null, text);
      layer.append(el);
      labels.set(key, el);
    } else if (el.lastChild?.nodeValue !== text) el.lastChild!.nodeValue = text;
    return el;
  };
  const box = h('div', { class: 'hb-box' });
  layer.append(box);
  const place = (el: HTMLElement, cx: number, bottom: number) => {
    const w = el.offsetWidth, hh = el.offsetHeight;
    el.style.transform = `translate(${Math.round(cx - w / 2)}px, ${Math.round(bottom - hh)}px)`;
    return bottom - hh;
  };
  // Labels go where the room inspector puts them, over each object; one that would cover another
  // (the avatar's first) moves up until it's clear
  type Rect = [number, number, number, number];
  const overlaps = (a: Rect, b: Rect) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
  const put = (el: HTMLElement, cx: number, bottom: number, taken: Rect[]) => {
    const w = el.offsetWidth, hh = el.offsetHeight;
    const r: Rect = [Math.round(cx - w / 2), Math.round(bottom - hh), w, hh];
    for (let n = 0; n < 12; n++) {
      const hit = taken.find((o) => overlaps(r, o));
      if (!hit) break;
      r[1] = hit[1] - hh - 2;
    }
    el.style.transform = `translate(${r[0]}px, ${r[1]}px)`;
    taken.push(r);
    return r;
  };
  function drawLabels() {
    if (!opts.overlays) return;
    const s = k / dpr;
    const taken: Rect[] = [];
    const b = engine.solidBox(ME.index, CATEGORY.unit);
    const idEl = label('u', String(ME.index), '', true);
    const nameEl = label('n', myName, 'hb-name');
    box.hidden = idEl.hidden = nameEl.hidden = !b;
    if (b) {
      // The inspector's box, hugging the figure with 3 px to spare
      const [x, y, x1, y1] = [b[0] * s - 3, b[1] * s - 3, b[2] * s + 3, b[3] * s + 3];
      box.style.width = `${Math.round(x1 - x)}px`;
      box.style.height = `${Math.round(y1 - y)}px`;
      box.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      taken.push([x, y, x1 - x, y1 - y]);
      const id = put(idEl, (x + x1) / 2, y - 4, taken);
      put(nameEl, (x + x1) / 2, id[1] - 3, taken);
    }
    const objects: [string, number, number][] = [
      ...FURNI.map((f) => [`f${f.id}`, f.id, CATEGORY.furni] as [string, number, number]),
      ...WALL.map((w) => [`w${w.id}`, w.id, CATEGORY.wall] as [string, number, number]),
    ];
    for (const [key, id, category] of objects) {
      const o = engine.objectBounds(id, category);
      const el = label(key, String(id));
      el.hidden = !o;
      if (o) put(el, (o[0] + o[2] / 2) * s, o[1] * s - 4, taken);
    }
  }

  // ---------- bucle (solo mientras se ve) ----------
  let calm = 0;
  let readyAt = 0;
  let visible = false;
  let raf = 0;
  function frame() {
    raf = 0;
    const now = Date.now();
    runQueue(now);
    engine.update(now);
    centre();
    engine.draw(ctx, k, opts.light ? null : '#0a0d18');
    drawCursor();
    if (phase === 'libs') {
      // Ready once nothing is downloading and every object has been drawn (animations keep adding bitmaps)
      const drawn = !!engine.objectBounds(ME.index, CATEGORY.unit) && FURNI.every((f) => engine.objectBounds(f.id, CATEGORY.furni)) && WALL.every((w) => engine.objectBounds(w.id, CATEGORY.wall));
      calm = pending === 0 && drawn ? calm + 1 : 0;
      readyAt ||= performance.now();
      if (calm > 20 || performance.now() - readyAt > 15000) {
        phase = 'ready';
        loading.classList.add('hb-done');
        resolveReady();
      }
      showStep();
    }
    drawLabels();
    if (visible) raf = requestAnimationFrame(frame);
  }
  const resume = () => { if (!raf && visible && (phase === 'libs' || phase === 'ready')) raf = requestAnimationFrame(frame); };

  // ---------- arranque ----------
  let started = false;
  async function start() {
    if (started) return;
    started = true;
    countFetches();
    if (typeof WebAssembly !== 'object') throw new Error(t('loading.nowasm'));
    phase = 'engine';
    showStep();
    const wasm = await fetchWasm(new URL('braindance_engine_bg.wasm', ENGINE));
    phase = 'data';
    showStep();
    const open = (cache: boolean) => engine.open({ engineUrl: ENGINE.href, wasm: wasm.slice(0), gamedataUrl: DATA.href, localIncludeUrl: new URL('local_include/', DATA).href, hotel: 'es', cache });
    // The renderer keeps its downloads in IndexedDB; if the database can't be opened (blocked by
    // another tab, private mode quirks) it goes on without it rather than waiting forever
    const timeout = new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 12000));
    if ((await Promise.race([open(true), timeout])) === 'timeout') await open(false);
    fit();
    const t0 = Date.now();
    engine.addLines([...headerLines(t0), ...roomLines(t0, DENIO_FIGURE, 'M')].join('\n'));
    phase = 'libs';
    resume();
  }
  const load = () => { start().catch(fail); };
  // For tests (?debug): where a tile's centre is on the page, in client px
  if (new URLSearchParams(location.search).has('debug')) {
    (window as unknown as Record<string, unknown>).__hbRoom = {
      tileAt,
      centre(x: number, y: number) {
        const o = origin()!, r = canvas.getBoundingClientRect();
        return [r.left + ((o[0] + (x - y) * 32) * k) / dpr, r.top + ((o[1] + (x + y) * 16 + 16) * k) / dpr];
      },
    };
  }

  const io = new IntersectionObserver((entries) => {
    const near = entries.some((e) => e.isIntersecting);
    visible = near;
    if (near) { load(); resume(); }
  }, { rootMargin: '300px 0px' });
  io.observe(stage);
  cleanups.push(() => io.disconnect());
  if (!opts.lazy) load();

  stage.classList.toggle('hb-no-overlays', !opts.overlays);
  fit();
  showStep();

  const dress = async (figure: string, name: string) => {
    engine.addLines(line(Date.now(), userChange(figure, await genderOf(figure))));
    myName = name;
  };

  return {
    ready,
    setOverlays(on) { opts.overlays = on; stage.classList.toggle('hb-no-overlays', !on); },
    setLogger(on) { loggerOn = on; fit(); },
    setLang(lang) { setLang(lang); },
    async useAvatar(hotel, name) {
      await ready;
      const r = await realFetch(`https://www.habbo.${hotel}/api/public/users?name=${encodeURIComponent(name)}`);
      if (r.status === 404) throw new Error('notfound');
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const user = await r.json();
      if (!user?.figureString) throw new Error(user?.profileVisible === false ? 'private' : 'notfound');
      const found = { name: String(user.name ?? name), figure: String(user.figureString) };
      await dress(found.figure, found.name);
      return found;
    },
    resetAvatar() { void dress(DENIO_FIGURE, ME.name); },
    setMaxHeight(px) { opts.maxHeight = px; fit(); },
    load,
    destroy() {
      visible = false;
      if (raf) cancelAnimationFrame(raf);
      cleanups.forEach((f) => f());
      engine.close();
    },
  };
}

// Where tile (0, 0)'s top corner is, from the top-left corner of the room's bounds (engine px):
// measured on the engine's drawing of this floor plan (the floor's left, right and front corners)
const ORIGIN: [number, number] = [168, 89.5];
