// node examples/modules/fluidos.pixeldiff.mjs <A.js> <B.js> [fotogramas=400]
// Compara el dibujo de dos versiones del módulo con el mismo vertido y el mismo azar: compone las bandas de agua finales
// (como hace el render a textura) y da la diferencia media por píxel. Para aislar el dibujo, usa versiones con la misma simulación.
import { setup } from './fluidos.harness.mjs';

const [, , A, B, frames = '400'] = process.argv;
function seeded() { let a = 987654321; Math.random = () => (a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296; }
function compose(src) {
  seeded();
  const t = setup({ src });
  t.frame(2);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(Number(frames));
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(200);
  const scene = t.stats.renders.at(-1).container;
  const bands = scene.children.filter((c) => c.texture?.cv?.img && c.visible !== false).sort((a, b) => a.zIndex - b.zIndex);
  const img = new Map();
  for (const b of bands) {
    const { data, width, height } = b.texture.cv.img;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (data[o + 3]) img.set(`${(b.px ?? 0) + x},${(b.py ?? 0) + y}`, [data[o], data[o + 1], data[o + 2], data[o + 3]]);
    }
  }
  return img;
}
const a = compose(A), b = compose(B);
let both = 0, onlyA = 0, onlyB = 0, sum = 0;
for (const [k, v] of a) { const w = b.get(k); if (!w) { onlyA++; continue; } both++; sum += (Math.abs(v[0] - w[0]) + Math.abs(v[1] - w[1]) + Math.abs(v[2] - w[2]) + Math.abs(v[3] - w[3])) / 4; }
for (const k of b.keys()) if (!a.has(k)) onlyB++;
console.log(`píxeles A ${a.size}, B ${b.size}, en ambos ${both}, solo A ${onlyA}, solo B ${onlyB}; diferencia media por canal en los comunes: ${(sum / Math.max(1, both)).toFixed(2)} / 255; cobertura distinta: ${(((onlyA + onlyB) / Math.max(1, a.size)) * 100).toFixed(1)} %`);
