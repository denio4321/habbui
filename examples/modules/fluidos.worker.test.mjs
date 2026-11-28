// node --test examples/modules/fluidos.worker.test.mjs
// Simulación en un hilo aparte: el texto del Worker se ejecuta en un contexto de vm (sin hilos reales) y se comprueba que da lo
// mismo que la simulación del hilo principal, que el protocolo reutiliza los búferes, que el camino de reserva tiene la misma
// interfaz y que la interpolación no mezcla partículas distintas.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeWorker, setup } from './fluidos.harness.mjs';

const source = readFileSync(fileURLToPath(new URL('./fluidos.js', import.meta.url)), 'utf8');
const mod = { exports: {} };
new Function('Habbui', 'module', 'exports', `"use strict";\n${source}`)({ modules: { register() {} }, HDirection: { TOCLIENT: 0 } }, mod, mod.exports);
const { Pure: P, makePure } = mod.exports;
const SRC = P.workerSource(makePure.toString());

function room(W, H) {
  const tiles = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) tiles.push(x, y, 0, 0);
  return { k: 'tiles', a: Float32Array.from(tiles) };
}
function block(nx, ny, nz, x0, y0) {
  const a = [];
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) for (let k = 0; k < nz; k++) a.push(x0 + i * 0.16 + j * 0.0007, y0 + j * 0.16, 0.05 + k * 0.16, 0, 0, 0, 0);
  return { k: 'spawn', a: Float32Array.from(a) };
}

test('el texto del Worker se evalúa y da lo mismo que la simulación del hilo principal', () => {
  const cmds = [{ k: 'params', cap: 4000, iters: 3, visc: 1 }, room(5, 5), block(8, 8, 3, 1, 1), { k: 'av', list: [{ x: 3.4, y: 3.4, z: 0, r: 0.22, h: 1.6 }] }];
  // referencia: la Water en el hilo principal, 60 pasos
  const ref = new P.Water(5, 5, 8000);
  for (const c of cmds) P.applyCmd(ref, c);
  for (let k = 0; k < 60; k++) ref.step(1 / 30);
  // el Worker (en vm): se le manda lo mismo y se le da cuerda 60 ciclos de 33,4 ms
  let clock = 1000;
  const fw = new FakeWorker(SRC, () => clock);
  const L = P.snapLayout(8000);
  let last = null;
  fw.onmessage = (e) => { if (e.data.t === 'snap') { if (last) fw.postMessage({ t: 'cmd', cmds: [], give: [last.buf] }); last = e.data; } };
  fw.postMessage({ t: 'init', W: 5, H: 5, max: 8000, cap: 4000, iters: 3, visc: 1 });
  fw.postMessage({ t: 'cmd', cmds, give: [] });
  fw.pump();
  for (let k = 0; k < 60; k++) { clock += 33.4; fw.tick(); }
  assert.ok(last, 'el Worker publica instantáneas');
  const v = P.snapViews(last.buf, L);
  assert.equal(last.n, ref.n);
  let maxErr = 0;
  for (let i = 0; i < ref.n; i++) { maxErr = Math.max(maxErr, Math.abs(v.x[i] - ref.px[i]), Math.abs(v.y[i] - ref.py[i]), Math.abs(v.z[i] - ref.pz[i])); assert.equal(v.kind[i], ref.kind[i]); assert.equal(v.pid[i], ref.pid[i]); }
  assert.ok(maxErr < 1e-6, `diferencia máxima ${maxErr}`);
  assert.equal(last.awake, ref.awake);
  assert.ok(last.stepMs >= 0 && last.last.solve >= 0);
});

test('protocolo: los búferes van y vuelven (sin asignar en régimen estable) y la interfaz coincide con la del hilo principal', () => {
  let clock = 5000;
  const created = [];
  const deps = { src: SRC, makeWorker: (src) => { const w = new FakeWorker(src, () => clock); created.push(w); return w; }, dispose() { deps.disposed = true; } };
  const sim = new P.WorkerSim(5, 5, 8000, deps);
  assert.equal(sim.failed, null);
  sim.setTile(0, 0, 0, 0);
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) sim.setTile(x, y, 0, 0);
  for (const c of block(8, 8, 3, 1, 1).a.reduce((acc, v, i) => { (i % 7 === 0 ? acc.push([]) : 0); acc.at(-1).push(v); return acc; }, [])) sim.spawn(c[0], c[1], c[2], c[3], c[4], c[5], c[6]);
  const bufs = new Set();
  const w = created[0];
  const origPost = w.self.postMessage;
  w.self.postMessage = (m, t) => { if (m.t === 'snap') bufs.add(m.buf); origPost(m, t); };
  let fresh = 0, gives = 0;
  const origCmd = w.postMessage.bind(w);
  w.postMessage = (m, t) => { if (m.t === 'cmd') gives += m.give.length; origCmd(m, t); };
  for (let k = 0; k < 150; k++) { clock += 33.4; w.tick(); if (sim.update(clock)) fresh++; }
  assert.ok(sim.received > 40, `instantáneas recibidas ${sim.received}`);
  assert.ok(bufs.size <= 3, `búferes distintos en uso: ${bufs.size}`);
  assert.ok(gives > 30, `búferes devueltos al Worker: ${gives}`);
  assert.equal(sim.n, 192);
  assert.ok(sim.mode === 'worker' && sim.ready);
  // la interfaz es la misma que la de LocalSim
  const local = new P.LocalSim(5, 5, 8000);
  for (const key of ['n', 'px', 'py', 'pz', 'spd', 'kind', 'nbc', 'awake', 'steam', 'sources', 'drains', 'top', 'floor', 'W', 'H', 'max', 'cap', 'iters', 'visc', 'stepMs', 'last', 'mode', 'failed', 'kindCount',
    'topAt', 'hasSource', 'hasDrain', 'setTile', 'spawn', 'addSource', 'addDrain', 'removeAt', 'setAvatars', 'clear', 'wake', 'setPaused', 'update', 'dispose']) {
    assert.ok(key in sim, `WorkerSim.${key}`); assert.ok(key in local, `LocalSim.${key}`);
  }
  // órdenes con efecto: fuentes, desagües, Vaciar
  sim.addSource(2.5, 2.5, 30, 1);
  assert.equal(sim.hasSource(2.5, 2.5), true);
  sim.clear();
  for (let k = 0; k < 6; k++) { clock += 33.4; w.tick(); sim.update(clock); }
  assert.equal(sim.n, 0);
  assert.equal(sim.sources.length, 0);
  // y se apaga limpiamente: Worker terminado y URL liberada
  sim.dispose();
  assert.equal(w.terminated, true); assert.equal(deps.disposed, true);
});

test('camino de reserva: sin Worker, con error al crearlo o sin respuesta, se avisa y el hilo principal responde igual', () => {
  const bad = new P.WorkerSim(4, 4, 8000, { src: SRC, makeWorker() { throw new Error('CSP: blob: no permitido'); } });
  assert.match(bad.failed, /no se pudo crear el Worker/);
  assert.equal(bad.update(0), false);
  // un Worker que nunca contesta: a los ~1,5 s se da por fallido
  const silent = { postMessage() {}, terminate() {}, onmessage: null };
  const mute = new P.WorkerSim(4, 4, 8000, { src: SRC, makeWorker: () => silent }, 1000);
  assert.equal(mute.failed, null);
  mute.update(mute.t0 + 500); assert.equal(mute.failed, null);
  mute.update(mute.t0 + 1500); assert.match(mute.failed, /no responde/);
  // un Worker que falla al cargar
  const broken = { postMessage() {}, terminate() {}, onmessage: null, onerror: null };
  const b2 = new P.WorkerSim(4, 4, 8000, { src: SRC, makeWorker: () => broken });
  broken.onerror({ message: 'script no cargado' });
  assert.match(b2.failed, /script no cargado/);
  // el hilo principal con las mismas órdenes que el Worker llega al mismo sitio que la Water de referencia
  const ref = new P.Water(5, 5, 8000);
  const cmds = [room(5, 5), block(6, 6, 3, 1, 1)];
  for (const c of cmds) P.applyCmd(ref, c);
  const local = new P.LocalSim(5, 5, 8000);
  local.setTile(0, 0, 0, 0);
  for (const c of cmds) P.applyCmd(local.w, c);
  let now = 0;
  for (let k = 0; k < 40; k++) { ref.step(1 / 30); now += 1 / 30; local.update(now * 1000, 1 / 30 + 1e-9); }
  assert.equal(local.n, ref.n);
  for (let i = 0; i < ref.n; i++) assert.ok(Math.abs(local.px[i] - ref.px[i]) < 1e-6 && Math.abs(local.pz[i] - ref.pz[i]) < 1e-6);
  assert.ok(local.spd[0] >= 0);
});

test('interpolación: media entre instantáneas y guarda por identificador de partícula', () => {
  const L = P.snapLayout(8);
  const mk = (xs, pids, kinds) => {
    const buf = new ArrayBuffer(L.size), v = P.snapViews(buf, L);
    xs.forEach((x, i) => { v.x[i] = x; v.y[i] = 2 * x; v.z[i] = 0; v.spd[i] = 1; v.pid[i] = pids[i]; v.kind[i] = kinds[i]; v.nbc[i] = 9; });
    return { buf, v, n: xs.length };
  };
  const A = mk([0, 10, 20, 30], [1, 2, 3, 4], [0, 0, 0, 0]);
  const B = mk([4, 14, 24, 34, 44], [1, 2, 99, 4, 5], [0, 0, 0, 1, 0]);                 // la 3.ª es otra partícula; la 4.ª cambió de tipo; la 5.ª es nueva
  const out = { px: new Float32Array(8), py: new Float32Array(8), pz: new Float32Array(8), spd: new Float32Array(8), kind: new Uint8Array(8), nbc: new Uint8Array(8) };
  assert.equal(P.interpSnap(A, B, 0.5, out), 5);
  assert.deepEqual([...out.px.slice(0, 5)], [2, 12, 24, 34, 44]);                       // 0,5: media; mismo hueco con otra partícula o tipo: la de B tal cual; la nueva: B
  assert.equal(out.py[0], 4);
  assert.equal(out.kind[3], 1);
  P.interpSnap(A, B, 0, out); assert.deepEqual([...out.px.slice(0, 2)], [0, 10]);        // alpha 0 = instantánea anterior
  P.interpSnap(A, B, 1, out); assert.deepEqual([...out.px.slice(0, 2)], [4, 14]);        // alpha 1 = la última
  P.interpSnap(null, B, 0.3, out); assert.equal(out.px[0], 4);                           // sin anterior: la última
  // una partícula compactada (los índices cambian pero el id no): no se interpola con la del mismo hueco
  const C = mk([4, 24, 34], [1, 3, 4], [0, 0, 0]);
  P.interpSnap(B, C, 0.5, out);
  assert.equal(out.px[1], 24);                                                           // hueco 1: antes pid 2 (x 14), ahora pid 3 -> sin mezcla
});

test('el módulo entero con Worker: se activa, dibuja agua, Vaciar y el interruptor funcionan, y se apaga limpio', () => {
  const t = setup({ worker: true });
  t.frame(2);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(200);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(60);
  assert.equal(t.workers.length, 1, 'se crea un Worker');
  assert.match(t.diag(), /simulación: hilo aparte/);
  const n = Number(/partículas (\d+)\//.exec(t.diag())?.[1]);
  assert.ok(n > 100, `partículas ${n}`);
  assert.ok(t.stats.uploads > 20, 'se dibuja agua de los datos del Worker');
  // pasar al hilo principal con el interruptor (se pierde el agua, se conserva el módulo)
  t.toggle('fl-thread');
  assert.equal(t.workers[0].terminated, true); assert.ok(t.revoked.length >= 1, 'la URL del Blob se libera');
  t.frame(30);
  assert.match(t.diag(), /simulación: hilo principal \(elegido\)/);
  // y de vuelta
  t.toggle('fl-thread');
  t.frame(5);
  assert.equal(t.workers.length, 2);
  t.frame(30);
  assert.match(t.diag(), /simulación: hilo aparte/);
  t.click('Vaciar'); t.frame(30);
  assert.equal(Number(/partículas (\d+)\//.exec(t.diag())?.[1]), 0);
  assert.deepEqual(t.writes, [], 'nada escrito en los sprites del cliente');
  for (const f of t.cleanups.slice().reverse()) f();
  assert.equal(t.workers[1].terminated, true, 'al apagar el módulo se termina el Worker');
  assert.ok(t.revoked.length >= 2);
});

test('si el Worker falla a mitad, el módulo sigue en el hilo principal y lo dice', () => {
  const t = setup({ worker: true });
  t.frame(3);
  t.workers[0].onerror({ message: 'bloqueado por la CSP' });                            // el navegador lo rechaza después de crearlo
  t.frame(30);
  assert.match(t.diag(), /simulación: hilo principal \(sin Worker: error del Worker: bloqueado por la CSP\)/);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(120);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(5);
  assert.ok(Number(/partículas (\d+)\//.exec(t.diag())?.[1]) > 50, 'sigue vertiendo agua en el hilo principal');
});
