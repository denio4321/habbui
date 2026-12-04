// DragHub con un entorno falso. Se importa desde el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DragHub } from 'habbui/overlay';

function setup() {
  const listeners = new Map();   // "tipo|capture" -> Set
  const win = {
    addEventListener(t, f, c) { const k = t + '|' + !!c; (listeners.get(k) ?? listeners.set(k, new Set()).get(k)).add(f); },
    removeEventListener(t, f, c) { listeners.get(t + '|' + !!c)?.delete(f); },
  };
  const canvas = { focused: 0, focus() { this.focused++; }, captured: [], released: [], setPointerCapture(id) { this.captured.push(id); }, releasePointerCapture(id) { this.released.push(id); } };
  const st = { now: 1000, cursors: [], shown: true, disposed: 0 };
  const env = {
    win, canvas, toGlobal: (x, y) => ({ x, y }), isShown: () => st.shown,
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
  return { hub, env, st, canvas, fire, count, node };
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
  for (const t of ['pointerdown', 'mousedown', 'pointermove', 'pointerup', 'mouseup', 'click', 'dblclick', 'mousemove', 'keydown', 'keyup', 'lostpointercapture', 'pointercancel']) {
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
