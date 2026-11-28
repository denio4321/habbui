// node --test examples/modules/fluidos.render.test.mjs
// Prueba de humo del módulo entero con un Pixi falso: agua de verdad (partículas), borradores 'erase' y, sobre todo,
// que NUNCA se escribe nada en los sprites del cliente (ni alpha, ni visible, ni transformación, ni textura).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { setup } from './fluidos.harness.mjs';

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

test('dos fluidos juntos: la frontera es un contorno continuo, no franjas por banda; cada partícula conserva su tipo', () => {
  const t = setup();
  t.frame(2);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(220);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.click('Lava');
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(3, 2) });
  t.frame(220);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(3, 2) });
  t.frame(200);
  // se compone la imagen final: cada banda en su sitio y por orden de profundidad, como hace el render a textura
  const scene = t.stats.renders.at(-1).container;
  const bandsNow = scene.children.filter((c) => c.texture?.cv?.img && c.visible !== false).sort((a, b) => a.zIndex - b.zIndex);
  assert.ok(bandsNow.length > 3, `bandas con agua: ${bandsNow.length}`);
  const img = new Map();
  for (const b of bandsNow) {
    const { data, width, height } = b.texture.cv.img;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4, r = data[o], g = data[o + 1], bl = data[o + 2], a = data[o + 3];
      if (!a) continue;
      img.set(`${(b.px ?? 0) + x},${(b.py ?? 0) + y}`, r > bl + 40 && r > 0x60 ? 'L' : bl > r + 40 ? 'A' : '.');
    }
  }
  const rows = new Map();
  for (const [k, v] of img) { if (v === '.') continue; const [x, y] = k.split(',').map(Number); (rows.get(y) ?? rows.set(y, []).get(y)).push([x, v]); }
  let lava = 0, water = 0, bad = 0, total = 0;
  for (const r of rows.values()) {
    r.sort((a, b) => a[0] - b[0]);
    let sw = 0;
    for (let i = 0; i < r.length; i++) { if (r[i][1] === 'L') lava++; else water++; if (i && r[i][1] !== r[i - 1][1]) sw++; }
    total++; if (sw > 3) bad++;
  }
  assert.ok(lava > 200 && water > 200, `lava ${lava}, agua ${water}`);
  assert.ok(bad / total < 0.1, `filas con franjas (más de 3 cambios de fluido): ${bad} de ${total}`);
  assert.deepEqual(t.writes, []);
});

test('Vaciar reinicia la calidad adaptativa y el tope se recupera', () => {
  const t = setup();
  t.frame(2);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(120);
  t.setSlow(25);                                                   // máquina lentísima: cada lectura del reloj cuesta 25 ms
  t.frame(160);
  t.setSlow(0);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(2);
  const heavy = t.diag();
  const cap = (s) => Number(/partículas \d+\/(\d+)/.exec(s)?.[1]);
  assert.ok(cap(heavy) < 4000, `el tope baja con carga: ${heavy}`);
  assert.match(heavy, /calidad 2×/);
  // Vaciar: todo vuelve a los valores de partida
  t.click('Vaciar');
  t.setNow(t.now() + 400);
  t.frame(3);
  const after = t.diag();
  assert.ok(cap(after) >= 4000 && cap(after) <= 4400, `tope de partida tras Vaciar: ${after}`);
  assert.match(after, /\(it 3\)/);
  assert.match(after, /calidad 1×/);
  // y con coste bajo sigue subiendo de forma constante hasta el máximo (cada ventana de 1,5 s)
  for (let k = 0; k < 14; k++) { t.setNow(t.now() + 1600); t.frame(1); }
  assert.equal(cap(t.diag()), 8000, t.diag());
});

test('bandas sucias: el agua asentada no sube ninguna textura; si algo cambia, solo se repintan las bandas afectadas', () => {
  const t = setup();
  t.frame(2);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(50);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(900);                                                     // se asienta y converge el suavizado temporal
  const u0 = t.stats.uploads;
  t.setNow(t.now() + 5000);
  t.frame(180);                                                     // varios segundos con el agua quieta
  assert.equal(t.stats.uploads - u0, 0, 'el agua quieta no sube texturas');
  const renders0 = t.stats.renders.length;
  t.frame(10);
  assert.ok(t.stats.renders.length - renders0 >= 10, 'la escena (borradores) sí se renderiza cada fotograma');
  // un chorro nuevo: se vuelven a subir texturas
  const u1 = t.stats.uploads;
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(30);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  assert.ok(t.stats.uploads - u1 > 0);
  assert.deepEqual(t.writes, []);
});

test('caché de borradores: con la escena quieta no se vuelve a agrupar; si algo se mueve, sí', () => {
  const t = setup();
  t.frame(2);
  const at = (x, y) => ({ clientX: t.g.ox + (x - y) * 32, clientY: t.g.oy + (x + y + 1) * 16 });
  t.fire('pointerdown', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(80);
  t.fire('pointerup', { button: 0, shiftKey: true, target: t.CANVAS, ...at(2, 2) });
  t.frame(5);
  const reads = t.stats.boundsReads;
  t.frame(40);
  assert.equal(t.stats.boundsReads, reads, 'sin cambios en la escena no se miden cajas (ni se reagrupa)');
  assert.ok(t.stats.renders.at(-1).kids.some((k) => k.blend === 'erase'), 'pero los borradores siguen ahí y se renderizan');
  // algo se mueve (p. ej. el avatar o un mueble animado): se rehace la agrupación
  Reflect.set(t.tvA.worldTransform, 'tx', t.tvA.worldTransform.tx + 8);
  t.frame(2);
  assert.ok(t.stats.boundsReads > reads, 'se vuelve a agrupar cuando la firma cambia');
});
