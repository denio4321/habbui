// DragHub con un entorno falso. Se importa desde el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DragHub, DRAG_CURSORS } from 'habbui/overlay';

function setup() {
  const listeners = new Map();   // "tipo|capture" -> Set
  const lopts = new Map();       // tipo -> opciones con que se registró
  const win = {
    addEventListener(t, f, c) { lopts.set(t, c); const k = t + '|' + !!c; (listeners.get(k) ?? listeners.set(k, new Set()).get(k)).add(f); },
    removeEventListener(t, f, c) { listeners.get(t + '|' + !!c)?.delete(f); },
  };
  const canvas = { focused: 0, focus() { this.focused++; }, captured: [], released: [], setPointerCapture(id) { this.captured.push(id); }, releasePointerCapture(id) { this.released.push(id); } };
  const st = { toGlobal: 0, now: 1000, cursors: [], shown: true, disposed: 0 };
  const gm = { calls: [], fn: null };
  const env = {
    gameMove: (x, y, k) => { gm.calls.push([x, y, k]); gm.fn?.(x, y, k); },
    win, canvas, toGlobal: (x, y) => { st.toGlobal++; return { x, y }; }, isShown: () => st.shown,
    setCursor: (k) => st.cursors.push(k), now: () => st.now, dispose: () => st.disposed++,
  };
  const hub = new DragHub(env);
  const count = () => [...listeners.values()].reduce((n, s) => n + s.size, 0);
  const fire = (type, o = {}) => {
    const calls = [];
    const e = { type, target: canvas, button: 0, isPrimary: true, pointerId: 1, clientX: 0, clientY: 0, pointerType: 'mouse', cancelable: true, code: o.key, ...o,
      stopImmediatePropagation() { calls.push('stopImmediate'); }, stopPropagation() { calls.push('stop'); }, preventDefault() { calls.push('prevent'); } };
    for (const f of [...(listeners.get(type + '|true') ?? [])]) f(e);
    if (type === 'blur') for (const f of [...(listeners.get('blur|false') ?? [])]) f(e);
    return { stopped: calls.length > 0, calls };
  };
  const node = (x, y, w, h, parent) => ({ destroyed: false, getBounds: () => ({ x, y, width: w, height: h }), parent });
  return { gm, hub, env, st, canvas, fire, count, node, lopts };
}
const log = () => { const l = []; return { l, onStart: (d) => { l.push(['start', d]); }, onMove: (d) => l.push(['move', d]), onEnd: (d) => l.push(['end', d]) }; };

test('pulsar en un asa: onStart, se frena pointerdown y se captura el puntero', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(10, 10, 20, 20), { ...cb, pad: 0 });
  const r = s.fire('pointerdown', { clientX: 15, clientY: 15, pointerId: 7 });
  assert.deepEqual(r.calls.sort(), ['prevent', 'stop', 'stopImmediate']);
  assert.equal(cb.l[0][0], 'start');
  assert.deepEqual(s.canvas.captured, [7]);
});

test('fallo: secuencia completa sobre vacío no se toca ni llama a nada', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(10, 10, 20, 20), { ...cb, onKey: () => { cb.l.push(['key']); return true; } });
  for (const t of ['pointerdown', 'mousedown', 'pointermove', 'pointerup', 'mouseup', 'click', 'dblclick', 'mousemove', 'keydown', 'keyup', 'lostpointercapture', 'pointercancel', 'pointerout', 'wheel']) {
    const r = s.fire(t, { clientX: 300, clientY: 300, key: 'ArrowLeft' });
    assert.equal(r.stopped, false, t);
  }
  assert.equal(cb.l.length, 0);
  assert.deepEqual(s.canvas.captured, []);
});

test('casos intactos: otro target, botón 2, no primario, onStart false', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(0, 0, 50, 50), { ...cb, onStart: (d) => { cb.l.push(['start']); return cb.ret === false ? false : undefined; } });
  assert.equal(s.fire('pointerdown', { clientX: 5, clientY: 5, target: {} }).stopped, false);
  assert.equal(s.fire('pointerdown', { clientX: 5, clientY: 5, button: 2 }).stopped, false);
  assert.equal(s.fire('pointerdown', { clientX: 5, clientY: 5, isPrimary: false }).stopped, false);
  assert.equal(cb.l.length, 0);
  cb.ret = false;
  assert.equal(s.fire('pointerdown', { clientX: 5, clientY: 5 }).stopped, false);
  assert.equal(s.canvas.captured.length, 0);
  assert.equal(s.fire('pointermove', { clientX: 9, clientY: 9 }).stopped, false);
});

test('movimiento: dx/dy globales y local con la matriz del padre', () => {
  for (const [k, ex] of [[2, 5], [0.5, 20], [1, 10]]) {
    const s = setup(), cb = log();
    s.hub.add(s.node(0, 0, 50, 50, { worldTransform: { a: k, b: 0, c: 0, d: k } }), cb);
    s.fire('pointerdown', { clientX: 10, clientY: 10 });
    const r = s.fire('pointermove', { clientX: 20, clientY: 14 });
    assert.equal(r.stopped, true);
    const d = cb.l.find((x) => x[0] === 'move')[1];
    assert.equal(d.dx, 10); assert.equal(d.dy, 4);
    assert.equal(d.local.dx, ex); assert.equal(d.local.dy, 4 / k);
    assert.equal(d.clientX, 20);
  }
});

test('soltar: onEnd no cancelado, se tragan mouseup/click/dblclick y expira a los 500 ms', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(0, 0, 50, 50), cb);
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.equal(s.fire('pointerup', { clientX: 5, clientY: 5 }).stopped, true);
  assert.equal(cb.l.at(-1)[1].cancelled, false);
  assert.deepEqual(s.canvas.released, [1]);
  for (const t of ['mouseup', 'click', 'dblclick']) assert.equal(s.fire(t).stopped, true, t);
  // una pulsación nueva que falla limpia el tragado
  s.fire('pointerdown', { clientX: 400, clientY: 400 });
  assert.equal(s.fire('click').stopped, false);
  // sin pulsación nueva, expira
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  assert.equal(s.fire('click').stopped, true);
  s.st.now += 501;
  assert.equal(s.fire('click').stopped, false);
});

test('cancelaciones: pointercancel, lostpointercapture, Escape y blur', () => {
  for (const how of ['pointercancel', 'lostpointercapture', 'esc', 'blur']) {
    const s = setup(), cb = log(), h = s.hub.add(s.node(0, 0, 50, 50), cb);
    s.fire('pointerdown', { clientX: 5, clientY: 5 });
    assert.equal(h.dragging, true);
    if (how === 'esc') s.fire('keydown', { key: 'Escape' }); else s.fire(how);
    assert.equal(h.dragging, false, how);
    assert.equal(cb.l.at(-1)[0], 'end'); assert.equal(cb.l.at(-1)[1].cancelled, true, how);
  }
});

test('solape, deshabilitado, oculto, hit propio y pad', () => {
  const s = setup(), a = [], b = [];
  const ha = s.hub.add(s.node(0, 0, 50, 50), { onStart: () => { a.push(1); } });
  const hb = s.hub.add(s.node(0, 0, 50, 50), { onStart: () => { b.push(1); } });
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  assert.equal(b.length, 1); assert.equal(a.length, 0);
  hb.enabled = false;
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  assert.equal(a.length, 1);
  s.st.shown = false;
  assert.equal(s.fire('pointerdown', { clientX: 5, clientY: 5 }).stopped, false);
  s.st.shown = true; hb.enabled = true; ha.destroy(); hb.destroy();
  const c = [];
  s.hub.add(s.node(0, 0, 10, 10), { pad: 0, hit: (p) => p.x > 100, onStart: () => { c.push(1); } });
  assert.equal(s.fire('pointerdown', { clientX: 5, clientY: 5 }).stopped, false);
  assert.equal(s.fire('pointerdown', { clientX: 150, clientY: 5 }).stopped, true);
  s.fire('pointerup');
  const s2 = setup(), h2 = s2.hub.add(s2.node(10, 10, 10, 10), { pad: 3 });
  assert.equal(h2.hits(8, 8), true); assert.equal(h2.hits(6, 6), false);
  const s3 = setup(); const h3 = s3.hub.add(s3.node(10, 10, 0, 10), { pad: 5 });
  assert.equal(h3.hits(10, 12), false);
});

test('durante el arrastre: otros punteros y mousemove frenados; tras soltar mousemove libre', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(0, 0, 50, 50), cb);
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.equal(s.fire('pointerdown', { clientX: 400, clientY: 400, pointerId: 2 }).stopped, true);
  assert.equal(s.fire('pointermove', { pointerId: 2, clientX: 9, clientY: 9 }).stopped, true);
  assert.equal(cb.l.filter((x) => x[0] === 'move').length, 0);
  assert.equal(s.fire('mousemove').stopped, true);
  s.fire('pointerup');
  assert.equal(s.fire('mousemove').stopped, false);
});

test('teclado: activo tras pulsar, consume keydown y keyup, ignora INPUT, Escape y false', () => {
  const s = setup(), keys = [];
  let ret = true;
  s.hub.add(s.node(0, 0, 50, 50), { onKey: (e) => { keys.push(e.key); return ret; } });
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  assert.equal(s.fire('keydown', { key: 'ArrowLeft' }).stopped, true);
  assert.equal(s.fire('keyup', { key: 'ArrowLeft' }).stopped, true);
  assert.equal(s.fire('keyup', { key: 'ArrowLeft' }).stopped, false);
  assert.equal(s.fire('keydown', { key: 'a', target: { tagName: 'INPUT' } }).stopped, false);
  assert.deepEqual(keys, ['ArrowLeft']);
  ret = false;
  assert.equal(s.fire('keydown', { key: 'ArrowUp' }).stopped, false);
  assert.equal(s.fire('keyup', { key: 'ArrowUp' }).stopped, false);
  const r = s.fire('keydown', { key: 'Escape' });
  assert.equal(r.calls.filter((c) => c === 'stopImmediate').length, 1);
  assert.equal(s.fire('keydown', { key: 'ArrowLeft' }).stopped, false);
  // tras fallar una pulsación, las teclas no se tocan
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup'); s.st.now += 600;
  s.fire('pointerdown', { clientX: 400, clientY: 400 });
  ret = true;
  assert.equal(s.fire('keydown', { key: 'ArrowLeft' }).stopped, false);
});

test('cursor: grab al pasar, grabbing al arrastrar, null al soltar', () => {
  const s = setup();
  s.hub.add(s.node(0, 0, 50, 50), {});
  s.fire('pointermove', { clientX: 5, clientY: 5 });
  assert.equal(s.st.cursors.at(-1), 'grab');
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.equal(s.st.cursors.at(-1), 'grabbing');
  s.fire('pointerup');
  assert.equal(s.st.cursors.at(-1), null);
});

test('limpieza: el último destroy quita todos los listeners; destroy a mitad cancela; dispose llama a env.dispose', () => {
  const s = setup(), cb = log();
  assert.equal(s.count(), 0);
  const h1 = s.hub.add(s.node(0, 0, 50, 50), cb), h2 = s.hub.add(s.node(100, 0, 50, 50), {});
  assert.ok(s.count() > 0);
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  h1.destroy();
  assert.equal(cb.l.at(-1)[1].cancelled, true);
  assert.deepEqual(s.canvas.released, [1]);
  assert.ok(s.count() > 0);
  h2.destroy();
  assert.equal(s.count(), 0);
  assert.equal(s.st.cursors.at(-1), null);
  s.hub.add(s.node(0, 0, 5, 5), {});
  s.hub.dispose();
  assert.equal(s.count(), 0); assert.equal(s.st.disposed, 1);
});

test('una excepción en un callback no deja el hub colgado', () => {
  const s = setup(); const orig = console.error; console.error = () => {};
  try {
    const h = s.hub.add(s.node(0, 0, 50, 50), { onMove: () => { throw new Error('x'); }, onEnd: () => { throw new Error('y'); } });
    s.fire('pointerdown', { clientX: 5, clientY: 5 });
    s.fire('pointermove', { clientX: 9, clientY: 9 });
    s.fire('pointerup');
    assert.equal(h.dragging, false);
    s.st.now += 501;
    assert.equal(s.fire('click').stopped, false);
    const bad = s.hub.add({ destroyed: false, getBounds() { throw new Error('z'); } });
    assert.equal(bad.hits(1, 1), false);
  } finally { console.error = orig; }
});

test('cancelar con el botón pulsado: la suelta posterior no llega al juego', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(0, 0, 50, 50), cb);
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  s.fire('keydown', { key: 'Escape' });
  s.st.now += 2000;
  assert.equal(s.fire('pointermove', { clientX: 400, clientY: 400 }).stopped, false);
  for (const t of ['pointerup', 'mouseup', 'click']) assert.equal(s.fire(t).stopped, true, t);
  s.st.now += 600;
  s.fire('pointerdown', { clientX: 400, clientY: 400 });
  for (const t of ['pointerup', 'mouseup', 'click']) assert.equal(s.fire(t).stopped, false, t);
});

test('cancelar y pulsar fuera: se limpia el held', () => {
  const s = setup();
  s.hub.add(s.node(0, 0, 50, 50), {});
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  s.fire('keydown', { key: 'Escape' });
  s.st.now += 2000;
  assert.equal(s.fire('pointerdown', { clientX: 400, clientY: 400 }).stopped, false);
  assert.equal(s.fire('click').stopped, false);
});

test('una pulsación tomada enfoca el canvas; una fallada no', () => {
  const s = setup();
  s.hub.add(s.node(0, 0, 50, 50), {});
  s.fire('pointerdown', { clientX: 400, clientY: 400 });
  assert.equal(s.canvas.focused, 0);
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.equal(s.canvas.focused, 1);
});

const active = (s, o) => {
  const h = s.hub.add(s.node(0, 0, 50, 50), o);
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  s.fire('pointerup', { clientX: 5, clientY: 5 });
  return h;
};

test('teclado: un campo dentro de una shadow root no es del asa', () => {
  const s = setup(); let n = 0;
  const h = active(s, { onKey: () => { n++; return true; } });
  const inner = { key: 'a', target: { tagName: 'DIV' }, composedPath: () => [{ tagName: 'INPUT' }, { tagName: 'DIV' }] };
  assert.equal(s.fire('keydown', inner).stopped, false);
  assert.equal(s.fire('keydown', { ...inner, key: 'Escape' }).stopped, false);
  assert.equal(n, 0); assert.equal(h.active, true);
});

test('onDeactivate: escape, pulsación fuera, otra asa, blur, oculto, enabled=false', () => {
  const run = (reason, act) => {
    const s = setup(), got = [];
    const h = active(s, { onDeactivate: (r) => { got.push(r); } });
    assert.equal(h.active, true);
    act(s, h);
    assert.deepEqual(got, [reason], reason); assert.equal(h.active, false, reason);
  };
  run('escape', (s) => s.fire('keydown', { key: 'Escape' }));
  run('press', (s) => { s.st.now += 2000; s.fire('pointerdown', { clientX: 400, clientY: 400 }); });
  run('blur', (s) => s.fire('blur'));
  run('hidden', (s) => { s.st.shown = false; s.fire('keydown', { key: 'a' }); });
  run('disabled', (s, h) => { h.enabled = false; });
  const s = setup(), got = [];
  const a = s.hub.add(s.node(0, 0, 50, 50), { onDeactivate: (r) => got.push(['a', r]) });
  const b = s.hub.add(s.node(100, 0, 50, 50), { onDeactivate: (r) => got.push(['b', r]) });
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup', { clientX: 5, clientY: 5 });
  s.st.now += 2000;
  s.fire('pointerdown', { clientX: 105, clientY: 5, pointerId: 2 });
  assert.deepEqual(got, [['a', 'press']]); assert.equal(b.active, true); assert.equal(a.active, false);
});

test('onDeactivate: no se llama al destruir ni con dispose', () => {
  let n = 0;
  const s = setup(); const h = active(s, { onDeactivate: () => n++ });
  h.destroy(); assert.equal(n, 0);
  const t = setup(); active(t, { onDeactivate: () => n++ });
  t.hub.dispose(); assert.equal(n, 0);
});

test('onDeactivate false con Escape: sigue activa y la tecla se consume; con press no cuenta', () => {
  const s = setup(); const keys = [];
  const h = active(s, { onDeactivate: () => false, onKey: (e) => { keys.push(e.key); return true; } });
  assert.equal(s.fire('keydown', { key: 'Escape' }).stopped, true);
  assert.equal(h.active, true);
  s.fire('keydown', { key: 'ArrowLeft' });
  assert.deepEqual(keys, ['ArrowLeft']);
  assert.equal(s.fire('keyup', { key: 'Escape' }).stopped, true);
  s.st.now += 2000;
  s.fire('pointerdown', { clientX: 400, clientY: 400 });
  assert.equal(h.active, false);
});

test('onDeactivate reentrante: destruir el asa dentro del callback', () => {
  const s = setup(); let h;
  h = active(s, { onDeactivate: () => { h.destroy(); return false; } });
  s.fire('keydown', { key: 'Escape' });
  assert.equal(h.active, false); assert.equal(s.count(), 0);
});

test('foco: el canvas se enfoca antes de onStart', () => {
  const s = setup(); let f = -1;
  s.hub.add(s.node(0, 0, 50, 50), { onStart: () => { f = s.canvas.focused; } });
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.equal(f, 1);
});

test('onDeactivate que destruye el asa que se está pulsando: la pulsación se cancela y no queda activa', () => {
  const s = setup(), ends = [];
  let b;
  const a = s.hub.add(s.node(0, 0, 50, 50), { pad: 0, onDeactivate: () => b.destroy() });
  b = s.hub.add(s.node(100, 0, 50, 50), { pad: 0, onEnd: (d) => ends.push(d.cancelled) });
  s.fire('pointerdown', { clientX: 10, clientY: 10 }); s.fire('pointerup', { clientX: 10, clientY: 10 });
  assert.equal(a.active, true);
  s.fire('pointerdown', { clientX: 110, clientY: 10 });
  assert.deepEqual(ends, [true]);
  assert.equal(b.active, false);
  assert.equal(b.dragging, false);
  assert.equal(a.active, false);
  assert.equal(s.st.cursors.at(-1), null);
});

const moves = (s) => s.st.cursors.filter((c) => c !== null);
const hover = (s, x, y, o = {}) => s.fire('pointermove', { clientX: x, clientY: y, ...o });

test('cursor false: nunca cambia el cursor, tampoco al arrastrar', () => {
  const s = setup(); s.hub.add(s.node(0, 0, 50, 50), { cursor: false });
  hover(s, 5, 5); s.fire('pointerdown', { clientX: 5, clientY: 5 }); hover(s, 9, 9); s.fire('pointerup');
  assert.deepEqual(moves(s), []);
});

test("cursor palabra: 'pointer' al pasar y al pulsar; 'grab' equivale a true", () => {
  const s = setup(); s.hub.add(s.node(0, 0, 50, 50), { cursor: 'pointer' });
  hover(s, 5, 5); s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  assert.deepEqual(s.st.cursors, ['pointer', null]);
  const t = setup(); t.hub.add(t.node(0, 0, 50, 50), { cursor: 'grab' });
  hover(t, 5, 5); t.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.deepEqual(t.st.cursors, ['grab', 'grabbing']);
});

test('cursor función: recibe punto y pressed; lo que no está en la lista se ignora', () => {
  const s = setup(); const seen = []; const out = ['text', 'url(x)', null];
  s.hub.add(s.node(0, 0, 50, 50), { cursor: (p, pressed) => { seen.push([p.x, pressed]); return out.shift(); } });
  hover(s, 5, 5); assert.equal(s.st.cursors.at(-1), 'text');
  hover(s, 6, 5); assert.equal(s.st.cursors.at(-1), null);
  hover(s, 7, 5); assert.equal(s.st.cursors.at(-1), null);
  seen.length = 0;
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointermove', { clientX: 8, clientY: 5 });
  assert.ok(seen.every(([, pr]) => pr === true) && seen.length >= 2);
});

test('el hub nunca pasa a env.setCursor un valor fuera de DRAG_CURSORS', () => {
  for (const c of ['x;}', 'url(http://a)', 42, {}, 'POINTER']) {
    const s = setup(); s.hub.add(s.node(0, 0, 50, 50), { cursor: c });
    hover(s, 5, 5); s.fire('pointerdown', { clientX: 5, clientY: 5 });
    assert.ok(s.st.cursors.every((k) => k === null || DRAG_CURSORS.includes(k)), String(c));
  }
});

test('envFor: hoja con solo palabras de la lista', () => {
  const attrs = {}; const sheets = [];
  const root = { setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, appendChild: (n) => sheets.push(n) };
  const doc = { documentElement: root, head: root, defaultView: {}, createElement: () => ({ remove() {} }) };
  const env = DragHub.envFor({ canvas: { ownerDocument: doc }, fromClient: (p) => p, isShown: () => true });
  env.setCursor('pointer'); assert.equal(attrs['data-habbui-cursor'], 'pointer');
  env.setCursor('x;}'); assert.equal(attrs['data-habbui-cursor'], undefined);
  const css = sheets[0].textContent;
  assert.ok(!css.includes('url(')); for (const k of DRAG_CURSORS) assert.ok(css.includes(`cursor:${k}!important`));
});

test('hover: entra, se mueve, sale; otra asa encima lo tapa', () => {
  const s = setup(), got = [];
  s.hub.add(s.node(0, 0, 100, 100), { onHover: (p) => got.push(['a', p && p.x]) });
  s.hub.add(s.node(50, 0, 100, 100), { onHover: (p) => got.push(['b', p && p.x]) });
  hover(s, 10, 5); hover(s, 20, 5); hover(s, 60, 5); hover(s, 300, 5);
  assert.deepEqual(got, [['a', 10], ['a', 20], ['a', null], ['b', 60], ['b', null]]);
});

test('hover: pointerout, blur y enabled=false avisan con null; destroy no', () => {
  for (const how of ['out', 'blur', 'off']) {
    const s = setup(), got = []; const h = s.hub.add(s.node(0, 0, 50, 50), { onHover: (p) => got.push(p && 1) });
    hover(s, 5, 5);
    if (how === 'out') s.fire('pointerout'); else if (how === 'blur') s.fire('blur'); else h.enabled = false;
    assert.deepEqual(got, [1, null], how);
  }
  const s = setup(), got = []; const h = s.hub.add(s.node(0, 0, 50, 50), { onHover: (p) => got.push(p && 1) });
  hover(s, 5, 5); h.destroy(); assert.deepEqual(got, [1]);
});

test('hover: sin asas que lo usen no se mide; no se llama durante un arrastre', () => {
  const s = setup(); s.hub.add(s.node(0, 0, 50, 50), { cursor: false });
  const n = s.st.toGlobal; hover(s, 5, 5); assert.equal(s.st.toGlobal, n);
  const t = setup(), got = []; t.hub.add(t.node(0, 0, 50, 50), { onHover: (p) => got.push(p) });
  t.fire('pointerdown', { clientX: 5, clientY: 5 }); hover(t, 7, 5); assert.deepEqual(got, []);
});

test('rueda: sin onWheel no hay listener; con onWheel, en captura y no pasivo, y se quita con la última', () => {
  const s = setup(); const a = s.hub.add(s.node(0, 0, 50, 50), {});
  assert.equal(s.lopts.has('wheel'), false); assert.equal(s.fire('wheel', { clientX: 5, clientY: 5 }).stopped, false);
  const w = s.hub.add(s.node(0, 0, 50, 50), { onWheel: () => {} });
  assert.deepEqual(s.lopts.get('wheel'), { capture: true, passive: false });
  const wheels = () => s.count() ;
  const before = wheels(); w.destroy(); assert.equal(wheels(), before - 1);
  a.destroy(); assert.equal(s.count(), 0);
  const t = setup(); t.hub.add(t.node(0, 0, 50, 50), { onWheel: () => {} }); t.hub.dispose(); assert.equal(t.count(), 0);
});

test('rueda: se consume y llama con (e, p); false, otro target o asa de encima sin onWheel la dejan pasar', () => {
  const s = setup(); let ret, calls = [];
  s.hub.add(s.node(0, 0, 50, 50), { onWheel: (e, p) => { calls.push(p.x); return ret; } });
  assert.equal(s.fire('wheel', { clientX: 5, clientY: 5 }).stopped, true); assert.deepEqual(calls, [5]);
  assert.equal(s.fire('wheel', { clientX: 300, clientY: 5 }).stopped, false);
  assert.equal(s.fire('wheel', { clientX: 5, clientY: 5, target: {} }).stopped, false);
  ret = false; assert.equal(s.fire('wheel', { clientX: 5, clientY: 5 }).stopped, false);
  s.hub.add(s.node(0, 0, 50, 50), {}); calls = [];
  assert.equal(s.fire('wheel', { clientX: 5, clientY: 5 }).stopped, false); assert.deepEqual(calls, []);
});

test('rueda: durante un arrastre no se toca', () => {
  const s = setup(); let n = 0; s.hub.add(s.node(0, 0, 50, 50), { onWheel: () => { n++; } });
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.equal(s.fire('wheel', { clientX: 5, clientY: 5 }).stopped, false); assert.equal(n, 0);
});

const tnode = (x, w, parent) => { const n = { destroyed: false, children: [], parent, getBounds: () => ({ x, y: 0, width: w, height: 50 }) }; parent?.children.push(n); return n; };

test('solape: gana el que se pinta encima, no el registrado después', () => {
  const s = setup(), root = { children: [] }, hit = [];
  const A = tnode(0, 50, root), B = tnode(0, 50, root);
  s.hub.add(B, { onStart: () => { hit.push('B'); } });
  s.hub.add(A, { onStart: () => { hit.push('A'); } });   // registrado después, pero children = [A, B]: B se pinta encima
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  root.children.reverse();                                 // [B, A]: ahora A encima
  s.st.now += 2000; s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.deepEqual(hit, ['B', 'A']);
});

test('solape: A registrado el último pero pintado debajo pierde', () => {
  const s = setup(), root = { children: [] }, hit = [];
  const A = tnode(0, 50, root), B = tnode(0, 50, root);
  s.hub.add(A, { onStart: () => { hit.push('A'); } });
  s.hub.add(B, { onStart: () => { hit.push('B'); } });
  root.children.reverse();   // [B, A]: A encima, aunque B se registró después
  s.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.deepEqual(hit, ['A']);
});

test('solape anidado, contenedor y sin antepasado común', () => {
  const s = setup(), hit = [], root = { children: [] };
  const C = tnode(0, 50, root), child = tnode(0, 50, C), sib = tnode(0, 50, root);
  s.hub.add(child, { onStart: () => { hit.push('child'); } });
  s.hub.add(sib, { onStart: () => { hit.push('sib'); } });
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  s.st.now += 2000;
  root.children.reverse();   // [sib, C]: el hijo de C pasa a estar encima de sib
  s.fire('pointerdown', { clientX: 5, clientY: 5 }); s.fire('pointerup');
  const t = setup(), h2 = [], parent = { children: [] };
  const outer = tnode(0, 50, parent), inner = tnode(0, 50, outer);
  t.hub.add(outer, { onStart: () => { h2.push('outer'); } }); t.hub.add(inner, { onStart: () => { h2.push('inner'); } });
  t.hub.add(t.node(0, 0, 50, 50), { onStart: () => { h2.push('free'); } });   // sin antepasado: registrado después gana
  t.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.deepEqual(hit, ['sib', 'child']); assert.deepEqual(h2, ['free']);
  const u = setup(), h3 = [], p3 = { children: [] }, o3 = tnode(0, 50, p3), i3 = tnode(0, 50, o3);
  u.hub.add(i3, { onStart: () => { h3.push('inner'); } }); u.hub.add(o3, { onStart: () => { h3.push('outer'); } });
  u.fire('pointerdown', { clientX: 5, clientY: 5 });
  assert.deepEqual(h3, ['inner']);
});

test('hits: solo el asa que se llevaría la pulsación', () => {
  const s = setup(), root = { children: [] };
  const A = tnode(0, 50, root), B = tnode(0, 50, root);
  const a = s.hub.add(A, {}), b = s.hub.add(B, {});
  assert.equal(b.hits(5, 5), true); assert.equal(a.hits(5, 5), false);
});

// --- reenvío del hover al juego durante un arrastre con ratón
const drag = (s, cb, o = {}) => { const h = s.hub.add(s.node(0, 0, 50, 50), { ...cb, pad: 0, ...o }); s.fire('pointerdown', { clientX: 5, clientY: 5 }); return h; };

test('gameMove: cada pointermove del puntero arrastrado, tras onMove, con coords y modificadores', () => {
  const s = setup(), cb = log(), order = [];
  s.gm.fn = () => order.push('game');
  drag(s, { ...cb, onMove: (d) => { cb.l.push(['move', d]); order.push('move'); } });
  s.fire('pointermove', { clientX: 20, clientY: 30, ctrlKey: true, shiftKey: true });
  assert.deepEqual(order, ['move', 'game']);
  assert.equal(s.gm.calls.length, 1);
  const [x, y, k] = s.gm.calls[0];
  assert.deepEqual([x, y, k.ctrlKey, k.shiftKey, !!k.altKey, !!k.metaKey], [20, 30, true, true, false, false]);
  s.fire('pointermove', { clientX: 21, clientY: 31 });
  assert.equal(s.gm.calls.length, 2);
});

test('gameMove: el mousemove sintético pasa; cualquier otro durante el arrastre se frena', () => {
  const s = setup(); let inner;
  s.gm.fn = () => { inner = s.fire('mousemove', { clientX: 20, clientY: 30 }); };
  drag(s, log());
  s.fire('pointermove', { clientX: 20, clientY: 30 });
  assert.equal(inner.stopped, false);
  assert.equal(s.fire('mousemove').stopped, true);
});

test('gameMove: no para touch, pen, otro pointerId, sin arrastre, tras soltar o Escape, ni con onStart false', () => {
  const s = setup(); drag(s, log());
  s.fire('pointermove', { pointerType: 'touch' }); s.fire('pointermove', { pointerType: 'pen' }); s.fire('pointermove', { pointerId: 9 });
  assert.equal(s.gm.calls.length, 0);
  s.fire('pointerup'); s.fire('pointermove');
  assert.equal(s.gm.calls.length, 0);
  const t = setup(); drag(t, log()); t.fire('keydown', { key: 'Escape', code: 'Escape' }); t.fire('pointermove');
  assert.equal(t.gm.calls.length, 0);
  const u = setup(); u.hub.add(u.node(0, 0, 50, 50), { onStart: () => false });
  u.fire('pointerdown', { clientX: 5, clientY: 5 }); u.fire('pointermove', { clientX: 6, clientY: 6 });
  assert.equal(u.gm.calls.length, 0);
  const v = setup(); v.hub.add(v.node(0, 0, 50, 50), {}); v.fire('pointermove', { clientX: 300, clientY: 300 });
  assert.equal(v.gm.calls.length, 0);
});

test('gameMove que lanza: el arrastre sigue y la marca se limpia', () => {
  const s = setup(), cb = log();
  s.gm.fn = () => { throw new Error('boom'); };
  drag(s, cb);
  s.fire('pointermove', { clientX: 20, clientY: 30 });
  assert.equal(s.fire('mousemove').stopped, true);
  s.fire('pointermove', { clientX: 21, clientY: 30 });
  assert.equal(s.gm.calls.length, 2);
  s.fire('pointerup');
  assert.equal(cb.l.at(-1)[0], 'end');
});

test('onMove que destruye el asa: sin gameMove posterior ni excepción', () => {
  const s = setup(); let h;
  h = drag(s, { onMove: () => h.destroy() });
  assert.doesNotThrow(() => s.fire('pointermove', { clientX: 20, clientY: 30 }));
  assert.equal(s.gm.calls.length, 0);
});

test('envFor.gameMove: mousemove con coords y modificadores sobre el canvas', () => {
  const sent = [];
  class ME { constructor(t, o) { this.type = t; Object.assign(this, o); } }
  const doc = { documentElement: {}, defaultView: { MouseEvent: ME }, createElement: () => ({}) };
  const canvas = { ownerDocument: doc, dispatchEvent: (e) => sent.push(e) };
  const env = DragHub.envFor({ canvas, fromClient: (p) => p, isShown: () => true });
  env.gameMove(12, 34, { ctrlKey: true, altKey: false, shiftKey: true, metaKey: false });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'mousemove');
  assert.deepEqual([sent[0].clientX, sent[0].clientY, sent[0].ctrlKey, sent[0].shiftKey, sent[0].detail, sent[0].bubbles], [12, 34, true, true, 0, true]);
  doc.defaultView.MouseEvent = undefined;
  assert.doesNotThrow(() => env.gameMove(1, 2, {}));
  assert.equal(sent.length, 1);
});

// ---- gameHover: aparcar el último movimiento del ratón del juego ----
function setupPark(parkFn) {
  const s = setup();
  s.parks = { n: 0, prefers: [] };
  s.frames = [];
  s.env.park = parkFn === undefined ? (prefer) => { s.parks.n++; s.parks.prefers.push(prefer); return { clientX: 500, clientY: 400 }; } : parkFn;
  s.env.nextFrame = (cb) => s.frames.push(cb);
  s.runFrames = () => { const f = s.frames.splice(0); f.forEach((cb) => cb()); };
  return s;
}
const mv = (s, x, y, o = {}) => s.fire('pointermove', { clientX: x, clientY: y, ...o });

test('gameHover: entrar parca una vez y repite una sola vez en el siguiente fotograma', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10, { ctrlKey: true });
  assert.equal(s.parks.n, 1);
  assert.deepEqual(s.gm.calls.map((c) => [c[0], c[1], c[2].ctrlKey]), [[500, 400, true]]);
  mv(s, 12, 12); mv(s, 14, 14);
  assert.equal(s.parks.n, 1); assert.equal(s.gm.calls.length, 1);
  s.runFrames();
  assert.equal(s.gm.calls.length, 2);
  assert.deepEqual(s.gm.calls[1].slice(0, 2), [500, 400]);
  s.runFrames();
  assert.equal(s.gm.calls.length, 2);
});

test('gameHover: sobre el asa se frena mousemove pero no pointermove; el sintético pasa', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  assert.equal(mv(s, 10, 10).stopped, false);
  assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, true);
  assert.equal(s.fire('mousemove', { target: {}, clientX: 10, clientY: 10 }).stopped, false);
  s.gm.fn = () => { s.inner = s.fire('mousemove', { clientX: 500, clientY: 400 }); };
  s.runFrames(); s.frames.length = 0;
  mv(s, 80, 80, { pointerId: 2 });   // sale
  assert.equal(s.fire('mousemove', { clientX: 80, clientY: 80 }).stopped, false);
});

test('gameHover: salir no frena ni envía nada', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10);
  const n = s.gm.calls.length;
  assert.equal(mv(s, 90, 90).stopped, false);
  assert.equal(s.fire('mousemove', { clientX: 90, clientY: 90 }).stopped, false);
  assert.equal(s.gm.calls.length, n);
  s.runFrames();
  assert.equal(s.gm.calls.length, n);   // el reenvío ya no aplica
  mv(s, 10, 10);                          // volver a entrar parca otra vez
  assert.equal(s.parks.n, 2);
});

test('gameHover: park recibe una preferencia que cumple solo el asa', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10);
  const prefer = s.parks.prefers[0];
  assert.equal(prefer(20, 20), true);
  assert.equal(prefer(200, 200), false);
});

test('gameHover: arrastre aparcado llama a onMove y no envía movimientos al puntero', () => {
  const s = setupPark(), cb = log();
  s.hub.add(s.node(0, 0, 50, 50), { ...cb, pad: 0 });
  s.fire('pointerdown', { clientX: 10, clientY: 10 });
  assert.equal(s.parks.n, 1);
  assert.equal(s.gm.calls.length, 1);
  assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, true);
  const r = s.fire('pointermove', { clientX: 20, clientY: 20 });
  assert.equal(r.stopped, true);
  assert.equal(cb.l.filter((x) => x[0] === 'move').length, 1);
  assert.equal(s.gm.calls.length, 1);
  s.fire('pointerup', { clientX: 20, clientY: 20 });
  // tras soltar, el siguiente movimiento fuera devuelve el hover al juego
  mv(s, 300, 300);
  assert.equal(s.fire('mousemove', { clientX: 300, clientY: 300 }).stopped, false);
});

test('gameHover: onStart false no aparca desde la pulsación', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0, onStart: () => false });
  s.fire('pointerdown', { clientX: 10, clientY: 10 });
  assert.equal(s.parks.n, 0); assert.equal(s.gm.calls.length, 0);
});

for (const [name, mk, opts] of [
  ['park null', () => setupPark(() => null), {}],
  ['park ausente', () => { const s = setupPark(); delete s.env.park; return s; }, {}],
  ['park que lanza', () => setupPark(() => { throw new Error('boom'); }), {}],
  ["gameHover 'pass'", () => setupPark(), { gameHover: 'pass' }],
]) {
  test(`gameHover: ${name} se comporta como 0.4.3`, () => {
    const s = mk(), cb = log();
    s.hub.add(s.node(0, 0, 50, 50), { ...cb, pad: 0, ...opts });
    assert.equal(mv(s, 10, 10).stopped, false);
    assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, false);
    assert.equal(s.gm.calls.length, 0);
    s.runFrames();
    assert.equal(s.gm.calls.length, 0);
    s.fire('pointerdown', { clientX: 10, clientY: 10 });
    assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, true);
    s.fire('pointermove', { clientX: 20, clientY: 20 });
    assert.equal(s.gm.calls.length, 1);   // reenvío al puntero
    assert.deepEqual(s.gm.calls[0].slice(0, 2), [20, 20]);
    if (name === "gameHover 'pass'") assert.equal(s.parks.n, 0);
  });
}

test('gameHover: táctil y lápiz no cambian el estado', () => {
  for (const pointerType of ['touch', 'pen']) {
    const s = setupPark();
    s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
    mv(s, 10, 10, { pointerType });
    assert.equal(s.parks.n, 0);
    s.fire('pointerdown', { clientX: 10, clientY: 10, pointerType });
    assert.equal(s.parks.n, 0);
    s.fire('pointerup', { clientX: 10, clientY: 10, pointerType });
    mv(s, 10, 10);   // ratón: parca
    assert.equal(s.parks.n, 1);
    mv(s, 300, 300, { pointerType });   // táctil fuera no desaparca
    assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, true);
  }
});

test('gameHover: pointerout, blur, asa deshabilitada y quitar la última asa desaparcan', () => {
  const free = (s) => s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped === false;
  { const s = setupPark(); s.hub.add(s.node(0, 0, 50, 50), { pad: 0 }); mv(s, 10, 10); s.fire('pointerout'); assert.ok(free(s)); mv(s, 10, 10); assert.equal(s.parks.n, 2); }
  { const s = setupPark(); s.hub.add(s.node(0, 0, 50, 50), { pad: 0 }); mv(s, 10, 10); s.fire('blur'); assert.ok(free(s)); }
  { const s = setupPark(); const h = s.hub.add(s.node(0, 0, 50, 50), { pad: 0 }); mv(s, 10, 10); h.enabled = false; mv(s, 10, 10); assert.ok(free(s)); }
  { const s = setupPark(); const h = s.hub.add(s.node(0, 0, 50, 50), { pad: 0 }); mv(s, 10, 10); h.destroy(); assert.ok(free(s)); }
  { const s = setupPark(); s.hub.add(s.node(0, 0, 50, 50), { pad: 0 }); mv(s, 10, 10); s.hub.dispose(); assert.ok(free(s)); }
});

test('gameHover: asa oculta bajo el puntero quieto desaparca en el siguiente movimiento', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10);
  s.st.shown = false;
  mv(s, 10, 10);
  assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, false);
});

test('gameHover: una ventana que se abre bajo el puntero quieto aparca en el siguiente movimiento', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 200, 200);
  assert.equal(s.parks.n, 0);
  mv(s, 10, 10);
  assert.equal(s.parks.n, 1);
});

test('gameHover: asas solapadas, no hay segundo aparcado y decide la de encima', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0, gameHover: 'pass' });
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10); mv(s, 11, 11);
  assert.equal(s.parks.n, 1);
  const t = setupPark();
  t.hub.add(t.node(0, 0, 50, 50), { pad: 0 });
  t.hub.add(t.node(0, 0, 50, 50), { pad: 0, gameHover: 'pass' });
  mv(t, 10, 10);
  assert.equal(t.parks.n, 0);
});

test('gameHover: asa sin cursor ni onHover también aparca', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0, cursor: false });
  mv(s, 10, 10);
  assert.equal(s.parks.n, 1);
});

test('gameHover: con un botón pulsado y sin arrastre del hub no se aparca', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10, { buttons: 1 });
  assert.equal(s.parks.n, 0); assert.equal(s.gm.calls.length, 0);
  assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10, buttons: 1 }).stopped, false);
});

test('gameHover: aparcado y luego movimiento con botón pulsado: desaparca sin enviar nada', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0 });
  mv(s, 10, 10);
  const n = s.gm.calls.length;
  mv(s, 12, 12, { buttons: 1 });
  assert.equal(s.fire('mousemove', { clientX: 12, clientY: 12, buttons: 1 }).stopped, false);
  assert.equal(s.gm.calls.length, n);
});

test('gameHover: de un asa hide a otra pass encima desaparca; volver a hide aparca de nuevo', () => {
  const s = setupPark();
  s.hub.add(s.node(0, 0, 100, 100), { pad: 0 });
  s.hub.add(s.node(50, 0, 50, 100), { pad: 0, gameHover: 'pass' });
  mv(s, 10, 10);
  assert.equal(s.parks.n, 1);
  mv(s, 70, 10);
  assert.equal(s.fire('mousemove', { clientX: 70, clientY: 10 }).stopped, false);
  mv(s, 10, 10);
  assert.equal(s.parks.n, 2);
  assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, true);
});

test('documento: pointermove sobre el document durante un arrastre no mueve ni se frena; el siguiente real sigue bien', () => {
  const s = setup(), cb = log();
  s.hub.add(s.node(0, 0, 100, 100), { ...cb, pad: 0 });
  s.fire('pointerdown', { clientX: 10, clientY: 10 });
  s.fire('pointermove', { clientX: 30, clientY: 30 });
  const moves = () => cb.l.filter((x) => x[0] === 'move').length;
  assert.equal(moves(), 1);
  const r = s.fire('pointermove', { target: { nodeType: 9 }, clientX: 10, clientY: 10 });
  assert.equal(r.stopped, false); assert.equal(moves(), 1);
  s.fire('pointermove', { clientX: 40, clientY: 40 });
  const d = cb.l.filter((x) => x[0] === 'move').pop()[1];
  assert.deepEqual([d.x, d.y, d.dx, d.dy], [40, 40, 30, 30]);
});

test('documento: sin arrastre no suelta el hover, el cursor ni el aparcado', () => {
  const s = setupPark(), hv = [];
  s.hub.add(s.node(0, 0, 50, 50), { pad: 0, onHover: (p) => hv.push(p) });
  mv(s, 10, 10);
  const cur = s.st.cursors.length, n = s.parks.n;
  const r = mv(s, 300, 300, { target: { nodeType: 9 } });
  assert.equal(r.stopped, false);
  assert.equal(hv.at(-1) !== null, true);
  assert.equal(s.st.cursors.length, cur);
  assert.equal(s.parks.n, n);
  assert.equal(s.fire('mousemove', { clientX: 10, clientY: 10 }).stopped, true);
});

test('documento: mousemove sobre el document durante un arrastre no se frena', () => {
  const s = setup();
  s.hub.add(s.node(0, 0, 100, 100), { pad: 0 });
  s.fire('pointerdown', { clientX: 10, clientY: 10 });
  assert.equal(s.fire('mousemove', { target: { nodeType: 9 }, clientX: 10, clientY: 10 }).stopped, false);
});
