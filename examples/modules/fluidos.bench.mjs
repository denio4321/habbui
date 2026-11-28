// node examples/modules/fluidos.bench.mjs [objetivo=4000] [archivo.js]
// Banco de medidas del módulo entero con un Pixi falso: vierte hasta N partículas y mide el coste por fotograma (ms reales
// de JavaScript; el coste de GPU y de subida de texturas no está incluido) con el desglose por etapas del propio módulo.
import { setup } from './fluidos.harness.mjs';

const target = Number(process.argv[2] ?? 4000), src = process.argv[3];
const worker = process.env.WORKER === '1';                      // WORKER=1: la simulación va en el Worker falso y se cuenta aparte
const t = setup({ src, realClock: true, worker, storage: { caudal: 8, adaptativo: false, tope: 9000 } });
t.frame(2);
const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (y + x + 1) * 16 });
t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
let n = 0;
const num = (s, re) => Number(re.exec(s)?.[1] ?? NaN);
while (n < target && t.frameCount() < 6000) { t.frame(10); n = num(t.diag(), /partículas (\d+)\//); }
t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
const phase = (label, frames) => {
  const u0 = t.stats.uploads, m0 = t.ms(), t0 = process.hrtime.bigint();
  t.frame(frames);
  const ms = Number(process.hrtime.bigint() - t0) / 1e6 / frames, m1 = t.ms();
  const split = worker ? ` (hilo principal ${((m1.main - m0.main) / frames).toFixed(2)} + Worker ${((m1.worker - m0.worker) / frames).toFixed(2)})` : '';
  console.log(`${label.padEnd(30)} ${ms.toFixed(2)} ms/fotograma${split} · subidas ${t.stats.uploads - u0} · ${t.diag().split('\n').filter((l) => /^(partículas|sim ms|dibujo ms)/.test(l)).join(' | ')}`);
};
phase('vertiendo/en movimiento', 120);
phase('asentándose', 300);
phase('en reposo', 300);
// un chorro pequeño sobre la piscina ya asentada (el resto de la piscina debería seguir dormida)
t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(4, 1) });
t.frame(12);
t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(4, 1) });
phase('chorro sobre piscina asentada', 90);
