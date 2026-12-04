// Entorno falso del cliente para probar el módulo entero (Pixi, ratón, panel) sin navegador. Lo usan las pruebas y el banco de medidas.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import vm from 'node:vm';

/** Worker falso: ejecuta el texto del Worker en un contexto de vm; lo mueve la prueba (tick) en vez de un hilo. */
export class FakeWorker {
  constructor(src, clockNow = () => globalThis.performance.now()) {
    this.out = []; this.terminated = false; this.onmessage = null; this.onerror = null;
    const self = { postMessage: (m) => { this.out.push(m); }, onmessage: null, close: () => { this.closed = true; } };
    this.self = self;
    this.ctx = vm.createContext({ self, performance: { now: clockNow }, console, setTimeout: () => 0, clearTimeout() {} });
    vm.runInContext(src, this.ctx);
  }
  postMessage(m) { if (!this.terminated) this.self.onmessage({ data: m }); }
  terminate() { this.terminated = true; }
  /** Un ciclo del bucle del Worker y entrega de lo que haya publicado. */
  tick() { if (this.terminated) return; this.self.__tick?.(); this.pump(); }
  pump() { const o = this.out.splice(0); for (const m of o) this.onmessage?.({ data: m }); }
}

export function setup(opts = {}) {
  const source = readFileSync(opts.src ?? process.env.FLUIDOS_SRC ?? fileURLToPath(new URL('./fluidos.js', import.meta.url)), 'utf8');
  const workers = [], revoked = [];
  if (opts.worker) {
    globalThis.Blob = class { constructor(parts) { this.src = parts.join(''); } };
    URL.createObjectURL = (b) => ({ src: b.src });
    URL.revokeObjectURL = (u) => { revoked.push(u); };
    globalThis.Worker = class { constructor(u) { const w = new FakeWorker(u.src); workers.push(w); return w; } };
  } else { delete globalThis.Worker; }
  let def = null;
  new Function('Habbui', 'module', 'exports', `"use strict";\n${source}`)({ modules: { register: (d) => { def = d; } }, HDirection: { TOCLIENT: 0 } }, { exports: {} }, {});

  const stats = { renders: [], uploads: 0, boundsReads: 0 };
  class El { constructor(t) { this.tag = t; this.children = []; this.style = {}; this.classList = { add() {}, toggle() {} }; this.ownerDocument = doc; }
    append(...c) { this.children.push(...c); } remove() {} setAttribute() {} addEventListener() {} removeEventListener() {}
    getContext() { return { createImageData: (w, h) => { this.img = { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; return this.img; }, putImageData() {} }; } }
  const doc = { createElement: (t) => new El(t) };
  globalThis.document = doc;
  class Node_ { constructor() { this.children = []; this.parent = null; this.visible = true; this.zIndex = 0; this.alpha = 1; this.blendMode = 'normal'; this.scale = { set() {} }; this.position = { set: (x, y) => { this.px = x; this.py = y; } }; }
    addChild(c) { c.parent = this; this.children.push(c); } addChildAt(c, i) { c.parent = this; this.children.splice(i, 0, c); }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parent = null; } destroy() { this.destroyed = true; } }
  class Container extends Node_ {}
  class Gfx extends Node_ { clear() { return this; } poly() { return this; } rect() { return this; } fill() { return this; } stroke() { return this; } moveTo() { return this; } circle() { return this; } lineTo() { return this; } closePath() { return this; } }
  class Tex { constructor() { this.source = { update() { stats.uploads++; }, resize: (w, h) => { this.source.w = w; this.source.h = h; } }; } static from(cv) { const t = new Tex(); t.cv = cv; return t; } destroy() { this.destroyed = true; } }
  class Spr extends Node_ { constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; } setFromMatrix(m) { this.m = { ...m }; } }
  const Mat = class { constructor() { this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.tx = 0; this.ty = 0; } };

  // sprites del cliente: cualquier escritura queda registrada
  const writes = [];
  const client = (name, props) => new Proxy({ ...props }, { set(o, k, v) { writes.push(`${name}.${String(k)}`); o[k] = v; return true; } });

  const g = { ox: 300, oy: 50, s: 1 }, W = 6, H = 5;
  const floorNodes = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const vx = g.ox + (x - y) * 32, vy = g.oy + (x + y) * 16;
    floorNodes.push(client('suelo', { destroyed: false, parent: {}, visible: true, anchor: { x: 0, y: 0 }, worldTransform: { a: 1, b: 0, c: 0, d: 1, tx: vx - 32, ty: vy }, getBounds: () => ({ x: vx - 32, y: vy, width: 64, height: 32 }), texture: new Tex() }));
  }
  const foot = { x: g.ox + (3 - 4) * 32, y: g.oy + (3 + 4) * 16 };                       // pie de un mueble en la baldosa (3, 3)
  const piece = (name, bounds, extra = {}) => client(name, { destroyed: false, parent: {}, visible: true, alpha: 1, tint: 0xffffff, blendMode: 'normal', anchor: { x: 0, y: 0 }, texture: new Tex(), worldTransform: { a: 1, b: 0, c: 0, d: 1, tx: bounds.x, ty: bounds.y }, getBounds: () => bounds, ...extra });
  const tvA = piece('tvA', { x: foot.x - 30, y: foot.y - 20, width: 60, height: 22 }), tvB = piece('tvB', { x: foot.x - 30, y: foot.y - 70, width: 60, height: 52 });
  const wall = piece('cuadro', { x: 300, y: 30, width: 20, height: 20 });
  const recycled = piece('reciclado', { x: foot.x + 40, y: foot.y - 30, width: 30, height: 30 });
  let recycledId = 'a1';
  const sprites = () => [
    ...floorNodes.map((n, i) => ({ tag: `plane.floor@${i}`, identifier: 'suelo', pixi: n, bounds: { x: 0, y: 0, width: 0, height: 0 } })),
    { tag: '', identifier: 'tv', pixi: tvA, get bounds() { stats.boundsReads++; return tvA.getBounds(); } },
    { tag: '', identifier: 'tv', pixi: tvB, get bounds() { stats.boundsReads++; return tvB.getBounds(); } },
    { tag: '', identifier: 'pared', pixi: wall, get bounds() { stats.boundsReads++; return wall.getBounds(); } },
    { tag: '', identifier: recycledId, pixi: recycled, get bounds() { stats.boundsReads++; return recycled.getBounds(); } },
  ];
  const layer = new Container(); layer.worldTransform = new Mat(); layer.toLocal = (p) => ({ x: p.x, y: p.y });
  let panelBody = null, frameCb, pk; const L = {}; const cleanups = [];
  const WIN = { addEventListener(t, f) { (L[t] ??= new Set()).add(f); }, removeEventListener(t, f) { L[t]?.delete(f); } };
  const CANVAS = { ownerDocument: { defaultView: WIN } };
  const fire = (t, e) => { for (const f of [...(L[t] ?? [])]) f({ type: t, stopImmediatePropagation() {}, stopPropagation() {}, cancelable: true, preventDefault() {}, ...e }); };
  const renderer = {
    generateTexture: () => new Tex(),
    render: (o) => { stats.renders.push({ target: o.target, container: o.container, kids: o.container.children.filter((c) => c.visible !== false).map((c) => ({ z: c.zIndex, blend: c.blendMode, tex: c.texture })) }); },
  };
  const room = {
    target: { canvas: CANVAS, renderer, classes: () => ({ graphics: Gfx, container: Container, sprite: Spr }), beforeRender: (cb) => { frameCb = cb; return () => {}; }, fromClient: (p) => p },
    _pixiLayer: () => layer, sprites, object: () => undefined, objects: () => [], pixiOf: () => null, mainScene: () => null,
  };
  const drags = [], storageSets = [];
  const ctx = { ext: { interceptAll: (d, f) => { pk = f; } }, room: { raw: room, ...(opts.drag ? { drag: (node, o) => { const d = { node, opts: o, enabled: true, active: false, dragging: false, destroyed: false, hits: () => !!opts.dragHits, destroy() { d.destroyed = true; } }; drags.push(d); return d; } } : {}) },
    ui: { h: (tag, props, ...ch) => { const e = new El(tag); e.props = props; if (props && 'checked' in props) e.checked = props.checked; e.children.push(...ch); return e; }, raw: { dom: { frame: new El('frame') } }, panel: () => { panelBody = new El('b'); return { root: new El('r'), body: panelBody }; }, toast() {} },
    storage: { get: (k, f) => (opts.storage && k in opts.storage ? opts.storage[k] : f), set: (k, v) => { storageSets.push([k, v]); } }, log() {}, onCleanup: (f) => cleanups.push(f) };
  floorNodes[0].texture = new Tex();
  writes.length = 0;                                                  // lo anterior es preparación de la prueba
  def.setup(ctx);
  const w = { i: (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); return [...b]; }, s: (v) => { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v); return [...b]; } };
  const body = [...w.i(W), ...w.i(W * H), ...Array.from({ length: W * H }).flatMap(() => w.s(0))];
  const b = new Uint8Array(6 + body.length); const dv = new DataView(b.buffer); dv.setInt32(0, 2 + body.length); dv.setInt16(4, 1234); b.set(body, 6);
  pk({ getPacket: () => ({ toBytes: () => b, headerId: () => 1234 }) });
  let now = 5000;
  let slowMs = 0;                                                       // para simular máquinas lentas: cada lectura del reloj avanza
  const t0r = Number(process.hrtime.bigint()) / 1e6;                    // con opts.realClock el reloj suma el tiempo real (para medir costes)
  Object.defineProperty(globalThis, 'performance', { value: { now: () => { if (slowMs) now += slowMs; return now + (opts.realClock ? Number(process.hrtime.bigint()) / 1e6 - t0r : 0); } }, configurable: true });
  let frames = 0;
  let mainMs = 0, workerMs = 0;                                       // ms reales del hilo principal (módulo) y del Worker falso (aparte)
  const hr = () => Number(process.hrtime.bigint()) / 1e6;
  const frame = (n = 1) => { for (let i = 0; i < n; i++) { now += 16.7; frames++; const a = hr(); for (const w of workers) w.tick(); const b = hr(); frameCb(); mainMs += hr() - b; workerMs += b - a; } };
  const click = (text) => { const find = (n) => { if (!n || typeof n === 'string') return null; if (n.children?.includes?.(text) && n.props?.onclick) return n; for (const c of n.children ?? []) { const r = find(c); if (r) return r; } return null; }; const b = find(panelBody); if (!b) throw new Error(`no hay botón ${text}`); b.props.onclick(); };
  const diag = () => { const f = (n) => { if (!n || typeof n === 'string') return null; if (n.props?.class === 'fl-diag') return n; for (const c of n.children ?? []) { const r = f(c); if (r) return r; } return null; }; return f(panelBody)?.textContent ?? ''; };
  const toggle = (id) => { const find = (n) => { if (!n || typeof n === 'string') return null; if (n.props?.id === id) return n; for (const c of n.children ?? []) { const r = find(c); if (r) return r; } return null; }; const e = find(panelBody); if (!e) throw new Error(`no hay casilla ${id}`); e.checked = !e.checked; e.props.onchange(); };
  return { panelBody: () => panelBody, drags, storageSets, toggle, workers, ms: () => ({ main: mainMs, worker: workerMs }), revoked, frameCount: () => frames, diag, setSlow: (ms) => { slowMs = ms; }, click, waterScene: () => layer.children[0]?.children, stats, writes, fire, frame, cleanups, layer, CANVAS, g, recycledSet: (id) => { recycledId = id; }, tvA, tvB, wall, recycled, floorNodes, setNow: (v) => { now = v; }, now: () => now };
}

