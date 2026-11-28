// node --test examples/modules/fluidos.render.test.mjs
// Prueba de humo del módulo entero con un Pixi falso: agua de verdad (partículas), borradores 'erase' y, sobre todo,
// que NUNCA se escribe nada en los sprites del cliente (ni alpha, ni visible, ni transformación, ni textura).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(fileURLToPath(new URL('./fluidos.js', import.meta.url)), 'utf8');

function setup() {
  let def = null;
  new Function('Habbui', 'module', 'exports', `"use strict";\n${source}`)({ modules: { register: (d) => { def = d; } }, HDirection: { TOCLIENT: 0 } }, { exports: {} }, {});

  const stats = { renders: [], uploads: 0 };
  class El { constructor(t) { this.tag = t; this.children = []; this.style = {}; this.classList = { add() {}, toggle() {} }; this.ownerDocument = doc; }
    append(...c) { this.children.push(...c); } remove() {} setAttribute() {} addEventListener() {} removeEventListener() {}
    getContext() { return { createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData() {} }; } }
  const doc = { createElement: (t) => new El(t) };
  globalThis.document = doc;
  class Node_ { constructor() { this.children = []; this.parent = null; this.visible = true; this.zIndex = 0; this.alpha = 1; this.blendMode = 'normal'; this.scale = { set() {} }; this.position = { set: (x, y) => { this.px = x; this.py = y; } }; }
    addChild(c) { c.parent = this; this.children.push(c); } addChildAt(c, i) { c.parent = this; this.children.splice(i, 0, c); }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parent = null; } destroy() { this.destroyed = true; } }
  class Container extends Node_ {}
  class Gfx extends Node_ { clear() { return this; } poly() { return this; } rect() { return this; } fill() { return this; } stroke() { return this; } moveTo() { return this; } lineTo() { return this; } closePath() { return this; } }
  class Tex { constructor() { this.source = { update() { stats.uploads++; }, resize: (w, h) => { this.source.w = w; this.source.h = h; } }; } static from() { return new Tex(); } destroy() { this.destroyed = true; } }
  class Spr extends Node_ { constructor(tex) { super(); this.texture = tex; this.anchor = { x: 0, y: 0, set(x, y) { this.x = x; this.y = y; } }; } setFromMatrix(m) { this.m = { ...m }; } }
  const Mat = class { constructor() { this.a = 1; this.b = 0; this.c = 0; this.d = 1; this.tx = 0; this.ty = 0; } };

  // sprites del cliente: cualquier escritura queda registrada
  const writes = [];
  const client = (name, props) => new Proxy({ ...props }, { set(o, k, v) { writes.push(`${name}.${String(k)}`); o[k] = v; return true; } });

  const g = { ox: 300, oy: 50, s: 1 }, W = 6, H = 5;
  const floorNodes = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const vx = g.ox + (x - y) * 32, vy = g.oy + (x + y) * 16;
    floorNodes.push(client('suelo', { destroyed: false, parent: {}, visible: true, getBounds: () => ({ x: vx - 32, y: vy, width: 64, height: 32 }), texture: new Tex() }));
  }
  const foot = { x: g.ox + (3 - 4) * 32, y: g.oy + (3 + 4) * 16 };                       // pie de un mueble en la baldosa (3, 3)
  const piece = (name, bounds, extra = {}) => client(name, { destroyed: false, parent: {}, visible: true, alpha: 1, tint: 0xffffff, blendMode: 'normal', anchor: { x: 0, y: 0 }, texture: new Tex(), worldTransform: { a: 1, b: 0, c: 0, d: 1, tx: bounds.x, ty: bounds.y }, getBounds: () => bounds, ...extra });
  const tvA = piece('tvA', { x: foot.x - 30, y: foot.y - 20, width: 60, height: 22 }), tvB = piece('tvB', { x: foot.x - 30, y: foot.y - 70, width: 60, height: 52 });
  const wall = piece('cuadro', { x: 300, y: 30, width: 20, height: 20 });
  const recycled = piece('reciclado', { x: foot.x + 40, y: foot.y - 30, width: 30, height: 30 });
  let recycledId = 'a1';
  const sprites = () => [
    ...floorNodes.map((n, i) => ({ tag: `plane.floor@${i}`, identifier: 'suelo', pixi: n, bounds: { x: 0, y: 0, width: 0, height: 0 } })),
    { tag: '', identifier: 'tv', pixi: tvA, get bounds() { return tvA.getBounds(); } },
    { tag: '', identifier: 'tv', pixi: tvB, get bounds() { return tvB.getBounds(); } },
    { tag: '', identifier: 'pared', pixi: wall, get bounds() { return wall.getBounds(); } },
    { tag: '', identifier: recycledId, pixi: recycled, get bounds() { return recycled.getBounds(); } },
  ];
  const layer = new Container(); layer.worldTransform = new Mat(); layer.toLocal = (p) => ({ x: p.x, y: p.y });
  let frameCb, pk; const L = {}; const cleanups = [];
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
  const ctx = { ext: { interceptAll: (d, f) => { pk = f; } }, room: { raw: room },
    ui: { h: (tag, props, ...ch) => { const e = new El(tag); e.children.push(...ch); return e; }, raw: { dom: { frame: new El('frame') } }, panel: () => ({ root: new El('r'), body: new El('b') }), toast() {} },
    storage: { get: (k, f) => f, set() {} }, log() {}, onCleanup: (f) => cleanups.push(f) };
  floorNodes[0].texture = new Tex();
  writes.length = 0;                                                  // lo anterior es preparación de la prueba
  def.setup(ctx);
  const w = { i: (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v); return [...b]; }, s: (v) => { const b = new Uint8Array(2); new DataView(b.buffer).setInt16(0, v); return [...b]; } };
  const body = [...w.i(W), ...w.i(W * H), ...Array.from({ length: W * H }).flatMap(() => w.s(0))];
  const b = new Uint8Array(6 + body.length); const dv = new DataView(b.buffer); dv.setInt32(0, 2 + body.length); dv.setInt16(4, 1234); b.set(body, 6);
  pk({ getPacket: () => ({ toBytes: () => b, headerId: () => 1234 }) });
  let now = 5000;
  Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true });
  const frame = (n = 1) => { for (let i = 0; i < n; i++) { now += 16.7; frameCb(); } };
  return { stats, writes, fire, frame, cleanups, layer, CANVAS, g, recycledSet: (id) => { recycledId = id; }, tvA, tvB, wall, recycled, floorNodes, setNow: (t) => { now = t; } };
}

test('el módulo entero: agua, borradores por borrado y NINGUNA escritura en los sprites del cliente', () => {
  const t = setup();
  t.frame(2);
  // verter con un pointerdown con shiftKey y sin keydown de Mayús
  const px = t.g.ox, py = t.g.oy + 5 * 16;
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, clientX: px, clientY: py });
  t.frame(400);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, clientX: px, clientY: py });
  t.frame(150);
  assert.ok(t.stats.uploads > 20, 'las bandas de agua se suben a textura');
  assert.ok(t.stats.renders.length > 100, `la escena de agua se renderiza a la textura cada fotograma (${t.stats.renders.length})`);
  const last = t.stats.renders.at(-1);
  assert.ok(last.target, 'se renderiza a un destino (RenderTexture), no a pantalla');
  const erasers = last.kids.filter((k) => k.blend === 'erase');
  assert.ok(erasers.length >= 2, `borradores de las piezas del mueble: ${erasers.length}`);
  assert.ok(erasers.every((e) => [t.tvA.texture, t.tvB.texture, t.recycled.texture].includes(e.tex)), 'solo texturas de objetos de suelo (no el cuadro de pared)');
  assert.ok(!erasers.some((e) => e.tex === t.wall.texture), 'los objetos de pared no borran agua');
  // intercalado: los borradores del mueble van entre bandas por su clave
  const zs = last.kids.map((k) => k.z);
  assert.equal(new Set(zs).size, zs.length, 'claves distintas');
  // el cliente recicla el objeto: cambia de identificador y el borrador sigue a lo que dice ahora
  assert.deepEqual(t.writes, [], 'ninguna escritura en sprites del cliente mientras hay agua');
  const before = t.stats.renders.length;
  t.recycledSet('b2');
  Reflect.set(t.recycled, 'getBounds', () => ({ x: 0, y: 0, width: 10, height: 10 }));   // la prueba lo mueve lejos del agua
  t.writes.length = 0;
  t.frame(3);
  const after = t.stats.renders.slice(before).at(-1);
  assert.ok(!after.kids.some((k) => k.blend === 'erase' && k.tex === t.recycled.texture), 'sin estado por identidad: ya no borra');
  // apagar el módulo
  for (const f of t.cleanups.slice().reverse()) f();
  assert.deepEqual(t.writes, [], `escrituras en sprites del cliente: ${t.writes.slice(0, 5).join(', ')}`);
});

test('sin agua no hay borradores ni render de la escena de agua', () => {
  const t = setup();
  t.frame(30);
  assert.equal(t.stats.renders.length, 0);
  assert.deepEqual(t.writes, []);
});
