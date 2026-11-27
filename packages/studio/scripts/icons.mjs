// Iconos de Habbui en pixel art, sin dependencias: un bloque isométrico 2:1 (como un furni de Habbo)
// con un conector encima, como una pieza de construcción: se encaja (plug and play).
// Se dibuja píxel a píxel a 16 y 32 px y se amplía sin suavizado a 48 y 128.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const C = {
  outline: [27, 31, 75],
  top: [148, 170, 255],
  edge: [199, 211, 255],   // brillo en las aristas de arriba
  left: [92, 112, 230],
  right: [58, 72, 170],
  crease: [44, 54, 140],   // arista vertical del frente
  panel: [238, 242, 255],
  panelShade: [112, 136, 240],
};

/** Rejilla N×N con el bloque. Devuelve una matriz de colores (o null = transparente). */
export function drawCube(N) {
  const cx = N / 2, w = N / 2 - 2, hh = w / 2;     // media anchura, media altura (2:1)
  const top = 2, mid = top + hh, side = Math.round(N * 0.42);
  const inPoly = (x, y, p) => {
    let c = false;
    for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
      const [xi, yi] = p[i], [xj, yj] = p[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const topF = [[cx, top], [cx + w, mid], [cx, mid + hh], [cx - w, mid]];
  const leftF = [[cx - w, mid], [cx, mid + hh], [cx, mid + hh + side], [cx - w, mid + side]];
  const rightF = [[cx, mid + hh], [cx + w, mid], [cx + w, mid + side], [cx, mid + hh + side]];
  const face = (x, y) => (inPoly(x, y, topF) ? 'top' : inPoly(x, y, leftF) ? 'left' : inPoly(x, y, rightF) ? 'right' : null);

  const g = Array.from({ length: N }, (_, y) => Array.from({ length: N }, (_, x) => face(x + 0.5, y + 0.5)));
  const at = (x, y) => (x < 0 || y < 0 || x >= N || y >= N ? null : g[y][x]);
  const out = g.map((row, y) => row.map((f, x) => {
    if (!f) return null;
    // Contorno: borde exterior del bloque.
    if (!at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1)) return C.outline;
    if (f === 'top') {
      // Brillo donde la cara de arriba se encuentra con los lados.
      if (at(x, y + 1) && at(x, y + 1) !== 'top') return C.edge;
      return C.top;
    }
    if (f === 'left') return x === Math.floor(cx) - 1 ? C.crease : C.left;
    return x === Math.floor(cx) ? C.crease : C.right;
  }));

  // Conector encima: un saliente cilíndrico en la cara de arriba, como el de una pieza de
  // construcción. Dice "esto se encaja" (plug and play) sin dejar de ser un bloque de Habbo.
  const rx = N >= 32 ? 5 : 3, ry = rx / 2, hgt = N >= 32 ? 2 : 1, base = mid + (N >= 32 ? 1 : 0.5);
  const inE = (px, py, cy) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1;
  const cap = (x, y) => inE(x + 0.5, y + 0.5, base - hgt);
  const stud = (x, y) => { for (let t = 0; t <= hgt; t++) if (inE(x + 0.5, y + 0.5 - t, base - hgt)) return true; return false; };
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (!stud(x, y)) continue;
    const edge = !stud(x - 1, y) || !stud(x + 1, y) || !stud(x, y - 1) || !stud(x, y + 1);
    if (edge) out[y][x] = C.outline;
    else if (cap(x, y)) out[y][x] = C.edge;                         // tapa clara
    else out[y][x] = x + 0.5 < cx ? C.left : C.right;                 // lateral del cilindro
  }
  return out;
}

// ---------- PNG ----------
const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = (b) => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
export function png(grid, scale = 1) {
  const n = grid.length, size = n * scale;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const c = grid[Math.floor(y / scale)][Math.floor(x / scale)];
    if (!c) continue;
    const i = y * (size * 4 + 1) + 1 + x * 4;
    raw[i] = c[0]; raw[i + 1] = c[1]; raw[i + 2] = c[2]; raw[i + 3] = 255;
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** SVG con un rect por píxel (para la web: nítido a cualquier tamaño). */
export function svg(grid) {
  const n = grid.length;
  const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  let rects = '';
  grid.forEach((row, y) => row.forEach((c, x) => { if (c) rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${hex(c)}"/>`; }));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges">${rects}</svg>\n`;
}

/** Escribe 16/32/48/128 px y el SVG en `dir`. */
export function generateIcons(dir = 'icons') {
  mkdirSync(dir, { recursive: true });
  const g16 = drawCube(16), g32 = drawCube(32);
  writeFileSync(`${dir}/16.png`, png(g16));
  writeFileSync(`${dir}/32.png`, png(g32));
  writeFileSync(`${dir}/48.png`, png(g16, 3));
  writeFileSync(`${dir}/128.png`, png(g32, 4));
  writeFileSync(`${dir}/icon.svg`, svg(g32));
}

// `node scripts/icons.mjs` (npm run icons)
if (process.argv[1] && /icons\.mjs$/.test(process.argv[1])) {
  generateIcons();
  console.log('iconos generados en icons/');
}
