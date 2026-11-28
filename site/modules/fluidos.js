// Fluidos: agua, lava o limo hechos de partículas: llenan la sala, caen por las escaleras y rodean muebles y avatares.
// Todo es local: solo lo ves tú. No envía ningún paquete ni cambia nada para los demás.
//
// Se instala desde el menú de Habbui Studio (Alt+H → Instalar módulo → este archivo, o la URL
// https://habbui.deniolabs.dev/modules/fluidos.js).
//
// Uso: Mayús + clic (o arrastrar) sobre el suelo aplica la herramienta elegida del panel.
// El mapa de alturas lo manda el servidor al entrar en la sala: si el panel dice que aún no lo ha visto,
// sal de la sala y vuelve a entrar.
//
// Estructura: la lógica pura (paquetes, partículas, geometría) está en `Pure` y se exporta para las pruebas
// (fluidos.test.mjs). El resto de setup() solo une eso con el cliente: Pixi, ratón y panel.

const Pure = (function () {
  'use strict';

  // ------------------------------------------------------------------ paquetes (detección por estructura)
  // `b` es el paquete entero: [int longitud][short cabecera][cuerpo]. Nada de esto escribe en `b`.
  const BODY = 6;
  const MAX_DIM = 256;       // lado máximo de sala que aceptamos
  const MAX_H = 50;          // altura máxima razonable (unidades de baldosa)

  const dvOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
  const framed = (b) => b && b.length >= BODY && dvOf(b).getInt32(0) === b.length - 4;

  /** HeightMap: {i ancho}{i total}{short × total}. Altura = (v & 0x3FFF) / 256; v < 0: no es baldosa. */
  function detectHeightMap(b) {
    if (!framed(b) || b.length < BODY + 8) return null;
    const dv = dvOf(b);
    const width = dv.getInt32(BODY), total = dv.getInt32(BODY + 4);
    if (width < 1 || width > MAX_DIM || total < 1 || total > MAX_DIM * MAX_DIM || total % width !== 0) return null;
    const height = total / width;
    if (height > MAX_DIM || b.length - BODY !== 8 + 2 * total) return null;
    const raw = new Int16Array(total);
    let open = 0;
    for (let i = 0; i < total; i++) {
      const v = dv.getInt16(BODY + 8 + 2 * i);
      raw[i] = v;
      if (v < 0) continue;
      if ((v & 0x3fff) > MAX_H * 256) return null;
      open++;
    }
    if (!open) return null;
    return { width, height, raw };
  }

  /** Altura de apilado de un valor del mapa; NaN si no es baldosa. */
  const heightOf = (v) => (v < 0 ? NaN : (v & 0x3fff) / 256);

  /** Forma floja de HeightMapUpdate ({b n}{(b x)(b y)(short v) × n}): lo que SIEMPRE cumple uno de verdad. */
  function updateShape(b) {
    if (!framed(b)) return false;
    const len = b.length - BODY;
    return len >= 5 && len === 1 + 4 * b[BODY];
  }

  /** HeightMapUpdate con las coordenadas dentro del mapa conocido y la baldosa existente. */
  function detectHeightMapUpdate(b, map) {
    if (!map || !updateShape(b)) return null;
    const dv = dvOf(b), n = b[BODY], changes = [];
    for (let k = 0; k < n; k++) {
      const o = BODY + 1 + 4 * k, x = b[o], y = b[o + 1], v = dv.getInt16(o + 2);
      if (x >= map.width || y >= map.height) return null;
      if (map.raw[y * map.width + x] < 0) return null;       // solo cambian baldosas que ya existen
      if (v >= 0 && (v & 0x3fff) > MAX_H * 256) return null;
      changes.push({ x, y, v });
    }
    return { changes };
  }

  const CH_VOID = -1;
  function floorCharHeight(c) {
    if (c >= 48 && c <= 57) return c - 48;              // 0-9
    if (c === 120 || c === 88) return CH_VOID;          // x: no hay baldosa
    if (c >= 97 && c <= 122) return c - 97 + 10;        // a-z
    if (c >= 65 && c <= 90) return c - 65 + 10;
    return CH_VOID;
  }

  /**
   * FloorHeightMap: contiene un string de filas separadas por \r (o \n) con [0-9a-zA-Z]; 0-9 a-z alturas, x vacío.
   * Se busca el string en CUALQUIER desfase del cuerpo (prefijo de longitud de 2 bytes) y puede haber más datos detrás.
   * Devuelve también `offset`. Con `map`, exige que las dimensiones coincidan con el mapa de alturas.
   */
  function detectFloorMap(b, map) {
    if (!framed(b)) return null;
    const bodyLen = b.length - BODY;
    if (bodyLen < 7) return null;
    const dv = dvOf(b);
    const ok = (c) => c === 13 || c === 10 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
    for (let off = 0; off + 2 + 5 <= bodyLen; off++) {
      const len = dv.getUint16(BODY + off), end = off + 2 + len;
      if (len < 5 || end > bodyLen || !ok(b[BODY + off + 2])) continue;
      let s = '', good = true;
      for (let i = 0; i < len; i++) { const c = b[BODY + off + 2 + i]; if (!ok(c)) { good = false; break; } s += String.fromCharCode(c); }
      if (!good) continue;
      const rows = s.split(/\r\n|\r|\n/);
      if (rows[rows.length - 1] === '') rows.pop();
      if (rows.length < 2 || rows.some((r) => r.length === 0)) continue;
      const width = rows[0].length;
      if (rows.some((r) => r.length !== width) || width > MAX_DIM || rows.length > MAX_DIM || width * rows.length < 4) continue;
      if (map && (map.width !== width || map.height !== rows.length)) continue;
      const heights = new Float32Array(width * rows.length);
      let open = 0;
      for (let y = 0; y < rows.length; y++) for (let x = 0; x < width; x++) {
        const h = floorCharHeight(rows[y].charCodeAt(x));
        heights[y * width + x] = h < 0 ? NaN : h;
        if (h >= 0) open++;
      }
      if (!open) continue;
      return { width, height: rows.length, heights, offset: off };
    }
    return null;
  }

  /**
   * Users (entrada de entidades): {i n} n × {i id, S nombre, S lema, S figura, i índice, i x, i y, S z, i cuerpo, i tipo, …según tipo}.
   * Ocupa el cuerpo entero. Sirve para saber dónde están los avatares nada más entrar. Devuelve [{ index, x, y, z, name }].
   */
  function detectUsers(b, map) {
    if (!framed(b) || b.length < BODY + 4 + 24) return null;
    const dv = dvOf(b), end = b.length;
    let p = BODY;
    const bad = new Error('x');
    const i32 = () => { if (p + 4 > end) throw bad; const v = dv.getInt32(p); p += 4; return v; };
    const u8 = () => { if (p + 1 > end) throw bad; return b[p++]; };
    const str = () => {
      if (p + 2 > end) throw bad;
      const l = dv.getUint16(p);
      if (p + 2 + l > end || l > 200) throw bad;
      let s = '';
      for (let k = 0; k < l; k++) { const c = b[p + 2 + k]; if (c < 32 || c === 127) throw bad; s += String.fromCharCode(c); }
      p += 2 + l;
      return s;
    };
    try {
      const n = i32();
      if (n < 1 || n > 300) return null;
      const out = [];
      for (let k = 0; k < n; k++) {
        i32(); const name = str(); str(); str();
        const index = i32(), x = i32(), y = i32(), zs = str();
        if (index < 0 || x < 0 || y < 0 || x >= (map ? map.width : MAX_DIM) || y >= (map ? map.height : MAX_DIM) || !/^-?\d{1,3}(\.\d{1,4})?$/.test(zs)) return null;
        const face = i32(), type = i32();
        if (face < 0 || face > 7) return null;
        if (type === 1) { str(); i32(); i32(); str(); str(); i32(); u8(); i32(); }
        else if (type === 2) { i32(); i32(); str(); i32(); for (let q = 0; q < 6; q++) u8(); i32(); str(); }
        else if (type === 4) { str(); i32(); str(); const m = i32(); if (m < 0 || m > 200 || p + 2 * m > end) return null; p += 2 * m; }
        else return null;
        out.push({ index, x, y, z: parseFloat(zs), name });
      }
      return p === end ? out : null;
    } catch { return null; }
  }

  /**
   * UserUpdate: {i n} n × {(i índice)(i x)(i y)(S z)(i cabeza)(i cuerpo)(i ?)(S acciones)}; ocupa el cuerpo entero.
   * Devuelve [{ index, x, y, z, action, moving, posture, mvx, mvy }] (mv = baldosa a la que va).
   */
  function detectUserUpdate(b, map) {
    if (!framed(b) || b.length < BODY + 4 + 8) return null;
    const dv = dvOf(b), end = b.length;
    let p = BODY;
    const n = dv.getInt32(p); p += 4;
    if (n < 1 || n > 500) return null;
    const str = () => {
      if (p + 2 > end) return null;
      const len = dv.getUint16(p);
      if (p + 2 + len > end) return null;
      let s = '';
      for (let i = 0; i < len; i++) { const c = b[p + 2 + i]; if (c < 32 || c > 126) return null; s += String.fromCharCode(c); }
      p += 2 + len;
      return s;
    };
    const out = [];
    for (let k = 0; k < n; k++) {
      if (p + 12 > end) return null;
      const index = dv.getInt32(p), x = dv.getInt32(p + 4), y = dv.getInt32(p + 8); p += 12;
      if (index < 0 || x < 0 || y < 0 || x >= (map ? map.width : MAX_DIM) || y >= (map ? map.height : MAX_DIM)) return null;
      const zs = str();
      if (zs === null || !/^-?\d{1,3}(\.\d{1,4})?$/.test(zs)) return null;
      if (p + 12 > end) return null;
      const head = dv.getInt32(p), body = dv.getInt32(p + 4); p += 12;
      if (head < 0 || head > 7 || body < 0 || body > 7) return null;
      const action = str();
      if (action === null) return null;
      const mv = /(?:^|\/)mv (\d+),(\d+),(-?\d+(?:\.\d+)?)/.exec(action);
      out.push({ index, x, y, z: parseFloat(zs), action, moving: /(^|\/)mv /.test(action), posture: /(^|\/)(sit|lay) /.test(action),
        mvx: mv ? +mv[1] : x, mvy: mv ? +mv[2] : y });
    }
    return p === end ? out : null;
  }

  // ------------------------------------------------------------------ geometría
  // Pantalla = origen + s·((x − y)·32, (x + y)·16 − z·zk), con zk = 32 px por unidad de altura (zoom 1).
  // geo = { ox, oy, s, zk }. Las esquinas de la baldosa (x, y) van de (x, y) a (x + 1, y + 1).
  const TW = 32, TH = 16, ZK = 32;

  function project(g, x, y, z) {
    return { x: g.ox + g.s * (x - y) * TW, y: g.oy + g.s * ((x + y) * TH - z * g.zk) };
  }
  /** Coordenadas de baldosa (fraccionarias) del punto de pantalla suponiendo que está a altura z. */
  function unproject(g, sx, sy, z) {
    const a = (sx - g.ox) / (TW * g.s), b = ((sy - g.oy) / g.s + z * g.zk) / TH;
    return { x: (a + b) / 2, y: (b - a) / 2 };
  }

  /** ¿Contiene el rombo (a su altura h) de la baldosa (tx, ty) el punto de pantalla? */
  function tileContains(g, tx, ty, h, sx, sy) {
    const c = project(g, tx + 0.5, ty + 0.5, h);
    return Math.abs(sx - c.x) / (TW * g.s) + Math.abs(sy - c.y) / (TH * g.s) <= 1;
  }

  /**
   * Baldosa bajo el punto de pantalla: de las que lo contienen a su altura, la más cercana al espectador (mayor x+y; a igual x+y,
   * la de mayor x, para que el resultado sea siempre el mismo). Con `prev` (la baldosa elegida antes) hay histéresis:
   * mientras el punto siga dentro de su rombo, se mantiene.
   */
  function pickTile(g, W, H, heightAt, maxH, sx, sy, prev) {
    if (prev) { const h = heightAt(prev.x, prev.y); if (h >= 0 && tileContains(g, prev.x, prev.y, h, sx, sy)) return prev; }
    const p = unproject(g, sx, sy, 0), kz = g.zk / ZK;
    let best = null;
    const x1 = Math.floor(p.x + kz * maxH), y1 = Math.floor(p.y + kz * maxH);
    for (let tx = Math.floor(p.x); tx <= x1; tx++) {
      if (tx < 0 || tx >= W) continue;
      for (let ty = Math.floor(p.y); ty <= y1; ty++) {
        if (ty < 0 || ty >= H) continue;
        const h = heightAt(tx, ty);
        if (!(h >= 0)) continue;
        const lo = Math.max((tx - p.x) / kz, (ty - p.y) / kz), hi = Math.min((tx + 1 - p.x) / kz, (ty + 1 - p.y) / kz);
        if (h < lo - 1e-6 || h > hi + 1e-6) continue;
        if (!best || tx + ty > best.x + best.y || (tx + ty === best.x + best.y && tx > best.x)) best = { x: tx, y: ty };
      }
    }
    return best;
  }

  /**
   * Suelo estimado a partir del mapa de apilado cuando no hay FloorHeightMap: el menor apilado de la baldosa y sus vecinas.
   * Quita el efecto de un mueble suelto sobre una baldosa (que de otro modo cuenta como suelo más alto en el ajuste).
   */
  function estimateFloor(W, H, stack) {
    const out = new Float32Array(W * H).fill(NaN);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = stack(x, y);
      if (!(v >= 0)) continue;
      let m = v;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const u = stack(nx, ny);
        if (u >= 0 && u < m) m = u;
      }
      out[y * W + x] = m;
    }
    return out;
  }

  /** Extensión del suelo en unidades de zoom 1: izquierda, derecha y arriba (la parte baja lleva grosor y no se usa). */
  function floorExtents(W, H, heightAt, zk = ZK) {
    let minU = Infinity, maxU = -Infinity, minV = Infinity;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const h = heightAt(x, y);
      if (!(h >= 0)) continue;
      minU = Math.min(minU, (x - y - 1) * TW);
      maxU = Math.max(maxU, (x + 1 - y) * TW);
      minV = Math.min(minV, (x + y) * TH - h * zk);
    }
    return Number.isFinite(minU) ? { minU, maxU, minV } : null;
  }

  /** Ajusta origen y escala a la caja del plano del suelo en pantalla ({left, right, top}). */
  function fitFloor(ext, box, zk = ZK) {
    if (!ext || !(box.right > box.left) || !(ext.maxU > ext.minU)) return null;
    const s = (box.right - box.left) / (ext.maxU - ext.minU);
    return { s, ox: box.left - s * ext.minU, oy: box.top - s * ext.minV, zk };
  }

  const median = (a) => { const v = [...a].sort((p, q) => p - q), n = v.length; return n ? (n % 2 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2) : NaN; };

  // Distancia constante (px a zoom 1) del centro de la baldosa al borde inferior de la caja del avatar. Hay que verlo en vivo.
  const FOOT_DY = 4;

  /**
   * Ajuste con avatares quietos: muestras { x, y, z, cx, bottom } (baldosa de UserUpdate y pie de la caja en pantalla).
   * Con `sHint` solo se ajusta el origen; sin él se estima la escala con la dispersión horizontal (hacen falta ≥ 2 avatares distintos).
   */
  function fitAvatars(samples, sHint, footDy = FOOT_DY, zk = ZK) {
    if (!samples.length) return null;
    let s = sHint;
    if (!(s > 0)) {
      const us = samples.map((m) => (m.x - m.y) * TW), n = samples.length;
      const mu = us.reduce((a, c) => a + c, 0) / n, mx = samples.reduce((a, m) => a + m.cx, 0) / n;
      let num = 0, den = 0;
      samples.forEach((m, i) => { num += (us[i] - mu) * (m.cx - mx); den += (us[i] - mu) ** 2; });
      if (den < 4 * TW * TW) return null;
      s = num / den;
      if (!(s > 0.2 && s < 4)) return null;
    }
    const ox = median(samples.map((m) => m.cx - s * (m.x - m.y) * TW));
    const oy = median(samples.map((m) => m.bottom - footDy * s - s * ((m.x + m.y + 1) * TH - m.z * zk)));
    return { s, ox, oy, zk, n: samples.length };
  }


  /**
   * Un sprite colgado de la pared: su pie, proyectado al suelo, cae fuera de la sala por detrás.
   * Los muebles del suelo (a cualquier altura) caen siempre dentro (z ≥ 0 solo los corre hacia delante).
   */
  function isWallSprite(b, g) {
    const p = unproject(g, b.x + b.width / 2, b.y + b.height, 0);
    return p.x < -0.2 || p.y < -0.2;
  }

  /**
   * Posición (en baldosas, centro) de un avatar interpolada entre pasos: a = { fx, fy, tx, ty, t0, moving }.
   * El cliente tarda unos 500 ms por baldosa.
   */
  function avatarPos(a, now, stepMs = 500) {
    const k = a.moving ? Math.min(1, Math.max(0, (now - a.t0) / stepMs)) : 1;
    return { x: a.fx + (a.tx - a.fx) * k + 0.5, y: a.fy + (a.ty - a.fy) * k + 0.5 };
  }

  // Matrices afines { a, b, c, d, tx, ty } de Pixi.
  function invMat(m) {
    const det = m.a * m.d - m.b * m.c;
    if (!det) return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
    return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det, tx: (m.c * m.ty - m.d * m.tx) / det, ty: (m.b * m.tx - m.a * m.ty) / det };
  }
  /** p ∘ q aplicado en el mismo orden que Pixi: primero q y luego p. Escribe en `out`. */
  function mulMat(p, q, out) {
    const a = p.a * q.a + p.c * q.b, b = p.b * q.a + p.d * q.b, c = p.a * q.c + p.c * q.d, d = p.b * q.c + p.d * q.d;
    const tx = p.a * q.tx + p.c * q.ty + p.tx, ty = p.b * q.tx + p.d * q.ty + p.ty;
    out.a = a; out.b = b; out.c = c; out.d = d; out.tx = tx; out.ty = ty;
    return out;
  }



  // ------------------------------------------------------------------ partículas: fluido por posiciones (PBF)
  // Unidades: baldosas (x, y en el suelo, z hacia arriba, mismo valor que las alturas de Habbo). Cada partícula lleva su propio
  // tipo (Uint8) y NUNCA cambia: ni por fluir, ni por verter otra cosa encima, ni por un avatar.
  const KINDS = 3;                    // 0 agua, 1 lava, 2 limo
  const PH = 0.30;                    // radio de interacción h
  const PS = 0.16;                    // separación de reposo aproximada (fija la densidad de reposo)
  const RP = 0.04;                    // radio de colisión con el terreno
  const GRAV = 9.8;
  const MAXN = 48;                    // vecinas guardadas por partícula
  const NS = 4;                       // muelles por partícula (limo)
  const VMAX = 4;                     // velocidad máxima (baldosas/s)
  const AV_PUSH = 0.06;               // empuje máximo de un avatar por iteración
  const KIND_PARAMS = [
    // xsph: viscosidad; tens: tensión superficial; fric: rozamiento con el suelo (1/s); drag: arrastre (1/s)
    { xsph: 0.05, tens: 3e-4, fric: 0.7, drag: 0.02 },
    { xsph: 0.30, tens: 0, fric: 4, drag: 0.25 },
    { xsph: 0.40, tens: 0, fric: 3, drag: 0.12, spring: true },
  ];
  const H2 = PH * PH;
  const POLY = 315 / (64 * Math.PI * Math.pow(PH, 9));
  const SPIKY = 45 / (Math.PI * Math.pow(PH, 6));
  const poly6 = (r2) => { const d = H2 - r2; return d > 0 ? POLY * d * d * d : 0; };
  // Densidad y esfuerzo de reposo con una red cúbica de paso PS.
  const REST = (() => {
    let rho = 0, g2 = 0;
    for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) for (let c = -4; c <= 4; c++) {
      const r2 = (a * a + b * b + c * c) * PS * PS;
      rho += poly6(r2);
      if (r2 > 0 && r2 < H2) { const r = Math.sqrt(r2), w = SPIKY * (PH - r) * (PH - r); g2 += w * w; }
    }
    return { rho0: rho, g2: g2 / (rho * rho), volume: 1 / rho };
  })();
  const DQ_W = poly6(0.2 * 0.2 * H2);                 // para la presión artificial (tensión)
  const EPS_RELAX = 0.25 * REST.g2;
  const DX4 = [-1, 1, 0, 0], DY4 = [0, 0, -1, 1];

  class Water {
    constructor(W, H, max = 8000) {
      this.W = W; this.H = H; this.max = max; this.cap = 4000;
      this.floor = new Float32Array(W * H).fill(NaN);
      this.top = new Float32Array(W * H).fill(Infinity);      // altura sólida de cada baldosa (suelo o furni); Infinity = vacío
      const F = () => new Float32Array(max);
      this.px = F(); this.py = F(); this.pz = F(); this.qx = F(); this.qy = F(); this.qz = F();
      this.vx = F(); this.vy = F(); this.vz = F(); this.dx = F(); this.dy = F(); this.dz = F(); this.lam = F();
      this.tvx = F(); this.tvy = F(); this.tvz = F();
      this.wr = F(); this.wvx = F(); this.wvy = F(); this.wvz = F();     // aportación de las paredes a la densidad
      this.kind = new Uint8Array(max); this.alive = new Uint8Array(max); this.contact = new Uint8Array(max); this.pushed = new Uint8Array(max);
      this.nbc = new Uint8Array(max);                          // nº de vecinas (para el spray)
      this.nbl = new Int32Array(max * MAXN);
      this.spj = new Int32Array(max * NS).fill(-1); this.spl = new Float32Array(max * NS);
      this.remap = new Int32Array(max);
      this.n = 0; this.removed = false; this.slimeCount = 0;
      this.sources = []; this.drains = [];                     // { x, y, rate, kind, acc } / { x, y }
      this.av = [];                                            // cápsulas: { x, y, z, r, h }
      this.visc = 1;                                           // multiplicador de viscosidad
      this.iters = 3;
      this.awake = false; this.quiet = 0;
      this.maxV = 0; this.avgV = 0;
      this.gx = 1; this.gy = 1; this.gz = 1; this.gridDirty = true;
      this.cellStart = new Int32Array(2); this.cur = new Int32Array(2); this.order = new Int32Array(max); this.cellOf = new Int32Array(max);
    }

    // ---- terreno
    /** floor NaN: no hay baldosa (columna sólida). top: altura de lo que bloquea (suelo, o apilado si los furnis son sólidos). */
    setTile(x, y, floor, top) {
      if (x < 0 || y < 0 || x >= this.W || y >= this.H) return;
      const k = y * this.W + x;
      if (!(floor >= 0)) { this.floor[k] = NaN; this.top[k] = Infinity; }
      else { this.floor[k] = floor; this.top[k] = Math.max(floor, top >= 0 ? top : floor); }
      this.gridDirty = true; this.wake();
    }
    topAt(x, y) { return x < 0 || y < 0 || x >= this.W || y >= this.H ? Infinity : this.top[y * this.W + x]; }
    wake() { this.quiet = 0; this.awake = true; }

    // ---- partículas
    spawn(x, y, z, vx, vy, vz, kind) {
      if (this.n >= this.max || this.n >= this.cap) return -1;
      const i = this.n++;
      this.px[i] = x; this.py[i] = y; this.pz[i] = z; this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
      this.kind[i] = kind; this.alive[i] = 1; if (kind === 2) this.slimeCount++;
      const b = i * NS; for (let s = 0; s < NS; s++) { this.spj[b + s] = -1; }
      this.wake();
      return i;
    }
    kill(i) { this.alive[i] = 0; this.removed = true; }
    /** Quita las partículas dentro de un cilindro (desagüe). Devuelve cuántas. */
    drainAt(x, y, rad, zMax) {
      let c = 0;
      for (let i = 0; i < this.n; i++) {
        if (!this.alive[i]) continue;
        const dx = this.px[i] - x, dy = this.py[i] - y;
        if (dx * dx + dy * dy < rad * rad && this.pz[i] < zMax) { this.kill(i); c++; }
      }
      if (c) this.wake();
      return c;
    }
    /** Vacía TODO: partículas, fuentes, desagües y cápsulas de avatares. */
    clear() {
      this.n = 0; this.removed = false; this.slimeCount = 0; this.sources = []; this.drains = []; this.av = [];
      this.awake = false; this.quiet = 0; this.maxV = this.avgV = 0;
    }
    setAvatars(list) { this.av = list; }
    addSource(x, y, rate, kind) { this.sources = this.sources.filter((s) => s.x !== x || s.y !== y); this.sources.push({ x, y, rate, kind, acc: 0 }); this.wake(); }
    addDrain(x, y) { if (!this.drains.some((d) => d.x === x && d.y === y)) this.drains.push({ x, y }); this.wake(); }
    removeAt(x, y) {
      const n = this.sources.length + this.drains.length;
      this.sources = this.sources.filter((s) => s.x !== x || s.y !== y); this.drains = this.drains.filter((d) => d.x !== x || d.y !== y);
      return n !== this.sources.length + this.drains.length;
    }
    hasSource(x, y) { return this.sources.some((s) => s.x === x && s.y === y); }
    hasDrain(x, y) { return this.drains.some((d) => d.x === x && d.y === y); }
    maxZ() { let m = -Infinity; for (let i = 0; i < this.n; i++) if (this.alive[i] && this.pz[i] > m) m = this.pz[i]; return m; }
    countKind(k) { let c = 0; for (let i = 0; i < this.n; i++) if (this.alive[i] && this.kind[i] === k) c++; return c; }

    // ---- colisiones
    /** Saca la partícula i (posición q) del terreno y de los avatares. */
    _col(i) {
      let x = this.qx[i], y = this.qy[i], z = this.qz[i];
      const rp = RP;
      this.contact[i] = 0;
      for (let it = 0; it < 4; it++) {
        const tx = Math.floor(x), ty = Math.floor(y), top = this.topAt(tx, ty);
        if (!(z < top + rp)) break;
        let best = top === Infinity ? Infinity : top + rp - z, dir = 4;
        for (let d = 0; d < 4; d++) {
          const tn = this.topAt(tx + DX4[d], ty + DY4[d]);
          if (tn === Infinity ? false : (top === Infinity || tn + rp <= z + 1e-6)) {
            const dist = d === 0 ? x - tx : d === 1 ? tx + 1 - x : d === 2 ? y - ty : ty + 1 - y;
            if (dist + rp < best) { best = dist + rp; dir = d; }
          }
        }
        if (dir === 4) {
          if (best === Infinity) { if (!this._rescue(i)) return; x = this.qx[i]; y = this.qy[i]; z = this.qz[i]; continue; }
          z = top + rp;
        } else if (dir === 0) x = tx - rp; else if (dir === 1) x = tx + 1 + rp; else if (dir === 2) y = ty - rp; else y = ty + 1 + rp;
      }
      // margen con paredes más altas que la partícula
      const tx = Math.floor(x), ty = Math.floor(y);
      for (let d = 0; d < 4; d++) {
        const tn = this.topAt(tx + DX4[d], ty + DY4[d]);
        if (tn > z - rp * 0.25) {
          if (d === 0) { if (x - tx < rp) x = tx + rp; } else if (d === 1) { if (tx + 1 - x < rp) x = tx + 1 - rp; }
          else if (d === 2) { if (y - ty < rp) y = ty + rp; } else if (ty + 1 - y < rp) y = ty + 1 - rp;
        }
      }
      if (z - this.topAt(Math.floor(x), Math.floor(y)) < rp * 1.6) this.contact[i] = 1;
      // avatares: cápsulas verticales; se empuja poco y de forma suave
      for (let a = 0; a < this.av.length; a++) {
        const c = this.av[a];
        if (z < c.z - rp || z > c.z + c.h + rp) continue;
        const dx = x - c.x, dy = y - c.y, d2 = dx * dx + dy * dy, R = c.r + rp;
        if (d2 >= R * R) continue;
        const d = Math.sqrt(d2) || 1e-6, push = Math.min(R - d, AV_PUSH);
        x += (d2 > 1e-10 ? dx / d : 1) * push; y += (d2 > 1e-10 ? dy / d : 0) * push;
        this.pushed[i] = 1;
      }
      this.qx[i] = x; this.qy[i] = y; this.qz[i] = z;
    }
    _rescue(i) {
      const tx = Math.floor(this.qx[i]), ty = Math.floor(this.qy[i]);
      for (let r = 1; r <= 4; r++) for (let a = -r; a <= r; a++) for (let b = -r; b <= r; b++) {
        if (Math.max(Math.abs(a), Math.abs(b)) !== r) continue;
        const t = this.topAt(tx + a, ty + b);
        if (t < Infinity) { this.qx[i] = tx + a + 0.5; this.qy[i] = ty + b + 0.5; this.qz[i] = t + RP + 0.01; return true; }
      }
      this.kill(i);
      return false;
    }

    /**
     * Las paredes, el suelo y los muebles cuentan como vecinas fijas: densidad extra cerca de ellos y gradiente hacia fuera.
     * Sin esto las partículas se amontonan contra las paredes. Escribe wr / wvx / wvy / wvz de la partícula i.
     */
    _wall(i) {
      const x = this.qx[i], y = this.qy[i], z = this.qz[i], rho0 = REST.rho0;
      let r = 0, gx = 0, gy = 0, gz = 0;
      const tx = Math.floor(x), ty = Math.floor(y), top = this.topAt(tx, ty);
      const dfl = z - top;
      if (dfl < PH && top < Infinity) { const u = Math.max(0, dfl) / PH, k = (1 - u); r += 0.5 * k * k * k; gz += 1.5 * k * k / PH; }
      for (let d = 0; d < 4; d++) {
        const tn = this.topAt(tx + DX4[d], ty + DY4[d]);
        if (!(tn > z + RP * 0.5)) continue;
        const dist = d === 0 ? x - tx : d === 1 ? tx + 1 - x : d === 2 ? y - ty : ty + 1 - y;
        if (dist >= PH) continue;
        const k = 1 - Math.max(0, dist) / PH, g = 1.5 * k * k / PH;
        r += 0.5 * k * k * k;
        if (d === 0) gx += g; else if (d === 1) gx -= g; else if (d === 2) gy += g; else gy -= g;
      }
      this.wr[i] = r * rho0; this.wvx[i] = gx * rho0; this.wvy[i] = gy * rho0; this.wvz[i] = gz * rho0;
    }

    // ---- rejilla espacial (hash por celdas de tamaño h) y vecinas
    _prepGrid() {
      let zt = 1;
      for (let k = 0; k < this.top.length; k++) { const t = this.top[k]; if (t < Infinity && t > zt) zt = t; }
      this.gx = Math.ceil(this.W / PH) + 3; this.gy = Math.ceil(this.H / PH) + 3; this.gz = Math.ceil((zt + 8) / PH) + 3;
      const nc = this.gx * this.gy * this.gz;
      if (this.cellStart.length < nc + 1) { this.cellStart = new Int32Array(nc + 1); this.cur = new Int32Array(nc + 1); }
      this.gridDirty = false;
    }
    cellIndex(x, y, z) {
      const cx = Math.min(this.gx - 1, Math.max(0, Math.floor(x / PH) + 1)), cy = Math.min(this.gy - 1, Math.max(0, Math.floor(y / PH) + 1)), cz = Math.min(this.gz - 1, Math.max(0, Math.floor(z / PH) + 1));
      return (cz * this.gy + cy) * this.gx + cx;
    }
    /** Construye la rejilla y las listas de vecinas con las posiciones predichas q. */
    _neighbors() {
      if (this.gridDirty) this._prepGrid();
      const n = this.n, nc = this.gx * this.gy * this.gz, st = this.cellStart, cur = this.cur, cellOf = this.cellOf, order = this.order;
      const { qx, qy, qz, nbl, nbc } = this;
      st.fill(0, 0, nc + 1);
      for (let i = 0; i < n; i++) { const c = this.cellIndex(qx[i], qy[i], qz[i]); cellOf[i] = c; st[c + 1]++; }
      for (let c = 0; c < nc; c++) st[c + 1] += st[c];
      for (let c = 0; c < nc; c++) cur[c] = st[c];
      for (let i = 0; i < n; i++) order[cur[cellOf[i]]++] = i;
      const gx = this.gx, gy = this.gy, gz = this.gz;
      for (let i = 0; i < n; i++) {
        const c = cellOf[i], cx = c % gx, cy = ((c / gx) | 0) % gy, cz = (c / (gx * gy)) | 0;
        const x = qx[i], y = qy[i], z = qz[i], xl = Math.max(0, cx - 1), xr = Math.min(gx - 1, cx + 1);
        let cnt = 0;
        const base = i * MAXN;
        for (let dz = -1; dz <= 1; dz++) {
          const z2 = cz + dz; if (z2 < 0 || z2 >= gz) continue;
          for (let dy = -1; dy <= 1; dy++) {
            const y2 = cy + dy; if (y2 < 0 || y2 >= gy) continue;
            const row = (z2 * gy + y2) * gx;
            for (let k = st[row + xl], e = st[row + xr + 1]; k < e; k++) {
              const j = order[k];
              if (j === i) continue;
              const ex = x - qx[j], ey = y - qy[j], ez = z - qz[j];
              if (ex * ex + ey * ey + ez * ez < H2 && cnt < MAXN) nbl[base + cnt++] = j;
            }
          }
        }
        nbc[i] = cnt;
      }
    }
    /** Vecinas de i dentro de h (para pruebas). */
    neighborsOf(i) { const out = []; for (let k = 0; k < this.nbc[i]; k++) out.push(this.nbl[i * MAXN + k]); return out; }

    // ---- un paso
    step(dt) {
      this._spawnAndDrain(dt);
      if (this.removed) this._compact();
      const n = this.n;
      if (!n) { this.awake = false; return; }
      const { px, py, pz, qx, qy, qz, vx, vy, vz, kind, nbl, nbc, lam, dx, dy, dz } = this;
      const iters = this.iters;
      this.pushed.fill(0, 0, n);
      for (let i = 0; i < n; i++) {
        const P = KIND_PARAMS[kind[i]], dr = 1 - P.drag * dt;
        vx[i] *= dr; vy[i] *= dr; vz[i] = vz[i] * dr - GRAV * dt;
        qx[i] = px[i] + vx[i] * dt; qy[i] = py[i] + vy[i] * dt; qz[i] = pz[i] + vz[i] * dt;
        this._col(i);
      }
      if (this.removed) this._compact();
      const m = this.n;
      this._neighbors();
      const rho0 = REST.rho0, inv0 = 1 / rho0, inv02 = inv0 * inv0;
      for (let it = 0; it < iters; it++) {
        for (let i = 0; i < m; i++) {
          this._wall(i);
          let rho = POLY * H2 * H2 * H2 + this.wr[i], sx = this.wvx[i], sy = this.wvy[i], sz = this.wvz[i], s2 = sx * sx + sy * sy + sz * sz;
          const xi = qx[i], yi = qy[i], zi = qz[i], base = i * MAXN, c = nbc[i];
          for (let k = 0; k < c; k++) {
            const j = nbl[base + k], ex = xi - qx[j], ey = yi - qy[j], ez = zi - qz[j], r2 = ex * ex + ey * ey + ez * ez;
            if (r2 >= H2) continue;
            const d = H2 - r2; rho += POLY * d * d * d;
            const r = Math.sqrt(r2) + 1e-9, hr = PH - r, f = SPIKY * hr * hr / r;
            const wx = f * ex, wy = f * ey, wz = f * ez;
            sx += wx; sy += wy; sz += wz; s2 += wx * wx + wy * wy + wz * wz;
          }
          const C = rho * inv0 - 1;
          lam[i] = C > 0 ? -C / ((s2 + sx * sx + sy * sy + sz * sz) * inv02 + EPS_RELAX) : 0;
        }
        for (let i = 0; i < m; i++) {
          const li = lam[i], ki = li * inv0;
          let ax = -ki * this.wvx[i], ay = -ki * this.wvy[i], az = -ki * this.wvz[i];
          const xi = qx[i], yi = qy[i], zi = qz[i], base = i * MAXN, c = nbc[i], tens = KIND_PARAMS[kind[i]].tens;
          for (let k = 0; k < c; k++) {
            const j = nbl[base + k], ex = xi - qx[j], ey = yi - qy[j], ez = zi - qz[j], r2 = ex * ex + ey * ey + ez * ez;
            if (r2 >= H2) continue;
            const r = Math.sqrt(r2) + 1e-9, hr = PH - r, f = SPIKY * hr * hr / r;
            let s = li + lam[j];
            if (tens) { const q = poly6(r2) / DQ_W; s -= tens * q * q * q * q; }
            const w = s * f * inv0;                        // Δq_i = -(1/ρ0)Σ(λi+λj+corr)·w_ij: con s < 0 empuja lejos de la vecina
            ax -= w * ex; ay -= w * ey; az -= w * ez;
          }
          dx[i] = ax; dy[i] = ay; dz[i] = az;
        }
        for (let i = 0; i < m; i++) { qx[i] += dx[i]; qy[i] += dy[i]; qz[i] += dz[i]; }
        if (this.hasSprings) this._springs(dt, it === 0);
        for (let i = 0; i < m; i++) this._col(i);
        if (this.removed) break;
      }
      if (this.removed) { this._compact(); return this._finish(dt, true); }
      this._finish(dt, false);
    }

    _finish(dt, skipVisc) {
      const m = this.n, { px, py, pz, qx, qy, qz, vx, vy, vz, kind, tvx, tvy, tvz, nbl, nbc } = this;
      let maxV = 0, sum = 0;
      for (let i = 0; i < m; i++) {
        let ux = (qx[i] - px[i]) / dt, uy = (qy[i] - py[i]) / dt, uz = (qz[i] - pz[i]) / dt;
        tvx[i] = ux; tvy[i] = uy; tvz[i] = uz;
      }
      const inv0 = 1 / REST.rho0;
      for (let i = 0; i < m; i++) {
        const P = KIND_PARAMS[kind[i]], c = skipVisc ? 0 : nbc[i], base = i * MAXN, xi = qx[i], yi = qy[i], zi = qz[i];
        let ux = tvx[i], uy = tvy[i], uz = tvz[i], ax = 0, ay = 0, az = 0;
        for (let k = 0; k < c; k++) {
          const j = nbl[base + k], ex = xi - qx[j], ey = yi - qy[j], ez = zi - qz[j], r2 = ex * ex + ey * ey + ez * ez;
          if (r2 >= H2) continue;
          const w = poly6(r2) * inv0;
          ax += (tvx[j] - ux) * w; ay += (tvy[j] - uy) * w; az += (tvz[j] - uz) * w;
        }
        const cx = Math.min(1, P.xsph * this.visc);
        ux += cx * ax; uy += cx * ay; uz += cx * az;
        if (this.contact[i]) { const f = Math.max(0, 1 - P.fric * this.visc * dt); ux *= f; uy *= f; }
        let sp = Math.hypot(ux, uy, uz);
        const lim = this.pushed[i] ? 1.5 : VMAX;
        if (sp > lim) { const s = lim / sp; ux *= s; uy *= s; uz *= s; sp = lim; }
        vx[i] = ux; vy[i] = uy; vz[i] = uz;
        px[i] = qx[i]; py[i] = qy[i]; pz[i] = qz[i];
        if (sp > maxV) maxV = sp; sum += sp;
      }
      this.maxV = maxV; this.avgV = m ? sum / m : 0;
      if (maxV < 0.35 && this.avgV < 0.08 && !this.sources.length) { if (++this.quiet >= 45) this.awake = false; } else { this.quiet = 0; this.awake = true; }
    }

    _spawnAndDrain(dt) {
      for (const s of this.sources) {
        s.acc += s.rate * dt;
        while (s.acc >= 1) {
          s.acc -= 1;
          const t = this.topAt(Math.floor(s.x), Math.floor(s.y));
          if (!(t < Infinity)) break;
          if (this.spawn(s.x + (Math.random() - 0.5) * 0.25, s.y + (Math.random() - 0.5) * 0.25, t + 0.5 + Math.random() * 0.2, 0, 0, -0.8, s.kind) < 0) { s.acc = 0; break; }
        }
      }
      for (const d of this.drains) { const t = this.topAt(Math.floor(d.x), Math.floor(d.y)); this.drainAt(d.x, d.y, 0.55, (t < Infinity ? t : 0) + 0.5); }
    }

    get hasSprings() { return this._slime > 0; }
    // número de partículas de limo (se mantiene al crear y al compactar)
    get _slime() { return this.__slime ?? 0; }

    _compact() {
      let w = 0;
      const remap = this.remap, n = this.n;
      for (let i = 0; i < n; i++) {
        if (!this.alive[i]) { remap[i] = -1; continue; }
        remap[i] = w;
        if (w !== i) {
          this.px[w] = this.px[i]; this.py[w] = this.py[i]; this.pz[w] = this.pz[i];
          this.vx[w] = this.vx[i]; this.vy[w] = this.vy[i]; this.vz[w] = this.vz[i];
          this.qx[w] = this.qx[i]; this.qy[w] = this.qy[i]; this.qz[w] = this.qz[i];
          this.kind[w] = this.kind[i]; this.alive[w] = 1;
          for (let s = 0; s < NS; s++) { this.spj[w * NS + s] = this.spj[i * NS + s]; this.spl[w * NS + s] = this.spl[i * NS + s]; }
        }
        w++;
      }
      for (let i = 0; i < w; i++) for (let s = 0; s < NS; s++) { const j = this.spj[i * NS + s]; if (j >= 0) this.spj[i * NS + s] = remap[j]; }
      this.n = w; this.removed = false;
      let sc = 0; for (let i = 0; i < w; i++) if (this.kind[i] === 2) sc++;
      this.slimeCount = sc;
    }

    // ---- limo: muelles viscoelásticos (Clavet et al. 2005, versión mínima con plasticidad)
    _springs(dt, addNew) {
      const { qx, qy, qz, kind, spj, spl, nbl, nbc } = this, m = this.n, ks = 0.2 * Math.min(1.5, this.visc + 0.3);
      for (let i = 0; i < m; i++) {
        if (kind[i] !== 2) continue;
        const b = i * NS;
        if (addNew) {
          for (let k = 0, c = nbc[i]; k < c; k++) {
            const j = nbl[i * MAXN + k];
            if (kind[j] !== 2 || j < i) continue;
            let has = false, free = -1;
            for (let s = 0; s < NS; s++) { if (spj[b + s] === j) { has = true; break; } if (spj[b + s] < 0 && free < 0) free = s; }
            if (has || free < 0) continue;
            const ex = qx[i] - qx[j], ey = qy[i] - qy[j], ez = qz[i] - qz[j], r = Math.sqrt(ex * ex + ey * ey + ez * ez);
            if (r < PH * 0.8) { spj[b + free] = j; spl[b + free] = r; break; }
          }
        }
        for (let s = 0; s < NS; s++) {
          const j = spj[b + s]; if (j < 0) continue;
          const ex = qx[i] - qx[j], ey = qy[i] - qy[j], ez = qz[i] - qz[j], r = Math.sqrt(ex * ex + ey * ey + ez * ez) + 1e-9;
          let L = spl[b + s];
          if (r > PH || !this.alive[j]) { spj[b + s] = -1; continue; }
          const tol = 0.1 * L;
          if (r > L + tol) L += dt * 0.3 * (r - L - tol); else if (r < L - tol) L -= dt * 0.3 * (L - tol - r);
          spl[b + s] = L;
          const f = 0.5 * ks * (L - r) / r;
          qx[i] += f * ex; qy[i] += f * ey; qz[i] += f * ez; qx[j] -= f * ex; qy[j] -= f * ey; qz[j] -= f * ez;
        }
      }
    }
  }

  // ------------------------------------------------------------------ objetos de sala: orden de pintado y oclusores
  /**
   * Agrupa las piezas (sprites) por objeto de sala. Cada pieza: { id, tag, bounds }. Un objeto tiene UNA clave de profundidad:
   * el máximo del borde inferior de todas sus piezas; todas conservan su orden relativo al pintarse.
   */
  function groupByObject(items) {
    const map = new Map(), out = [];
    for (const it of items) {
      if (it.tag && it.tag.startsWith('plane')) continue;
      const b = it.bounds;
      if (!b || !(b.width > 0)) continue;
      let g = map.get(it.id);
      if (!g) { g = { id: it.id, items: [], x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height }; map.set(it.id, g); out.push(g); }
      else { g.x0 = Math.min(g.x0, b.x); g.y0 = Math.min(g.y0, b.y); g.x1 = Math.max(g.x1, b.x + b.width); g.y1 = Math.max(g.y1, b.y + b.height); }
      g.items.push(it);
    }
    for (const g of out) { g.bounds = { x: g.x0, y: g.y0, width: g.x1 - g.x0, height: g.y1 - g.y0 }; g.key = g.y1; }
    return out;
  }
  /**
   * ¿Hay que copiar este objeto sobre el agua? Solo si alguna banda de agua REAL (con partículas de verdad en las columnas
   * que ocupa el objeto) se solapa con él y está pintada antes que él (detrás o al lado); el agua que va delante ya lo tapa
   * bien sin copia. Los objetos de pared no se copian nunca (se decide por el objeto entero).
   * Banda: { x, y, width, height, key, colW, cols } con `cols[i]` = hay líquido en la columna i de ancho colW.
   */
  function wantsObject(g, bands, geo) {
    if (!bands || !bands.length) return false;
    const b = g.bounds;
    if (isWallSprite(b, geo)) return false;
    for (const bd of bands) {
      if (b.x >= bd.x + bd.width || b.x + b.width <= bd.x || b.y >= bd.y + bd.height || b.y + b.height <= bd.y) continue;
      if (bd.key > g.key + 1) continue;
      if (bd.cols) {
        const c0 = Math.max(0, Math.floor((b.x - bd.x) / bd.colW)), c1 = Math.min(bd.cols.length - 1, Math.floor((b.x + b.width - bd.x) / bd.colW));
        let hit = false;
        for (let c = c0; c <= c1; c++) if (bd.cols[c]) { hit = true; break; }
        if (!hit) continue;
      }
      return true;
    }
    return false;
  }

  /** Pertenencia con histéresis: entra al momento y solo sale tras `keep` comprobaciones seguidas sin hacer falta. */
  class Membership {
    constructor(keep = 6) { this.keep = keep; this.miss = new Map(); }
    update(want) {
      for (const id of want) this.miss.set(id, 0);
      for (const [id, m] of [...this.miss]) if (!want.has(id)) { if (m + 1 >= this.keep) this.miss.delete(id); else this.miss.set(id, m + 1); }
    }
    has(id) { return this.miss.has(id); }
    clear() { this.miss.clear(); }
  }

  /**
   * Oculta el original de una pieza mientras su copia está dibujada (así un píxel no se pinta dos veces, ni siquiera si es
   * semitransparente). Se esconde con alpha = 0 (la caja, el orden y la lectura de bounds no cambian) y se guarda el alpha del
   * cliente para devolverlo en cuanto la copia se quita, el módulo se apaga o cambia la sala.
   */
  class Hider {
    constructor() { this.m = new Map(); }
    has(p) { return this.m.has(p); }
    hide(p) {
      if (this.m.has(p)) return;
      const a = p.alpha, eff = p.groupAlpha ?? p.worldAlpha ?? a;
      this.m.set(p, { alpha: a, pf: a > 0 ? eff / a : 1 });
      p.alpha = 0;
    }
    /** El cliente puede reescribir el alpha (desvanecer, fantasma): se recoge su valor y se vuelve a ocultar. */
    refresh(p) { const r = this.m.get(p); if (r && p.alpha !== 0) { r.alpha = p.alpha; p.alpha = 0; } }
    effective(p) { const r = this.m.get(p); return r ? r.alpha * r.pf : (p.groupAlpha ?? p.worldAlpha ?? p.alpha); }
    show(p) { const r = this.m.get(p); if (!r) return; this.m.delete(p); try { p.alpha = r.alpha; } catch { /* destruido */ } }
    restoreAll() { for (const [p, r] of [...this.m]) { try { p.alpha = r.alpha; } catch { /* destruido */ } } this.m.clear(); }
    get size() { return this.m.size; }
  }

  // Bandas de profundidad: fijas por sala. u = (x + y) + c - 2·suelo, en "diagonales"; cada banda mide BAND_U diagonales.
  const BAND_U = 0.5;
  function particleU(x, y, floor, onTop) { return (x + y) + (onTop ? 3.4 : 0.98) - 2 * floor; }
  /** Banda de una partícula, con histéresis: conserva la anterior mientras siga cerca de ella (no salta de una a otra por ruido). */
  function bandIndex(u, U0, BU, prev, nb) {
    const f = (u - U0) / BU;
    if (prev >= 0 && prev < nb && Math.abs(f - (prev + 0.5)) < 0.8) return prev;
    const b = Math.floor(f);
    return b < 0 ? 0 : b >= nb ? nb - 1 : b;
  }
  /** Y de pantalla del borde inferior de la banda b (su clave de orden, la misma escala que el borde inferior de un sprite). */
  const bandKeyY = (g, U0, b) => g.oy + (U0 + (b + 1) * BAND_U) * TH * g.s;

  // Parámetros de dibujo (en el módulo y en las pruebas).
  const RENDER = { SPLAT_R: 0.2, T0: 0.5, THICK_K: 0.28 };
  /** Píxeles de líquido (grosor ≥ T0 tras el desenfoque) de un conjunto de puntos de pantalla; para calibrar y probar. */
  function liquidCoverage(points, bw, bh, rpx) {
    const buf = new Float32Array(bw * bh);
    for (const [x, y] of points) splat(buf, bw, bh, x, y, rpx, 1);
    blur121(buf, bw, bh, new Float32Array(bw));
    let c = 0;
    for (let i = 0; i < buf.length; i++) if (buf[i] >= RENDER.T0) c++;
    return c;
  }

  /**
   * Clave de profundidad (y de pantalla) de una partícula: la de su baldosa en el suelo bajo ella; las que reposan sobre un mueble
   * se pintan después de él.
   */
  function particleKey(g, x, y, floor, onTop) {
    return g.oy + particleU(x, y, floor, onTop) * TH * g.s;
  }

  /** Añade a un búfer de densidad un disco suave (peso (1 - d²)²) de radio r en (cx, cy), en píxeles del búfer. */
  function splat(buf, bw, bh, cx, cy, r, w) {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(bw - 1, Math.ceil(cx + r)), y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(bh - 1, Math.ceil(cy + r));
    const ir2 = 1 / (r * r);
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy, dy2 = dy * dy, row = y * bw;
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx, d2 = (dx * dx + dy2) * ir2;
        if (d2 < 1) { const v = 1 - d2; buf[row + x] += w * v * v; }
      }
    }
  }
  /** Desenfoque [1 2 1] separable en el sitio (suaviza el borde del líquido antes de umbralizar). `tmp` ≥ bw floats. */
  function blur121(buf, bw, bh, tmp) {
    for (let y = 0; y < bh; y++) {
      const row = y * bw; let p = 0;
      for (let x = 0; x < bw; x++) { const c = buf[row + x], nx = x + 1 < bw ? buf[row + x + 1] : 0; buf[row + x] = (p + 2 * c + nx) * 0.25; p = c; }
    }
    tmp.fill(0, 0, bw);
    for (let y = 0; y < bh; y++) {
      const row = y * bw;
      for (let x = 0; x < bw; x++) { const c = buf[row + x], nx = y + 1 < bh ? buf[row + bw + x] : 0; buf[row + x] = (tmp[x] + 2 * c + nx) * 0.25; tmp[x] = c; }
    }
  }

  return {
    splat, blur121, detectUsers, tileContains, estimateFloor, Membership, Hider, BAND_U, particleU, bandIndex, bandKeyY, RENDER, liquidCoverage, BODY, ZK, TW, TH, FOOT_DY, KINDS, PH, PS, RP, REST, KIND_PARAMS, Water,
    detectHeightMap, detectHeightMapUpdate, detectFloorMap, detectUserUpdate, updateShape, heightOf,
    project, unproject, pickTile, floorExtents, fitFloor, fitAvatars, median,
    groupByObject, wantsObject, isWallSprite, particleKey, avatarPos, invMat, mulMat,
  };
})();

// ------------------------------------------------------------------ módulo
const FLUIDOS_DEF = {
  id: 'fluidos',
  name: 'Fluidos',
  description: 'Agua, lava y limo hechos de partículas: llenan la sala, caen por las escaleras y rodean muebles y avatares. Solo lo ves tú.',
  version: '2.0.1',
  author: 'Habbui',

  setup(ctx) {
    const P = Pure;
    const { h } = ctx.ui;
    const ui = ctx.ui.raw;
    const room = ctx.room.raw;
    const target = room.target;
    const { HDirection } = Habbui;
    const frame = ui.dom.frame;
    const doc = frame.ownerDocument;
    const win = target.canvas.ownerDocument.defaultView ?? window;

    // ---------------------------------------------------------------- tipos de fluido y paletas (cada tipo la suya; nunca se mezclan)
    const rgba = (hex, a) => (((Math.round(a * 255) << 24) | (((hex) & 255) << 16) | (((hex >> 8) & 255) << 8) | ((hex >> 16) & 255)) >>> 0);
    // shades[0] = lo más grueso y oscuro ... shades[6] = lo más fino y transparente.
    const TYPES = [
      { id: 'agua', name: 'Agua', dot: 0x3aa7ff, top: 0x3aa7ff, edge: 0xcdeaff,
        shades: [rgba(0x12408a, .93), rgba(0x1c5aa8, .87), rgba(0x2c78c8, .79), rgba(0x4a98e0, .69), rgba(0x78bdf0, .57), rgba(0xa8d8f8, .43), rgba(0xcfeaff, .28)],
        rim: rgba(0xd8f1ff, .95), foam: rgba(0xeaf8ff, .95), spec: rgba(0xffffff, .95) },
      { id: 'lava', name: 'Lava', dot: 0xff6a1a, top: 0xff6a1a, edge: 0xffd27a,
        shades: [rgba(0x4a0f04, 1), rgba(0x7a1a06, 1), rgba(0xb02a08, 1), rgba(0xe8541a, 1), rgba(0xff7a24, 1), rgba(0xffa63a, 1), rgba(0xffd66a, 1)],
        rim: rgba(0xffe9a0, 1), foam: rgba(0xfff0b0, 1), spec: rgba(0xfff6c8, 1) },
      { id: 'limo', name: 'Limo', dot: 0x7be04a, top: 0x7be04a, edge: 0xd8ff9e,
        shades: [rgba(0x255f16, .97), rgba(0x2f7d1c, .95), rgba(0x47a52a, .93), rgba(0x5cbf36, .91), rgba(0x78d84a, .88), rgba(0x9ae86a, .84), rgba(0xc2f89a, .78)],
        rim: rgba(0xe2ffb8, .97), foam: rgba(0xe6ffc0, .97), spec: rgba(0xf4ffd0, .95) },
    ];
    const SIN = new Uint8Array(64);
    for (let i = 0; i < 64; i++) SIN[i] = Math.round(7.5 + 7.5 * Math.sin((i / 64) * Math.PI * 2));
    const BAYER = new Uint8Array([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);

    const DT = 1 / 30;                  // paso de simulación fijo
    const MAX_CLONES = 240;
    const AV_R = 0.22, AV_H = 1.6;      // cápsula de un avatar
    const POUR_RATE = 60;               // partículas por segundo y unidad de caudal al verter
    const SRC_RATE = 30;                // ídem para una fuente
    const VERSION = '2.0.1';

    // ---------------------------------------------------------------- estado
    const cfg = {
      type: Math.min(TYPES.length - 1, Math.max(0, ctx.storage.get('tipo', 0) | 0)),
      flow: Number(ctx.storage.get('caudal', 2)) || 2,
      visc: Number(ctx.storage.get('visc', 0.5)),
      grid: !!ctx.storage.get('rejilla', false),
      solid: !!ctx.storage.get('solidos2', true),      // los muebles son cajas sólidas (por defecto)
      dots: false,                                     // depuración: una partícula = un punto de 2×2 px
      mode: 'verter',
      paused: false,
    };
    if (!Number.isFinite(cfg.visc)) cfg.visc = 0.5;
    const nudge = { x: Number(ctx.storage.get('nx', 0)) | 0, y: Number(ctx.storage.get('ny', 0)) | 0 };
    let notice = '';
    if (ctx.storage.get('ver', '') !== VERSION) {      // el ajuste manual de versiones anteriores compensaba un error que ya se corrige solo
      if (nudge.x || nudge.y) notice = 'ajuste manual reiniciado (2.0.1)';
      nudge.x = nudge.y = 0; ctx.storage.set('nx', 0); ctx.storage.set('ny', 0); ctx.storage.set('ver', VERSION);
    }

    let map = null;                 // { width, height, raw, at }
    let floor = null;               // { width, height, heights, at }
    let wt = null;                  // Water (partículas)
    let floorH = null;              // alturas del suelo (sin furnis) por baldosa
    let fitH = null;                // alturas para ajustar el plano del suelo (el suelo, o una estimación si no hay FloorHeightMap)
    let bandU0 = 0, bandN = 1, bandCnt = new Int32Array(2), bandCur = new Int32Array(2);
    let sxA = null, syA = null, keyA = null, bandA = null, sortA = null, onTopA = null;
    const avatars = new Map();      // índice -> { x, y, z, since, moving, posture, fx, fy, tx, ty, t0, miss }
    const badHeaders = new Set();
    let loggedUpd = 0, loggedUsers = 0;
    let terrainDirty = true;
    const idCheck = { ok: 0, bad: 0 };

    const heightAt = (x, y) => { const t = wt ? wt.topAt(x, y) : Infinity; return t < Infinity ? t : NaN; };

    function applyViscosity() { if (wt) wt.visc = 0.25 + 1.5 * cfg.visc; }

    function buildFloorH() {
      floorH = new Float32Array(map.width * map.height);
      const useFloor = floor && floor.width === map.width && floor.height === map.height;
      for (let i = 0; i < floorH.length; i++) floorH[i] = useFloor ? floor.heights[i] : P.heightOf(map.raw[i]);
      // Sin FloorHeightMap el mapa de apilado incluye los muebles: para el ajuste del plano se usa una estimación sin ellos.
      fitH = useFloor ? floorH : P.estimateFloor(map.width, map.height, (x, y) => P.heightOf(map.raw[y * map.width + x]));
      // Bandas de profundidad fijas para esta sala (u = x + y + c - 2·suelo, cada BAND_U).
      let maxF = 0; for (let i = 0; i < floorH.length; i++) if (floorH[i] > maxF) maxF = floorH[i];
      bandU0 = -2 * maxF - 0.1;
      bandN = Math.ceil((map.width + map.height + 3.6 - bandU0) / P.BAND_U) + 1;
      bandCnt = new Int32Array(bandN + 2); bandCur = new Int32Array(bandN + 2);
    }

    /** Terreno de las partículas: suelo de cada baldosa; con "Furnis sólidos", la altura de apilado (caja desde el suelo). */
    function applyGround() {
      for (let y = 0; y < map.height; y++) for (let x = 0; x < map.width; x++) {
        const k = y * map.width + x, stack = P.heightOf(map.raw[k]), fh = floorH[k];
        if (!(stack >= 0)) { wt.setTile(x, y, NaN, NaN); continue; }
        const f = fh >= 0 ? fh : stack;
        wt.setTile(x, y, f, cfg.solid ? Math.max(stack, f) : f);
      }
      terrainDirty = true;
    }

    function newRoom(m) {
      map = m;
      wt = new P.Water(m.width, m.height, 8000);
      wt.cap = 4000;
      buildFloorH();
      applyGround();
      applyViscosity();
      const N = wt.max;
      sxA = new Float32Array(N); syA = new Float32Array(N); keyA = new Float32Array(N); bandA = new Int32Array(N); sortA = new Int32Array(N); onTopA = new Uint8Array(N); bandA.fill(-1);
      if (typeof dropClones === 'function') dropClones();
      disposeBands();
      bandA.fill(-1);
      avatars.clear();
      geo = null; base = null; corr.x = corr.y = 0; corrCand = null; floorNodes = []; geoKey = '';
      terrainDirty = true;
      ctx.log(`sala ${m.width}×${m.height}: partículas listas (máx. ${wt.max})`);
    }

    // ---------------------------------------------------------------- paquetes
    ctx.ext.interceptAll(HDirection.TOCLIENT, (msg) => {
      try { onPacket(msg.getPacket()); } catch (e) { ctx.log('error al leer un paquete', e); }
    });

    function onPacket(pkt) {
      const raw = pkt.toBytes();
      if (!raw || raw.length < P.BODY + 1 || raw.length > 200000) return;
      const id = pkt.headerId();
      const b = raw.slice();               // copia: nunca tocamos el paquete original
      const now = performance.now();

      const hm = P.detectHeightMap(b);
      if (hm) {
        hm.at = now;
        if (floor && (now - floor.at > 5000 || floor.width !== hm.width || floor.height !== hm.height)) floor = null;
        newRoom(hm);
        ctx.log(`mapa de alturas (cabecera ${id}): ${hm.width}×${hm.height}`, floor ? 'con suelo' : 'sin suelo aún');
        return;
      }
      if (!P.updateShape(b)) badHeaders.add(id);
      if (map && !badHeaders.has(id)) {
        const up = P.detectHeightMapUpdate(b, map);
        if (up) {
          for (const c of up.changes) {
            map.raw[c.y * map.width + c.x] = c.v;
            const stack = P.heightOf(c.v), fh = floorH[c.y * map.width + c.x];
            if (!(stack >= 0)) wt.setTile(c.x, c.y, NaN, NaN);
            else if (cfg.solid) { const f = fh >= 0 ? fh : stack; wt.setTile(c.x, c.y, f, Math.max(stack, f)); }
          }
          terrainDirty = true;
          if (loggedUpd++ < 3) ctx.log(`actualización de alturas (cabecera ${id}): ${up.changes.length} baldosas`);
          return;
        }
      }
      const fm = P.detectFloorMap(b, null);
      if (fm) {
        fm.at = now;
        const fresh = map && now - map.at < 5000;
        if (!fresh) { floor = fm; ctx.log(`mapa del suelo (cabecera ${id}, desfase ${fm.offset}): ${fm.width}×${fm.height}, a la espera del mapa de alturas`); }
        else if (map.width === fm.width && map.height === fm.height) {
          floor = fm; buildFloorH(); applyGround(); geoKey = '';
          ctx.log(`mapa del suelo (cabecera ${id}, desfase ${fm.offset}): ${fm.width}×${fm.height}`);
        } else ctx.log('mapa del suelo ignorado: no coincide con el mapa de alturas', `${fm.width}×${fm.height} frente a ${map.width}×${map.height}`);
        return;
      }
      if (map) {
        const ents = P.detectUsers(b, map);
        if (ents) {
          for (const u of ents) if (!avatars.has(u.index)) avatars.set(u.index, { x: u.x, y: u.y, z: u.z, since: now, moving: false, posture: false, fx: u.x, fy: u.y, tx: u.x, ty: u.y, t0: now, miss: 0 });
          if (loggedUsers++ < 3) ctx.log(`entidades (cabecera ${id}): ${ents.length}`);
          return;
        }
        const us = P.detectUserUpdate(b, map);
        if (us) {
          for (const u of us) {
            const a = avatars.get(u.index);
            if (a && a.x === u.x && a.y === u.y && a.z === u.z && a.moving === u.moving && a.tx === u.mvx && a.ty === u.mvy) { a.posture = u.posture; continue; }
            avatars.set(u.index, { x: u.x, y: u.y, z: u.z, since: now, moving: u.moving, posture: u.posture, fx: u.x, fy: u.y, tx: u.mvx, ty: u.mvy, t0: now, miss: 0 });
          }
        }
      }
    }

    // ---------------------------------------------------------------- Pixi
    let root = null, gridG = null, hoverG = null, fxG = null, gClassWarn = 0, lastClassTry = 0;
    let Sprite = null, Texture = null, tmpMat = null;
    function ensureGraphics(layer) {
      if (!root || root.destroyed) {
        const now = performance.now();
        if (now - lastClassTry < 2000) return false;
        lastClassTry = now;
        const cl = target.classes(true);
        Sprite = cl.sprite;
        const probe = room.sprites()[0]?.pixi?.texture;
        Texture = probe?.constructor;
        if (!cl.graphics || !cl.container || !Sprite || !Texture?.from) {
          if (!gClassWarn++) ctx.log('Faltan clases de Pixi del cliente (Graphics/Container/Sprite/Texture):', { g: !!cl.graphics, c: !!cl.container, s: !!Sprite, t: !!Texture?.from });
          return false;
        }
        root = new cl.container();
        root.sortableChildren = true;
        gridG = new cl.graphics(); hoverG = new cl.graphics(); fxG = new cl.graphics();
        for (const g of [root, gridG, hoverG, fxG]) { g.eventMode = 'none'; g.interactiveChildren = false; g.label = 'habbui:fluidos'; }
        tmpMat = new (layer.worldTransform.constructor)();
        terrainDirty = true;
      }
      if (root.parent !== layer) { layer.addChildAt(root, 0); layer.addChildAt(gridG, 1); layer.addChildAt(fxG, 2); layer.addChildAt(hoverG, 3); }
      return true;
    }

    // ---------------------------------------------------------------- calibración
    // base = ajuste del plano del suelo (o de avatares); geo = base + corrección automática por avatares + ajuste manual.
    let geo = null, base = null, baseSrc = '', geoKey = '', floorNodes = [], lastScan = -1e9, tagsLogged = false, lastAvatarFit = 0;
    const corr = { x: 0, y: 0 };
    let corrCand = null;
    const diag = { dOx: NaN, dOy: NaN, n: 0 };

    function scanFloor(now) {
      lastScan = now;
      const out = [], planes = new Set(), others = [];
      for (const s of room.sprites()) {
        const t = s.tag;
        if (!t || !t.startsWith('plane')) continue;
        planes.add(t);
        if (/floor/i.test(t)) out.push(s.pixi); else if (!/wall|landscape|window|door/i.test(t)) others.push(s.pixi);
      }
      if (!tagsLogged && planes.size) { tagsLogged = true; ctx.log('etiquetas de plano vistas:', [...planes].slice(0, 12)); }
      floorNodes = out.length ? out : others;
    }

    function floorBox() {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, dead = false;
      for (const n of floorNodes) {
        if (!n || n.destroyed || !n.parent) { dead = true; continue; }
        if (n.visible === false) continue;
        const b = n.getBounds();
        if (!(b.width > 0)) continue;
        x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width);
      }
      if (dead) floorNodes = floorNodes.filter((n) => n && !n.destroyed && n.parent);
      return x1 > x0 ? { left: x0, right: x1, top: y0 } : null;
    }

    function sceneScale() {
      try { const n = room.pixiOf(room.mainScene()); const a = n?.worldTransform?.a; return a > 0.1 && a < 8 ? a : 0; } catch { return 0; }
    }

    function avatarFit(now) {
      const samples = [];
      for (const [idx, a] of avatars) {
        if (a.moving || a.posture || now - a.since < 800) continue;
        const v = room.object(idx);
        if (!v) continue;
        if (v.kind !== 'avatar') { idCheck.bad++; continue; }
        idCheck.ok++;
        const bb = v.bounds;
        if (!(bb.width > 0)) continue;
        samples.push({ x: a.x, y: a.y, z: a.z, cx: bb.x + bb.width / 2, bottom: bb.y + bb.height });
      }
      diag.n = samples.length;
      return P.fitAvatars(samples, base?.s || geo?.s || sceneScale() || 0, P.FOOT_DY);
    }

    function composeGeo() {
      const g = { ...base, ox: base.ox + corr.x + nudge.x, oy: base.oy + corr.y + nudge.y };
      const changed = !geo || Math.abs(geo.ox - g.ox) > 0.05 || Math.abs(geo.oy - g.oy) > 0.05 || Math.abs(geo.s - g.s) > 1e-4;
      geo = g;
      return changed;
    }

    function calibrate(now) {
      if (!floorNodes.length ? now - lastScan > 500 : now - lastScan > 4000) scanFloor(now);
      const box = floorBox();
      if (box && fitH) {
        const key = `${box.left.toFixed(1)},${box.right.toFixed(1)},${box.top.toFixed(1)}`;
        if (!(key === geoKey && base && baseSrc === 'plano')) {
          const f = P.fitFloor(P.floorExtents(map.width, map.height, (x, y) => fitH[y * map.width + x]), box);
          if (f && f.s > 0.2 && f.s < 4) { base = f; baseSrc = 'plano'; geoKey = key; }
        }
      }
      if (base && baseSrc === 'plano') {
        if (now - lastAvatarFit > 1500) {
          lastAvatarFit = now;
          const af = avatarFit(now);
          if (af) {
            const dx = af.ox - base.ox, dy = af.oy - base.oy;
            diag.dOx = dx; diag.dOy = dy;
            if (Math.abs(dx) > 1.5 || Math.abs(dy) > 1.5) {
              if (corrCand && Math.abs(dx - corrCand.x) < 1.0 && Math.abs(dy - corrCand.y) < 1.0) { corr.x = Math.round(dx); corr.y = Math.round(dy); }
              corrCand = { x: dx, y: dy };
            } else { corr.x = corr.y = 0; corrCand = null; }
          }
        }
      } else if (now - lastAvatarFit > 500 || !base) {
        lastAvatarFit = now;
        const af = avatarFit(now);
        if (af && (!base || baseSrc !== 'avatares' || Math.abs(base.ox - af.ox) > 0.3 || Math.abs(base.oy - af.oy) > 0.3 || Math.abs(base.s - af.s) > 1e-3)) {
          base = af; baseSrc = 'avatares'; corr.x = corr.y = 0;
        }
      }
      return base ? composeGeo() : false;
    }

    function recalibrate() {
      corr.x = corr.y = 0; corrCand = null; base = null; geo = null; geoKey = ''; lastAvatarFit = 0; lastScan = -1e9; floorNodes = [];
      diag.dOx = diag.dOy = NaN;
      ctx.ui.toast('Calibrando de nuevo');
    }
    function setNudge(dx, dy) {
      nudge.x = dx === 0 && dy === 0 ? 0 : nudge.x + dx; nudge.y = dx === 0 && dy === 0 ? 0 : nudge.y + dy;
      ctx.storage.set('nx', nudge.x); ctx.storage.set('ny', nudge.y);
      lastDiagText = '';
    }

    // ---------------------------------------------------------------- agua: pantalla de fluido en píxeles
    // Las partículas se reparten en bandas por profundidad (y de pantalla de su baldosa en el suelo). Cada banda tiene su lienzo:
    // se "salpican" las partículas en un búfer de grosor (uno por tipo), se suaviza, se umbraliza y se colorea por grosor
    // (absorción) con una paleta de 7 tonos. Los Sprites de las bandas comparten raíz con las copias de los muebles.
    const bands = [];
    const bandInfos = [];                              // cajas de las bandas con líquido real (para elegir las copias)
    let denK = [new Float32Array(0), new Float32Array(0), new Float32Array(0)], denT = new Float32Array(0), denF = new Float32Array(0), blurTmp = new Float32Array(0);
    let rendered = false, lastRender = 0, renderCost = 0, renderSkip = 0, quality = 1, stepCost = 0, bandCount = 0;

    function makeBand() { return { box: null, prev: null, pkey: '', cv: null, c2: null, img: null, u32: null, cw: 0, ch: 0, tex: null, sprite: null, bx: 0, by: 0, key: 0, empty: true }; }
    function ensureBand(b, w, hh) {
      if (b.cv && w <= b.cw && hh <= b.ch) return;
      const cw = Math.max(b.cw, Math.ceil(w / 32) * 32), ch = Math.max(b.ch, Math.ceil(hh / 16) * 16);
      b.cv = doc.createElement('canvas'); b.cv.width = cw; b.cv.height = ch;
      b.c2 = b.cv.getContext('2d');
      b.img = b.c2.createImageData(cw, ch);
      b.u32 = new Uint32Array(b.img.data.buffer);
      b.cw = cw; b.ch = ch;
      const old = b.tex;
      b.tex = Texture.from(b.cv);
      try { b.tex.source.scaleMode = 'nearest'; } catch { /* sin modo de escala */ }
      if (!b.sprite) { b.sprite = new Sprite(b.tex); b.sprite.eventMode = 'none'; root.addChild(b.sprite); }
      else b.sprite.texture = b.tex;
      if (old) old.destroy(true);                // textura propia (lienzo nuestro): se destruye con su fuente
    }
    function disposeBands() {
      for (const b of bands) {
        if (b.sprite && !b.sprite.destroyed) { b.sprite.parent?.removeChild(b.sprite); b.sprite.destroy(); }
        if (b.tex) b.tex.destroy(true);
        b.cv = b.sprite = b.tex = null; b.cw = b.ch = 0;
      }
      bands.length = 0; bandInfos.length = 0;
    }
    function ensureDen(len) {
      if (denT.length >= len) return;
      const n = Math.ceil(len * 1.25);
      denK = [new Float32Array(n), new Float32Array(n), new Float32Array(n)]; denT = new Float32Array(n); denF = new Float32Array(n);
    }

    function renderParticles(now, q, doBlur) {
      const n = wt.n, W = map.width, s = geo.s, ox = geo.ox, oy = geo.oy;
      const Xs = P.TW * s, Ys = P.TH * s, Zs = geo.zk * s;
      const rpx = Math.max(4, Math.round(P.RENDER.SPLAT_R * Xs * 1.4142)), rq = rpx / q;
      const { SPLAT_R: _sr, T0, THICK_K } = P.RENDER;
      const px = wt.px, py = wt.py, pz = wt.pz, nbc = wt.nbc, kindA = wt.kind, vx = wt.vx, vy = wt.vy, vz = wt.vz;
      const nbMax = bandN;
      bandCnt.fill(0);
      for (let i = 0; i < n; i++) {
        const x = px[i], y = py[i], z = pz[i];
        const tile = Math.floor(y) * W + Math.floor(x);
        const fh = floorH[tile] >= 0 ? floorH[tile] : 0, tp = wt.top[tile];
        const onTop = tp > fh + 0.05 && z >= tp - 0.12;
        sxA[i] = ox + (x - y) * Xs; syA[i] = oy + (x + y) * Ys - z * Zs;
        const b = P.bandIndex(P.particleU(x, y, fh, onTop), bandU0, P.BAND_U, bandA[i], nbMax);
        bandA[i] = b; bandCnt[b + 1]++;
      }
      for (let b = 0; b < nbMax; b++) bandCnt[b + 1] += bandCnt[b];
      for (let b = 0; b < nbMax; b++) bandCur[b] = bandCnt[b];
      for (let i = 0; i < n; i++) sortA[bandCur[bandA[i]]++] = i;
      bandInfos.length = 0;
      let used = 0;

      for (let b = 0; b < nbMax; b++) {
        const bd = bands[b] ?? (bands[b] = makeBand());
        const a = bandCnt[b], e = bandCnt[b + 1];
        if (a === e) {                                  // vacía: el Sprite sigue vivo, solo se oculta
          if (!bd.empty) { bd.empty = true; bd.box = null; bd.prev = null; if (bd.sprite) bd.sprite.visible = false; }
          continue;
        }
        // Caja de la banda: ajustada a las partículas, redondeada a 32×16 px y que solo crece mientras la banda está activa
        // (así el búfer, el patrón de tramado y el suavizado temporal no cambian de un fotograma a otro).
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = a; k < e; k++) {
          const i = sortA[k], r = nbc[i] < 4 ? 2 : rpx + 1;
          if (sxA[i] - r < x0) x0 = sxA[i] - r; if (sxA[i] + r > x1) x1 = sxA[i] + r;
          if (syA[i] - r < y0) y0 = syA[i] - r; if (syA[i] + r > y1) y1 = syA[i] + r;
        }
        x0 = Math.floor(x0 / 32) * 32; y0 = Math.floor(y0 / 16) * 16; x1 = Math.ceil(x1 / 32) * 32; y1 = Math.ceil(y1 / 16) * 16;
        const tight = (x1 - x0) * (y1 - y0);
        if (bd.box && !bd.empty) {
          const u = { x0: Math.min(x0, bd.box.x0), y0: Math.min(y0, bd.box.y0), x1: Math.max(x1, bd.box.x1), y1: Math.max(y1, bd.box.y1) };
          if ((u.x1 - u.x0) * (u.y1 - u.y0) < 3 * tight) { x0 = u.x0; y0 = u.y0; x1 = u.x1; y1 = u.y1; }
        }
        bd.box = { x0, y0, x1, y1 };
        const w = x1 - x0, hh = y1 - y0, bw = w / q, bh = hh / q, len = bw * bh;
        if (len > 2500000) { bd.empty = true; if (bd.sprite) bd.sprite.visible = false; continue; }
        bd.empty = false; bd.bx = x0; bd.by = y0; used++;
        const key = P.bandKeyY(geo, bandU0, b);
        bd.key = key;
        const colW = 64, cols = new Uint8Array(Math.ceil(w / colW) + 1);
        bandInfos.push({ x: x0, y: y0, width: w, height: hh, key, colW, cols });
        ensureDen(len); if (blurTmp.length < bw) blurTmp = new Float32Array(bw + 64);
        for (let k = 0; k < 3; k++) denK[k].fill(0, 0, len);
        denF.fill(0, 0, len);
        const present = [false, false, false], sprayList = [];
        for (let k = a; k < e; k++) {
          const i = sortA[k], kd = kindA[i];
          if (nbc[i] < 4) { sprayList.push(i); continue; }
          const cx = (sxA[i] - x0) / q, cy = (syA[i] - y0) / q;
          P.splat(denK[kd], bw, bh, cx, cy, rq, 1);
          present[kd] = true;
          for (let c = Math.max(0, Math.floor((sxA[i] - x0 - rpx) / colW)), c1 = Math.min(cols.length - 1, Math.floor((sxA[i] - x0 + rpx) / colW)); c <= c1; c++) cols[c] = 1;
          const sp = Math.hypot(vx[i], vy[i], vz[i]);
          if (sp > 1.4 || nbc[i] < 9) P.splat(denF, bw, bh, cx, cy, rq * 0.8, sp > 1.4 ? Math.min(1.5, (sp - 1.4) * 0.8) : 0.5);
        }
        for (let kd = 0; kd < 3; kd++) if (present[kd] && doBlur) P.blur121(denK[kd], bw, bh, blurTmp);
        const tot = denT;
        for (let p = 0; p < len; p++) tot[p] = denK[0][p] + denK[1][p] + denK[2][p];
        // Suavizado temporal por banda y píxel: 60 % del fotograma actual, 40 % del anterior (solo si la caja no ha cambiado).
        const pkey = `${x0},${y0},${bw},${bh},${q}`;
        if (bd.prev && bd.pkey === pkey) { const pv = bd.prev; for (let p = 0; p < len; p++) { const v = tot[p] * 0.6 + pv[p] * 0.4; tot[p] = v; pv[p] = v; } }
        else { if (!bd.prev || bd.prev.length < len) bd.prev = new Float32Array(len); bd.prev.set(tot.subarray(0, len)); bd.pkey = pkey; }

        ensureBand(bd, w, hh);
        const u32 = bd.u32, stride = bd.cw, ch = bd.ch, ph = Math.floor(now / 130) * 2;
        u32.fill(0);
        const multi = (present[0] ? 1 : 0) + (present[1] ? 1 : 0) + (present[2] ? 1 : 0) > 1;
        const only = present[0] ? 0 : present[1] ? 1 : 2;
        const bx0 = x0 / q, by0 = y0 / q;                 // para el tramado anclado a la pantalla (no al búfer)
        for (let y = 0; y < bh; y++) {
          const row = y * bw, gy = y0 + y * q;
          for (let x = 0; x < bw; x++) {
            const t = tot[row + x], gx = x0 + x * q, ba = BAYER[((bx0 + x) & 3) | (((by0 + y) & 3) << 2)];
            if (t < T0 + ba * 0.02) continue;
            let kd = only;
            if (multi) { kd = 0; let m = denK[0][row + x]; if (denK[1][row + x] > m) { kd = 1; m = denK[1][row + x]; } if (denK[2][row + x] > m) kd = 2; }
            const T = TYPES[kd], pal = T.shades;
            const ta = y > 0 ? tot[row - bw + x] : 0, surface = ta < t * 0.5, rim = ta < T0;
            // ondulación solo dentro del líquido grueso; en los bordes finos el tono es estático
            const wv = t > 4 * T0 ? SIN[(gx * 3 + gy * 5 + ph) & 63] : 8;
            let idx = 4.4 - Math.min(4.4, t * THICK_K) + (surface ? 1.2 : 0) + (wv - 7.5) * 0.03;
            if (idx < 0) idx = 0;
            let ix = (idx + (ba + 0.5) * 0.0625) | 0; if (ix > 6) ix = 6;
            let c = pal[ix];
            if (rim) c = T.rim;
            else if (surface && ((gx * 13 + gy * 7) & 31) < 2) c = T.spec;      // destellos fijos en la pantalla
            if (denF[row + x] > 0.5 + ba * 0.03) c = T.foam;
            if (q === 1) u32[y * stride + x] = c;
            else for (let dy = 0; dy < q; dy++) for (let dx = 0; dx < q; dx++) { const yy = y * q + dy, xx = x * q + dx; if (yy < ch && xx < stride) u32[yy * stride + xx] = c; }
          }
        }
        for (const i of sprayList) {                        // gotas sueltas: un píxel brillante
          const xx = Math.round(sxA[i] - x0), yy = Math.round(syA[i] - y0), T = TYPES[kindA[i]];
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) { const px2 = xx + dx, py2 = yy + dy; if (px2 >= 0 && py2 >= 0 && px2 < stride && py2 < ch) u32[py2 * stride + px2] = T.foam; }
        }
        bd.c2.putImageData(bd.img, 0, 0);               // el lienzo se rellena entero antes de subirlo: nunca se sube uno a medias
        bd.tex.source.update();
        bd.sprite.visible = true;
        bd.sprite.zIndex = key + b * 1e-3;                // clave única y estable por banda
      }
      bandCount = used;
      rendered = true;
    }

    // ---------------------------------------------------------------- copias de muebles y avatares que tapan el agua (por OBJETO)
    // Solo se copian los objetos cuyo hueco en pantalla coincide con líquido real que se pinta antes que ellos. La pertenencia
    // tiene histéresis (entra al momento, sale tras 6 comprobaciones seguidas sin hacer falta) y, mientras hay copia, el original
    // se oculta (alpha 0, guardado y restaurado por `hider`): nunca se pinta un píxel dos veces.
    const clones = new Map();         // pixi original -> Sprite copia
    const clonePool = [];
    const member = new P.Membership(6);
    const hider = new P.Hider();
    let occ = [];                     // grupos { id, items:[{ pixi }] } en orden de escena
    let lastOcc = -1e9, tmpWorld = null, tmpLayerM = null, cloneErr = 0;
    const MAT = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

    function pickOccluders(now) {
      lastOcc = now;
      const items = [];
      for (const sp of room.sprites()) {
        const p = sp.pixi;
        if (!p || p.destroyed || p.visible === false || !p.texture || !p.anchor) continue;
        items.push({ id: sp.identifier, tag: sp.tag, bounds: sp.bounds, pixi: p });
      }
      const groups = P.groupByObject(items), want = new Set();
      let count = 0;
      for (const g of groups) {
        // los que ya tienen copia usan sus piezas actuales aunque su caja se haya movido un poco
        if (count + g.items.length > MAX_CLONES) continue;
        if (P.wantsObject(g, bandInfos, geo)) { want.add(g.id); count += g.items.length; }
      }
      member.update(want);
      occ = groups.filter((g) => member.has(g.id));
    }

    /** Transformación global al día (la de este fotograma), no la del anterior: la copia no va retrasada. */
    function glob(p, out) {
      if (typeof p.getGlobalTransform === 'function') {
        try { const m = p.getGlobalTransform(out, false); if (m && Number.isFinite(m.a)) return m; } catch { /* usa worldTransform */ }
      }
      return p.worldTransform;
    }

    function setClone(c, m) {
      if (typeof c.setFromMatrix === 'function') { tmpMat.a = m.a; tmpMat.b = m.b; tmpMat.c = m.c; tmpMat.d = m.d; tmpMat.tx = m.tx; tmpMat.ty = m.ty; c.setFromMatrix(tmpMat); return; }
      const sx = Math.hypot(m.a, m.b) || 1e-6, det = m.a * m.d - m.b * m.c;
      c.position.set(m.tx, m.ty); c.rotation = Math.atan2(m.b, m.a); c.scale.set(sx, det / sx);
    }

    function syncClones(layer) {
      if (!tmpWorld) { tmpWorld = new (layer.worldTransform.constructor)(); tmpLayerM = new (layer.worldTransform.constructor)(); }
      const used = new Set();
      const inv = P.invMat(glob(layer, tmpLayerM));
      let rank = 0;
      for (const g of occ) {
        // UNA clave por objeto: el borde inferior más bajo de todas sus piezas; las piezas conservan su orden relativo.
        let key = -Infinity;
        for (const it of g.items) {
          const p = it.pixi;
          if (p.destroyed || !p.parent) continue;
          const bb = p.getBounds(); if (bb.y + bb.height > key) key = bb.y + bb.height;
        }
        if (key === -Infinity) continue;
        for (const it of g.items) {
          const p = it.pixi;
          if (p.destroyed || !p.parent || p.visible === false) continue;
          if (!hider.has(p)) { if ((p.groupAlpha ?? p.worldAlpha ?? p.alpha) <= 0) continue; hider.hide(p); } else hider.refresh(p);
          let c = clones.get(p);
          if (!c) {
            c = clonePool.pop();
            if (!c) { c = new Sprite(p.texture); c.eventMode = 'none'; }
            clones.set(p, c);
            root.addChild(c);
          }
          used.add(p);
          if (c.texture !== p.texture) c.texture = p.texture;       // animados: la textura de ESTE fotograma
          c.anchor.set(p.anchor.x, p.anchor.y);
          c.tint = p.tint; c.alpha = hider.effective(p); c.blendMode = p.blendMode;
          P.mulMat(inv, glob(p, tmpWorld), MAT);
          setClone(c, MAT);
          c.zIndex = key + 0.01 + (rank++) * 1e-5;                  // clave única y estable: bandas y copias nunca empatan
          c.visible = true;
        }
      }
      for (const [p, c] of clones) if (!used.has(p)) { clones.delete(p); root.removeChild(c); clonePool.push(c); hider.show(p); }
    }
    /** Quita todas las copias y devuelve cada original tal como lo dejó el cliente. */
    function dropClones() {
      for (const [p, c] of clones) { c.parent?.removeChild(c); clonePool.push(c); hider.show(p); }
      clones.clear(); occ = []; member.clear(); hider.restoreAll();
    }

    ctx.onCleanup(() => {
      hider.restoreAll();                                          // primero los originales: pase lo que pase después
      for (const [, c] of clones) { c.parent?.removeChild(c); c.destroy(); }      // destroy() sin opciones: la textura del cliente no se toca
      for (const c of clonePool) c.destroy();
      clones.clear(); clonePool.length = 0;
      disposeBands();
      for (const g of [root, gridG, hoverG, fxG]) { if (g && !g.destroyed) { g.parent?.removeChild(g); g.destroy(); } }
      root = gridG = hoverG = fxG = null;
    });

    // ---------------------------------------------------------------- rejilla, marcas y cursor (Graphics planos de depuración)
    let view = { ox: 0, oy: 0, s: 1, p0x: 0, p0y: 0, ls: 1 };
    function diamond(g, cx, ty, Ws, Hs) { g.moveTo(cx, ty).lineTo(cx + Ws, ty + Hs).lineTo(cx, ty + 2 * Hs).lineTo(cx - Ws, ty + Hs).closePath(); }

    function drawGrid() {
      gridG.clear();
      if (!wt) return;
      const { ox, oy, s } = view, Ws = P.TW * s, Hs = P.TH * s, Zs = geo.zk * s;
      if (cfg.grid) {
        for (let y = 0; y < wt.H; y++) for (let x = 0; x < wt.W; x++) {
          const t = wt.floor[y * wt.W + x];
          if (!(t >= 0)) continue;
          diamond(gridG, ox + (x - y) * Ws, oy + (x + y) * Hs - wt.top[y * wt.W + x] * Zs, Ws, Hs);
        }
        gridG.stroke({ width: 1, color: 0xffffff, alpha: 0.4 });
      }
      const mark = (list, color, fill) => {
        for (const it of list) {
          const tx = Math.floor(it.x), ty = Math.floor(it.y), cx = ox + (tx - ty) * Ws, top = wt.topAt(tx, ty), k = 0.45;
          if (!(top < Infinity)) continue;
          diamond(gridG, cx, oy + (tx + ty) * Hs - top * Zs + Hs * (1 - k), Ws * k, Hs * k);
          gridG.fill({ color: fill(it), alpha: 0.9 }); gridG.stroke({ width: 1.5, color, alpha: 1 });
        }
      };
      mark(wt.sources, 0xffffff, (it) => TYPES[it.kind].top);
      mark(wt.drains, 0xff5a5a, () => 0x14161c);
    }

    let hoverTile = null, hoverKey = '';
    function drawHover() {
      hoverG.clear();
      if (!hoverTile || !shift || !wt) return;
      const { ox, oy, s } = view, Ws = P.TW * s, Hs = P.TH * s, Zs = geo.zk * s;
      const top = wt.topAt(hoverTile.x, hoverTile.y);
      if (!(top < Infinity)) return;
      diamond(hoverG, ox + (hoverTile.x - hoverTile.y) * Ws, oy + (hoverTile.x + hoverTile.y) * Hs - top * Zs, Ws, Hs);
      const col = cfg.mode === 'desague' ? 0xff5a5a : TYPES[cfg.type].top;
      hoverG.fill({ color: col, alpha: 0.25 }); hoverG.stroke({ width: 2, color: col, alpha: 0.95 });
    }

    // ---------------------------------------------------------------- avatares: cápsulas que apartan las partículas
    function updateAvatars(now) {
      const list = [];
      let moving = false;
      for (const [, a] of avatars) {
        if (a.posture) continue;                                      // sentado o tumbado: no aparta el agua
        const p = P.avatarPos(a, now);
        list.push({ x: p.x, y: p.y, z: a.z, r: AV_R, h: AV_H });
        if (a.moving && now - a.t0 < 650) moving = true;
      }
      wt.setAvatars(list);
      if (moving && wt.n) wt.wake();
    }
    let purgeAt = 0;
    function purgeAvatars(now) {
      purgeAt = now;
      if (!idCheck.ok) return;                      // sin confirmar id = índice no se sabe quién se ha ido
      for (const [idx, a] of avatars) {
        if (room.object(idx)) { a.miss = 0; continue; }
        if (++a.miss >= 3) avatars.delete(idx);
      }
    }

    // ---------------------------------------------------------------- bucle por fotograma
    let lastT = performance.now(), acc = 0, lastStatus = 0, lastLayerKey = '', hoverDirty = true, gridDirty = true, lastAdapt = 0;
    let dragging = false, pourTile = null, pourAcc = 0;

    function pourAt(tile, dt) {
      const top = wt.topAt(tile.x, tile.y);
      if (!(top < Infinity)) return;
      pourAcc += dt * cfg.flow * POUR_RATE;
      while (pourAcc >= 1) {
        pourAcc -= 1;
        if (wt.spawn(tile.x + 0.5 + (Math.random() - 0.5) * 0.25, tile.y + 0.5 + (Math.random() - 0.5) * 0.25, top + 1.1 + Math.random() * 0.3, 0, 0, -2.5, cfg.type) < 0) { pourAcc = 0; break; }
      }
    }

    /** Calidad adaptativa: si el coste (simulación + dibujo) pasa de ~11 ms se baja iteraciones, resolución o tope de partículas. */
    function adapt(now) {
      lastAdapt = now;
      const total = stepCost + renderCost;
      if (total > 11) {
        if (wt.iters > 1) wt.iters--;
        else if (quality < 2) quality = 2;
        else wt.cap = Math.max(1200, Math.floor(wt.cap * 0.85));
      } else if (total < 6) {
        if (quality > 1 && renderCost < 3) quality = 1;
        else if (wt.iters < 3) wt.iters++;
        else if (wt.cap < wt.max) wt.cap = Math.min(wt.max, wt.cap + 250);
      }
    }

    function frameCb() {
      const now = performance.now();
      const dtReal = Math.min(0.1, (now - lastT) / 1000);
      lastT = now;
      if (!map || !wt) { status(now); return; }
      const layer = room._pixiLayer();
      if (!layer || !ensureGraphics(layer)) { status(now); return; }
      let geoChanged = calibrate(now);
      if (!geo) { root.visible = false; gridG.clear(); hoverG.clear(); fxG.clear(); if (clones.size) dropClones(); status(now); return; }

      const p0 = layer.toLocal({ x: 0, y: 0 }), p1 = layer.toLocal({ x: 1, y: 0 });
      const ls = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
      const lo = layer.toLocal({ x: geo.ox, y: geo.oy });
      view = { ox: lo.x, oy: lo.y, s: geo.s * ls, p0x: p0.x, p0y: p0.y, ls };
      const lk = `${view.ox.toFixed(2)},${view.oy.toFixed(2)},${view.s.toFixed(4)}`;
      if (lk !== lastLayerKey) { lastLayerKey = lk; geoChanged = true; }
      if (now - purgeAt > 2000) purgeAvatars(now);

      if (dragging && cfg.mode === 'verter' && pourTile && !cfg.paused) pourAt(pourTile, dtReal);
      if (!cfg.paused) updateAvatars(now);

      // Simulación con paso fijo, desacoplada del dibujo. Sin partículas (o en reposo y sin fuentes) no hace nada.
      let stepped = false;
      const active = !cfg.paused && wt.n + wt.sources.length > 0 && (wt.awake || wt.sources.length > 0);
      if (active) {
        acc += dtReal;
        let k = 0;
        const t0 = performance.now();
        while (acc >= DT && k < 2) { wt.step(DT); acc -= DT; k++; stepped = true; }
        if (stepped) stepCost = stepCost * 0.9 + ((performance.now() - t0) / k) * 0.1;
        if (acc > DT * 2) acc = 0;
      } else acc = 0;
      if (now - lastAdapt > 1500) adapt(now);

      const has = wt.n > 0;
      const idleTick = has && now - lastRender > 200;                       // en reposo: brillo lento a 5 fps
      let need = stepped || geoChanged || terrainDirty || idleTick || (has && !rendered);
      if (need && renderCost > 9 && stepped && !geoChanged && !terrainDirty && (renderSkip ^= 1)) need = false;
      if (need) {
        if (has) { const t0 = performance.now(); renderParticles(now, quality, quality === 1 && renderCost < 6); renderCost = renderCost * 0.8 + (performance.now() - t0) * 0.2; lastRender = now; }
        else if (rendered) { for (const b of bands) if (b.sprite) b.sprite.visible = false; rendered = false; bandInfos.length = 0; }
      }
      root.visible = has;
      if (has) {
        for (const b of bands) if (b.sprite && b.sprite.visible) { b.sprite.scale.set(ls); b.sprite.position.set(Math.round(p0.x + b.bx * ls), Math.round(p0.y + b.by * ls)); }
        try {
          if (now - lastOcc > 120 || geoChanged) pickOccluders(now);
          syncClones(layer);
        } catch (err) {                                   // pase lo que pase, los originales vuelven a como estaban
          dropClones();
          if (!cloneErr++) ctx.log('error en las copias de muebles; se desactivan', err);
        }
      } else if (clones.size || hider.size) dropClones();

      if (geoChanged || terrainDirty || gridDirty) { drawGrid(); gridDirty = false; hoverDirty = true; }
      terrainDirty = false;
      const hk = shift && hoverTile ? `${hoverTile.x},${hoverTile.y},${cfg.mode},${cfg.type}` : '';
      if (hoverDirty || hk !== hoverKey || geoChanged) { hoverKey = hk; hoverDirty = false; drawHover(); }
      if (cfg.dots) { drawDots(); dotsShown = true; } else if (dotsShown) { fxG.clear(); dotsShown = false; }
      status(now);
    }
    let dotsShown = false;
    /** Depuración: cada partícula como un punto de 2×2 px en su posición proyectada (para distinguir simulación de dibujo). */
    function drawDots() {
      fxG.clear();
      const { ox, oy, s } = view, Xs = P.TW * s, Ys = P.TH * s, Zs = geo.zk * s;
      for (let k = 0; k < P.KINDS; k++) {
        let any = false;
        for (let i = 0; i < wt.n; i++) {
          if (wt.kind[i] !== k) continue;
          fxG.rect(Math.round(ox + (wt.px[i] - wt.py[i]) * Xs), Math.round(oy + (wt.px[i] + wt.py[i]) * Ys - wt.pz[i] * Zs), 2, 2); any = true;
        }
        if (any) fxG.fill({ color: TYPES[k].top, alpha: 1 });
      }
    }

    ctx.onCleanup(target.beforeRender(frameCb));

    // ---------------------------------------------------------------- ratón (Mayús + clic)
    let shift = false, swallowClick = false, listening = false, dragAction = null, lastCell = '';
    const BLOCK = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'dblclick'];

    function pickAt(e) {
      if (!geo || !wt) return null;
      const p = target.fromClient({ x: e.clientX, y: e.clientY });
      let maxH = 1; for (let k = 0; k < wt.top.length; k++) { const t = wt.top[k]; if (t < Infinity && t > maxH) maxH = t; }
      return P.pickTile(geo, wt.W, wt.H, heightAt, maxH + 0.5, p.x, p.y, hoverTile);
    }
    function stop(e) { e.stopImmediatePropagation(); e.stopPropagation(); if (e.cancelable) e.preventDefault(); }

    function applyTool(t, first) {
      if (!t || !wt) return;
      const cell = `${t.x},${t.y}`;
      if (!first && cell === lastCell) return;
      lastCell = cell;
      const cx = t.x + 0.5, cy = t.y + 0.5;
      if (cfg.mode === 'verter') { pourTile = t; return; }
      if (cfg.mode === 'fuente') {
        if (first) dragAction = wt.hasSource(cx, cy) ? 'quitar' : 'poner';
        if (dragAction === 'quitar') wt.removeAt(cx, cy); else wt.addSource(cx, cy, cfg.flow * SRC_RATE, cfg.type);
      } else if (cfg.mode === 'desague') {
        if (first) dragAction = wt.hasDrain(cx, cy) ? 'quitar' : 'poner';
        if (dragAction === 'quitar') wt.removeAt(cx, cy); else wt.addDrain(cx, cy);
      }
      gridDirty = true; wt.wake();
    }

    function onPointer(e) {
      if (e.type === 'pointermove') {
        if (e.target === target.canvas || dragging) hoverTile = pickAt(e);
        if (dragging) { stop(e); applyTool(pickAt(e), false); }
        return;
      }
      if (e.type === 'pointerdown') {
        swallowClick = false;
        if (!shift || e.button !== 0 || e.target !== target.canvas) { sync(); return; }
        const t = pickAt(e);
        if (!t) return;
        dragging = true; swallowClick = true; lastCell = '';
        stop(e);
        applyTool(t, true);
        return;
      }
      if (e.type === 'pointerup' || e.type === 'pointercancel') {
        if (dragging) { dragging = false; pourTile = null; stop(e); sync(); }
        return;
      }
      if (dragging || swallowClick) { stop(e); if (e.type === 'click' || e.type === 'dblclick') { swallowClick = false; sync(); } }
    }
    function sync() {
      const want = shift || dragging || swallowClick;
      if (want === listening) return;
      listening = want;
      for (const t of BLOCK) want ? win.addEventListener(t, onPointer, true) : win.removeEventListener(t, onPointer, true);
      if (!want) { hoverTile = null; hoverDirty = true; }
    }
    function setShift(v) { if (v === shift) return; shift = v; hoverDirty = true; sync(); }
    const onKey = (e) => { if (e.key === 'Shift') setShift(e.type === 'keydown'); };
    const onBlur = () => setShift(false);
    win.addEventListener('keydown', onKey, true);
    win.addEventListener('keyup', onKey, true);
    win.addEventListener('blur', onBlur);
    ctx.onCleanup(() => {
      win.removeEventListener('keydown', onKey, true);
      win.removeEventListener('keyup', onKey, true);
      win.removeEventListener('blur', onBlur);
      shift = false; dragging = false; swallowClick = false; sync();
    });

    // ---------------------------------------------------------------- panel
    const style = h('style', null, `
.fl-panel .fl-tabs { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 6px; }
.fl-tab { all: unset; box-sizing: border-box; cursor: pointer; text-align: center; padding: 6px 4px; border-radius: 8px; font-size: 12.5px;
  border: 1px solid var(--hb-line); background: rgba(255,255,255,.03); transition: border-color .15s, background-color .15s; }
.fl-tab:hover { background: rgba(255,255,255,.07); }
.fl-tab[aria-pressed="true"] { border-color: rgba(148,170,255,.6); background: rgba(92,112,230,.18); }
.fl-tab:focus-visible { outline: 2px solid var(--hb-focus); outline-offset: 2px; }
.fl-dot { display: inline-block; width: 8px; height: 8px; margin-right: 5px; vertical-align: baseline; }
.fl-status { font-size: 11.5px; line-height: 1.45; color: var(--hb-muted); }
.fl-status.warn { color: #ffb25a; }
.fl-diag { font: 10.5px/1.45 var(--hb-mono); color: var(--hb-faint); white-space: pre-wrap; }
.fl-lab { font-size: 11.5px; color: var(--hb-muted); display: flex; justify-content: space-between; }
.fl-range { width: 100%; }
`);
    frame.append(style);
    ctx.onCleanup(() => style.remove());

    const panel = ctx.ui.panel({ title: 'Fluidos', x: 16, y: 120, width: 268 });
    panel.root.classList.add('fl-panel');

    const statusEl = h('div', { class: 'fl-status' });
    const diagEl = h('div', { class: 'fl-diag' });
    const modeDefs = [['verter', 'Verter'], ['fuente', 'Fuente'], ['desague', 'Desagüe']];
    const modeBtns = modeDefs.map(([id, label]) => h('button', { class: 'fl-tab', type: 'button', 'aria-pressed': String(cfg.mode === id), onclick: () => setMode(id) }, label));
    const clearBtn = h('button', { class: 'fl-tab', type: 'button', onclick: () => clearAll() }, 'Vaciar');
    const typeBtns = TYPES.map((t, i) => h('button', { class: 'fl-tab', type: 'button', 'aria-pressed': String(cfg.type === i), onclick: () => setType(i) },
      h('span', { class: 'fl-dot', style: `background:#${t.dot.toString(16).padStart(6, '0')}` }), t.name));
    const flowVal = h('span', null), viscVal = h('span', null);
    const flowIn = h('input', { class: 'fl-range', type: 'range', min: 0.2, max: 8, step: 0.1, value: cfg.flow, 'aria-label': 'Caudal',
      oninput: () => { cfg.flow = Number(flowIn.value); ctx.storage.set('caudal', cfg.flow); renderVals(); } });
    const viscIn = h('input', { class: 'fl-range', type: 'range', min: 0, max: 1, step: 0.05, value: cfg.visc, 'aria-label': 'Viscosidad',
      oninput: () => { cfg.visc = Number(viscIn.value); ctx.storage.set('visc', cfg.visc); applyViscosity(); renderVals(); } });
    const gridIn = h('input', { type: 'checkbox', id: 'fl-grid', checked: cfg.grid,
      onchange: () => { cfg.grid = gridIn.checked; ctx.storage.set('rejilla', cfg.grid); gridDirty = true; } });
    const solidIn = h('input', { type: 'checkbox', id: 'fl-solid', checked: cfg.solid,
      onchange: () => { cfg.solid = solidIn.checked; ctx.storage.set('solidos2', cfg.solid); if (wt) { applyGround(); wt.wake(); } } });
    const dotsIn = h('input', { type: 'checkbox', id: 'fl-dots', onchange: () => { cfg.dots = dotsIn.checked; } });
    const pauseBtn = h('button', { class: 'fl-tab', type: 'button', 'aria-pressed': 'false', onclick: () => { cfg.paused = !cfg.paused; pauseBtn.setAttribute('aria-pressed', String(cfg.paused)); } }, 'Pausa');
    const nb = (label, dx, dy, tip) => h('button', { class: 'fl-tab', type: 'button', title: tip, 'aria-label': tip, onclick: () => setNudge(dx, dy) }, label);

    panel.body.append(
      statusEl,
      h('div', { class: 'fl-tabs', style: 'margin-top:8px' }, ...modeBtns, clearBtn),
      h('div', { class: 'fl-tabs', style: 'margin-top:6px' }, ...typeBtns),
      h('div', { style: 'margin-top:8px' }, h('div', { class: 'fl-lab' }, h('span', null, 'Caudal'), flowVal), flowIn),
      h('div', { style: 'margin-top:4px' }, h('div', { class: 'fl-lab' }, h('span', null, 'Viscosidad'), viscVal), viscIn),
      h('div', { class: 'pi-row', style: 'margin-top:8px' }, h('label', { for: 'fl-grid', class: 'pi-muted' }, 'Ver rejilla'), gridIn, pauseBtn),
      h('div', { class: 'pi-row', style: 'margin-top:4px' }, h('label', { for: 'fl-dots', class: 'pi-muted' }, 'Ver partículas (depuración)'), dotsIn),
      h('div', { class: 'pi-row', style: 'margin-top:4px' }, h('label', { for: 'fl-solid', class: 'pi-muted' }, 'Furnis sólidos (el agua los rodea y los salta)'), solidIn),
      h('div', { class: 'fl-tabs', style: 'margin-top:8px' }, h('button', { class: 'fl-tab', type: 'button', onclick: () => recalibrate() }, 'Calibrar'),
        nb('◀', -1, 0, 'Mover 1 px a la izquierda'), nb('▶', 1, 0, 'Mover 1 px a la derecha'), nb('▲', 0, -1, 'Mover 1 px arriba'), nb('▼', 0, 1, 'Mover 1 px abajo'), nb('0', 0, 0, 'Quitar el ajuste manual')),
      h('div', { class: 'pi-muted', style: 'font-size:11.5px;margin-top:8px;line-height:1.45' },
        'Mayús + clic (o arrastrar) sobre el suelo usa la herramienta. Fuente y Desagüe: otra vez sobre la misma baldosa la quita. Solo lo ves tú.'),
      diagEl,
    );

    function renderVals() { flowVal.textContent = cfg.flow.toFixed(1); viscVal.textContent = `${Math.round(cfg.visc * 100)}%`; }
    function setMode(id) { cfg.mode = id; modeDefs.forEach(([m], i) => modeBtns[i].setAttribute('aria-pressed', String(m === id))); hoverDirty = true; }
    function setType(i) { cfg.type = i; ctx.storage.set('tipo', i); typeBtns.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); hoverDirty = true; }
    /** Vaciar: fuera todas las partículas, fuentes, desagües y cápsulas de avatares; el tipo de lo que se vierta después no hereda nada. */
    function clearAll() {
      if (wt) { wt.clear(); gridDirty = true; terrainDirty = true; pourAcc = 0; pourTile = null; acc = 0; }
      ctx.ui.toast('Sala vaciada');
    }
    renderVals();

    let lastStatusText = '', lastDiagText = '';
    function status(now) {
      if (now - lastStatus < 250) return;
      lastStatus = now;
      let text, warn = false;
      if (!map) { text = 'Aún no he visto el mapa de la sala. Sal de la sala y vuelve a entrar: el servidor lo manda al entrar.'; warn = true; }
      else if (!geo) { text = `Sala ${map.width}×${map.height}. Calibrando: no encuentro el suelo ni avatares quietos en pantalla.`; warn = true; }
      else {
        text = `Sala ${map.width}×${map.height} · ${wt.n} partículas · ${wt.sources.length} fuentes · ${wt.drains.length} desagües`
          + (cfg.paused ? ' · en pausa' : !wt.awake && !wt.sources.length ? ' · en reposo' : '');
      }
      if (text !== lastStatusText) { lastStatusText = text; statusEl.textContent = text; statusEl.classList.toggle('warn', warn); }
      let dt = '';
      if (geo) {
        dt = `calibración: ${baseSrc === 'plano' ? 'plano del suelo' : 'avatares'} · zoom ${geo.s.toFixed(2)}`;
        if (Number.isFinite(diag.dOx)) dt += `\nplano vs avatares (${diag.n}): Δx ${diag.dOx.toFixed(1)} Δy ${diag.dOy.toFixed(1)} px`;
        dt += `\najuste: auto ${corr.x},${corr.y} · manual ${nudge.x},${nudge.y} px`;
        if (wt) dt += `\npartículas ${wt.n}/${wt.cap} · sim ${stepCost.toFixed(1)} ms (it ${wt.iters}) · dibujo ${renderCost.toFixed(1)} ms · calidad ${quality}× · bandas ${bandCount} · copias ${clones.size}`;
        dt += `\nsuelo: ${floor && floorH ? 'FloorHeightMap' : 'mapa de apilado (sin FloorHeightMap): ajuste con estimación'}`;
        if (notice) dt += `\n${notice}`;
      }
      if (idCheck.ok + idCheck.bad) dt += `${dt ? '\n' : ''}avatar id = índice: ${idCheck.ok} sí / ${idCheck.bad} no · ${avatars.size} seguidos`;
      if (dt !== lastDiagText) { lastDiagText = dt; diagEl.textContent = dt; }
    }

    ctx.log('listo: esperando el mapa de la sala (si no llega, vuelve a entrar en ella).');
  },
};

if (typeof Habbui !== 'undefined' && Habbui.modules) Habbui.modules.register(FLUIDOS_DEF);
if (typeof module !== 'undefined' && module.exports) module.exports.Pure = Pure;
