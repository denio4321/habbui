// Fluidos: agua, lava o slime hechos de partículas: llenan la sala, caen por las escaleras y rodean muebles y avatares.
// Todo es local: solo lo ves tú. No envía ningún paquete ni cambia nada para los demás.
//
// Se instala desde el menú de Habbui Studio (Alt+H → Instalar módulo → este archivo, o la URL
// https://habbui.deniolabs.dev/modules/fluidos.js).
//
// Uso: Mayús + clic (o arrastrar) sobre el suelo aplica la herramienta elegida del panel.
// Con «Ver rejilla», un punto magenta en una esquina de la rejilla se arrastra para encajarla en el suelo (flechas: 1 px).
// El mapa de alturas lo manda el servidor al entrar en la sala: si el panel dice que aún no lo ha visto,
// sal de la sala y vuelve a entrar.
//
// Estructura: la lógica pura (paquetes, partículas, geometría) está en `Pure` y se exporta para las pruebas
// (fluidos.test.mjs). El resto de setup() solo une eso con el cliente: Pixi, ratón y panel.

function makePure() {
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
        const uid = i32(), name = str(); str(); str();
        const index = i32(), x = i32(), y = i32(), zs = str();
        if (index < 0 || x < 0 || y < 0 || x >= (map ? map.width : MAX_DIM) || y >= (map ? map.height : MAX_DIM) || !/^-?\d{1,3}(\.\d{1,4})?$/.test(zs)) return null;
        const face = i32(), type = i32();
        if (face < 0 || face > 7) return null;
        if (type === 1) { str(); i32(); i32(); str(); str(); i32(); u8(); i32(); }
        else if (type === 2) { i32(); i32(); str(); i32(); for (let q = 0; q < 6; q++) u8(); i32(); str(); }
        else if (type === 4) { str(); i32(); str(); const m = i32(); if (m < 0 || m > 200 || p + 2 * m > end) return null; p += 2 * m; }
        else return null;
        out.push({ index, x, y, z: parseFloat(zs), name, id: uid });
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

  // Distancia (px a zoom 1) del centro de la baldosa al borde inferior de la caja del avatar; medida en vivo (~16). Solo informativa.
  const FOOT_DY = 16;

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
  const KINDS = 4;                    // 0 agua, 1 lava, 2 limo, 3 piedra (solo nace de la lava al tocar el agua)
  const STONE = 3;
  const PH = 0.30;                    // radio de interacción h
  const PS = 0.16;                    // separación de reposo aproximada (fija la densidad de reposo)
  const RP = 0.04;                    // radio de colisión con el terreno
  const GRAV = 9.8;
  const MAXN = 48;                    // vecinas guardadas por partícula
  const NS = 4;                       // muelles por partícula (limo)
  const SLEEP_V = 0.09, SLEEP_N = 20;     // una partícula duerme tras SLEEP_N pasos por debajo de SLEEP_V (baldosas/s)
  const VMAX = 4;                     // velocidad máxima (baldosas/s)
  const SLIDE_V = 1.0;                // velocidad (baldosas/s) a la que resbala el líquido suelto de la tapa de un mueble
  const AV_PUSH = 0.06;               // empuje máximo de un avatar por iteración
  const KIND_PARAMS = [
    // xsph: viscosidad; tens: tensión superficial; fric: rozamiento con el suelo (1/s); drag: arrastre (1/s)
    { xsph: 0.05, tens: 3e-4, fric: 0.7, drag: 0.02 },
    { xsph: 0.30, tens: 0, fric: 4, drag: 0.25 },
    { xsph: 0.40, tens: 0, fric: 3, drag: 0.12, spring: true },
    { xsph: 0, tens: 0, fric: 60, drag: 1 },                          // piedra: no se mueve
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
      this.pid = new Int32Array(max); this.nextPid = 1;                            // id único de cada partícula (para interpolar sin mezclar)
      this.calm = new Uint8Array(max); this.asleep = new Uint8Array(max);          // pasos seguidos en reposo / dormida (no se resuelve)
      this.nbc = new Uint8Array(max);                          // nº de vecinas (para el spray)
      this.nbl = new Int32Array(max * MAXN);
      this.spj = new Int32Array(max * NS).fill(-1); this.spl = new Float32Array(max * NS);
      this.remap = new Int32Array(max);
      this.n = 0; this.removed = false; this.slimeCount = 0; this.kindCount = [0, 0, 0, 0]; this._rp = 0;
      this._tHash = 0;
      this.last = { hash: 0, nbr: 0, solve: 0, col: 0, visc: 0 };      // ms de cada etapa en el último paso
      this.steam = { n: 0, x: new Float32Array(256), y: new Float32Array(256), z: new Float32Array(256), vz: new Float32Array(256), life: new Float32Array(256) };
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
      this.gridDirty = true; this.calm.fill(0); this.asleep.fill(0); this.wake();
    }
    topAt(x, y) { return x < 0 || y < 0 || x >= this.W || y >= this.H ? Infinity : this.top[y * this.W + x]; }
    wake() { this.quiet = 0; this.awake = true; }

    // ---- partículas
    /**
     * Crea una partícula. Con la sala llena (tope `cap`) un fluido del MISMO tipo que domina no entra, pero:
     *  - hay un 15 % de margen sobre el tope para cualquier tipo, y
     *  - pasado ese margen, un tipo que no es el más abundante entra RECICLANDO la partícula más antigua del tipo dominante
     * (así una sala llena de agua siempre puede recibir lava). Devuelve el índice o -1.
     */
    spawn(x, y, z, vx, vy, vz, kind) {
      let i;
      if (this.n < this.max && this.n < Math.floor(this.cap * 1.15)) i = this.n++;
      else {
        i = this._recycle(kind);
        if (i < 0) return -1;
      }
      this.px[i] = x; this.py[i] = y; this.pz[i] = z; this.vx[i] = vx; this.vy[i] = vy; this.vz[i] = vz;
      this.calm[i] = 0; this.asleep[i] = 0; this.pid[i] = this.nextPid++;
      this.kind[i] = kind; this.alive[i] = 1; this.kindCount[kind]++; if (kind === 2) this.slimeCount++;
      const b = i * NS; for (let s = 0; s < NS; s++) { this.spj[b + s] = -1; }
      this.wake();
      return i;
    }
    /** Hueco para un tipo que no es el dominante: la partícula viva más antigua del tipo más abundante. -1 si no procede. */
    _recycle(kind) {
      let dom = 0;
      for (let k = 1; k < 3; k++) if (this.kindCount[k] > this.kindCount[dom]) dom = k;
      if (dom === kind || this.kindCount[dom] === 0 || this.kindCount[kind] >= this.kindCount[dom]) return -1;
      const n = this.n;
      for (let t = 0; t < n; t++) {
        const j = (this._rp + t) % n;
        if (this.alive[j] && this.kind[j] === dom) {
          this._rp = (j + 1) % n;
          this.kindCount[dom]--; if (dom === 2) this.slimeCount--;
          for (let s = 0; s < NS; s++) this.spj[j * NS + s] = -1;        // los muelles hacia ella se sueltan solos (la distancia o el tipo no cuadran)
          return j;
        }
      }
      return -1;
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
      this.n = 0; this.removed = false; this.slimeCount = 0; this.kindCount = [0, 0, 0, 0]; this._rp = 0; this.steam.n = 0; this.sources = []; this.drains = []; this.av = [];
      this.awake = false; this.quiet = 0; this.maxV = this.avgV = 0;
    }
    setAvatars(list) { this.av = list; }
    /** Despierta las dormidas que toca una cápsula de avatar. */
    _wakeByAvatars(i) {
      for (const c of this.av) {
        const z = this.pz[i];
        if (z < c.z - 0.1 || z > c.z + c.h + 0.1) continue;
        const dx = this.px[i] - c.x, dy = this.py[i] - c.y, R = c.r + 0.12;
        if (dx * dx + dy * dy < R * R) { this.calm[i] = 0; this.asleep[i] = 0; return true; }
      }
      return false;
    }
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
      if (this.kind[i] === STONE) return;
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
      const th0 = performance.now();
      st.fill(0, 0, nc + 1);
      for (let i = 0; i < n; i++) { const c = this.cellIndex(qx[i], qy[i], qz[i]); cellOf[i] = c; st[c + 1]++; }
      for (let c = 0; c < nc; c++) st[c + 1] += st[c];
      for (let c = 0; c < nc; c++) cur[c] = st[c];
      for (let i = 0; i < n; i++) order[cur[cellOf[i]]++] = i;
      this._tHash = performance.now() - th0;
      const gx = this.gx, gy = this.gy, gz = this.gz;
      const asleep = this.asleep;
      for (let i = 0; i < n; i++) {
        if (asleep[i]) continue;                         // dormida: su lista sigue valiendo (no se ha movido ni ha entrado nadie)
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
      const iters = this.iters, asleepA = this.asleep;
      this.pushed.fill(0, 0, n);
      const L = this.last, T0 = performance.now();
      let tc = 0;
      for (let i = 0; i < n; i++) {
        if (kind[i] === STONE) { vx[i] = vy[i] = vz[i] = 0; qx[i] = px[i]; qy[i] = py[i]; qz[i] = pz[i]; this.contact[i] = 1; continue; }
        if (this.asleep[i] && !(this.av.length && this._wakeByAvatars(i))) { vx[i] = vy[i] = vz[i] = 0; qx[i] = px[i]; qy[i] = py[i]; qz[i] = pz[i]; continue; }
        const P = KIND_PARAMS[kind[i]], dr = 1 - P.drag * dt;
        vx[i] *= dr; vy[i] *= dr; vz[i] = vz[i] * dr - GRAV * dt;
        qx[i] = px[i] + vx[i] * dt; qy[i] = py[i] + vy[i] * dt; qz[i] = pz[i] + vz[i] * dt;
        this._col(i);
      }
      if (this.removed) this._compact();
      const m = this.n;
      const T1 = performance.now();
      this._neighbors();
      const T2 = performance.now();
      const rho0 = REST.rho0, inv0 = 1 / rho0, inv02 = inv0 * inv0;
      for (let it = 0; it < iters; it++) {
        for (let i = 0; i < m; i++) {
          if (asleepA[i]) continue;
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
          if (asleepA[i]) continue;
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
        for (let i = 0; i < m; i++) { if (kind[i] !== STONE && !asleepA[i]) { qx[i] += dx[i]; qy[i] += dy[i]; qz[i] += dz[i]; } }
        if (this.hasSprings) this._springs(dt, it === 0);
        const tcc = performance.now();
        for (let i = 0; i < m; i++) if (!asleepA[i]) this._col(i);
        tc += performance.now() - tcc;
        if (this.removed) break;
      }
      const T3 = performance.now();
      L.col = T1 - T0 + tc; L.hash = this._tHash; L.nbr = T2 - T1 - this._tHash; L.solve = T3 - T2 - tc;
      if (this.removed) { this._compact(); return this._finish(dt, true); }
      this._finish(dt, false);
      L.visc = performance.now() - T3;
    }

    _finish(dt, skipVisc) {
      const m = this.n, { px, py, pz, qx, qy, qz, vx, vy, vz, kind, tvx, tvy, tvz, nbl, nbc } = this;
      let maxV = 0, sum = 0;
      for (let i = 0; i < m; i++) {
        let ux = (qx[i] - px[i]) / dt, uy = (qy[i] - py[i]) / dt, uz = (qz[i] - pz[i]) / dt;
        tvx[i] = ux; tvy[i] = uy; tvz[i] = uz;
      }
      const inv0 = 1 / REST.rho0;
      const calm = this.calm, asleepA = this.asleep;
      for (let i = 0; i < m; i++) {
        if (kind[i] === STONE) { vx[i] = vy[i] = vz[i] = 0; qx[i] = px[i]; qy[i] = py[i]; qz[i] = pz[i]; continue; }
        if (asleepA[i]) { vx[i] = vy[i] = vz[i] = 0; if (calm[i] < 255) calm[i]++; continue; }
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
        if (this.contact[i]) { const f = Math.max(0, 1 - P.fric * this.visc * dt); ux *= f; uy *= f; if (nbc[i] < 3 && this._slideOff(i)) { ux = this._sx; uy = this._sy; } }
        let sp = Math.hypot(ux, uy, uz);
        const lim = this.pushed[i] ? 1.5 : VMAX;
        if (sp > lim) { const s = lim / sp; ux *= s; uy *= s; uz *= s; sp = lim; }
        vx[i] = ux; vy[i] = uy; vz[i] = uz;
        px[i] = qx[i]; py[i] = qy[i]; pz[i] = qz[i];
        if (sp > maxV) maxV = sp; sum += sp;
        // sueño: una partícula quieta durante SLEEP_N pasos se duerme; una que se mueve despierta a sus vecinas
        if (sp < SLEEP_V) { if (calm[i] < 255) calm[i]++; }
        else { calm[i] = 0; for (let k = 0; k < c; k++) { const j = nbl[base + k]; calm[j] = 0; asleepA[j] = 0; } }
      }
      if (!skipVisc) for (let i = 0; i < m; i++) { if (calm[i] >= SLEEP_N && kind[i] !== STONE) asleepA[i] = 1; }
      this.maxV = maxV; this.avgV = m ? sum / m : 0;
      if (!skipVisc) this._react();
      if (maxV < 0.35 && this.avgV < 0.08 && !this.sources.length) { if (++this.quiet >= 45) this.awake = false; } else { this.quiet = 0; this.awake = true; }
    }

    /**
     * Un poco de líquido suelto sobre la tapa de un mueble no se queda ahí: resbala hacia el borde más bajo.
     * Devuelve true y deja la velocidad horizontal deseada en _sx/_sy; false si no es la tapa de un mueble o no hay hacia dónde.
     */
    _slideOff(i) {
      const tx = Math.floor(this.qx[i]), ty = Math.floor(this.qy[i]);
      if (tx < 0 || ty < 0 || tx >= this.W || ty >= this.H) return false;
      const k = ty * this.W + tx, top = this.top[k];
      if (!(top > this.floor[k] + 0.05) || this.qz[i] > top + 0.12) return false;
      let best = -1, low = top - 0.02;
      for (let d = 0; d < 4; d++) { const t = this.topAt(tx + DX4[d], ty + DY4[d]); if (t < low) { low = t; best = d; } }
      if (best < 0) return false;
      this._sx = DX4[best] * SLIDE_V; this._sy = DY4[best] * SLIDE_V;
      return true;
    }

    /**
     * ÚNICA reacción: una partícula de lava con 2 o más de agua a su alcance se enfría y pasa a PIEDRA (queda quieta);
     * algunas de las de agua que la tocan se evaporan (se quitan y dejan un poco de vapor que sube). Nada más cambia de tipo.
     */
    _react() {
      if (!this.kindCount[1] || !this.kindCount[0]) return;
      const { kind, nbl, nbc, alive, vx, vy, vz, px, py, pz } = this, n = this.n;
      for (let i = 0; i < n; i++) {
        if (kind[i] !== 1 || !alive[i]) continue;
        let w = 0;
        const base = i * MAXN;
        for (let k = 0, c = nbc[i]; k < c; k++) { const j = nbl[base + k]; if (kind[j] === 0 && alive[j]) w++; }
        if (w < 2) continue;
        kind[i] = STONE; vx[i] = vy[i] = vz[i] = 0;
        this.kindCount[1]--; this.kindCount[STONE]++;
        for (let k = 0, c = nbc[i]; k < c; k++) {
          const j = nbl[base + k];
          if (kind[j] === 0 && alive[j] && Math.random() < 0.1) { this._steamAt(px[j], py[j], pz[j]); this.kill(j); }
        }
      }
    }
    _steamAt(x, y, z) {
      const st = this.steam;
      if (st.n >= 256) return;
      const k = st.n++;
      st.x[k] = x; st.y[k] = y; st.z[k] = z; st.vz[k] = 0.7 + Math.random() * 0.5; st.life[k] = 0.9 + Math.random() * 0.6;
    }
    /** El vapor sube y se apaga solo (no interactúa con nada). */
    stepSteam(dt) {
      const st = this.steam;
      for (let k = 0; k < st.n; k++) {
        st.z[k] += st.vz[k] * dt; st.x[k] += (Math.random() - 0.5) * 0.4 * dt; st.y[k] += (Math.random() - 0.5) * 0.4 * dt; st.life[k] -= dt;
        if (st.life[k] <= 0) { const l = --st.n; st.x[k] = st.x[l]; st.y[k] = st.y[l]; st.z[k] = st.z[l]; st.vz[k] = st.vz[l]; st.life[k] = st.life[l]; k--; }
      }
    }

    _spawnAndDrain(dt) {
      for (const s of this.sources) {
        s.acc += s.rate * dt;
        while (s.acc >= 1) {
          s.acc -= 1;
          const t = this.topAt(Math.floor(s.x), Math.floor(s.y));
          if (!(t < Infinity)) break;
          if (this.spawn(s.x + (Math.random() - 0.5) * 0.25, s.y + (Math.random() - 0.5) * 0.25, t + 0.35 + Math.random() * 0.15, 0, 0, -0.5, s.kind) < 0) { s.acc = 0; break; }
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
          this.kind[w] = this.kind[i]; this.alive[w] = 1; this.pid[w] = this.pid[i];
          for (let s = 0; s < NS; s++) { this.spj[w * NS + s] = this.spj[i * NS + s]; this.spl[w * NS + s] = this.spl[i * NS + s]; }
        }
        w++;
      }
      for (let i = 0; i < w; i++) for (let s = 0; s < NS; s++) { const j = this.spj[i * NS + s]; if (j >= 0) this.spj[i * NS + s] = remap[j]; }
      this.n = w; this.removed = false;
      this.calm.fill(0, 0, w); this.asleep.fill(0, 0, w);               // los índices han cambiado: se rehacen todas las listas
      const kc = [0, 0, 0, 0]; for (let i = 0; i < w; i++) kc[this.kind[i]]++;
      this.kindCount = kc; this.slimeCount = kc[2]; this._rp = 0;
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
          if (r > PH || !this.alive[j] || kind[j] !== 2) { spj[b + s] = -1; continue; }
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
      if (bd.key - ORDER_MARGIN > g.key) continue;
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

  /**
   * Ajuste EXACTO con los sprites de suelo del cliente: cada `plane.floor@N` es el rombo de UNA baldosa (caja de 64×32 a zoom 1).
   * `boxes` = cajas globales { x, y, width, height }. La escala sale del ancho mediano; el origen, de buscar la traslación en la que
   * más sprites caen justo sobre el vértice superior de una baldosa a su altura (`heightAt(x, y)` = suelo real, NaN si no hay baldosa).
   * Sin heurísticas de bordes, ni de grosor del suelo, ni de avatares. Devuelve { s, ox, oy, zk, keyDy, n, total, used } o null.
   *   keyDy: diferencia mediana entre el borde inferior REAL de los sprites y el proyectado (0 si coinciden).
   *   used: índices de `boxes` que han casado.
   */
  function fitFloorTiles(boxes, W, H, heightAt, zk = ZK) {
    const idx = [];
    boxes.forEach((b, i) => { if (b && b.width > 8 && b.height > 4 && Math.abs(b.width / b.height - 2) < 0.35) idx.push(i); });
    if (idx.length < 4) return null;
    const s = median(idx.map((i) => boxes[i].width)) / 64;
    const good = idx.filter((i) => Math.abs(boxes[i].width - s * 64) <= 1.5);
    if (good.length < 4 || !(s > 0.2 && s < 4)) return null;
    const rel = [], map = new Map();
    const key = (a, b) => Math.round(a) * 100003 + Math.round(b);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const h = heightAt(x, y);
      if (!(h >= 0)) continue;
      const r = { x: (x - y) * TW * s, y: (x + y) * TH * s - h * zk * s, bottom: (x + y + 2) * TH * s - h * zk * s };
      rel.push(r);
      map.set(key(r.x, r.y), r);
    }
    if (rel.length < 4) return null;
    const pts = good.map((i) => ({ i, x: boxes[i].x + boxes[i].width / 2, y: boxes[i].y, bottom: boxes[i].y + boxes[i].height }));
    const find = (px, py) => {
      let r = map.get(key(px, py));
      if (r) return r;
      for (let dx = -1; dx <= 1 && !r; dx++) for (let dy = -1; dy <= 1 && !r; dy++) { const c = map.get(key(px, py) + dx * 100003 + dy); if (c && Math.abs(c.x - px) <= 1.5 && Math.abs(c.y - py) <= 1.5) r = c; }
      return r;
    };
    const topPts = [...pts].sort((a, b) => a.y - b.y).slice(0, 6), topTiles = [...rel].sort((a, b) => a.y - b.y).slice(0, 12);
    let best = null, bestScore = 0;
    for (const a of topPts) for (const t of topTiles) {
      const ox = a.x - t.x, oy = a.y - t.y;
      let score = 0;
      for (const p of pts) if (find(p.x - ox, p.y - oy)) score++;
      if (score > bestScore) { bestScore = score; best = { ox, oy }; }
    }
    if (!best || bestScore < Math.max(4, 0.6 * pts.length)) return null;
    const xs = [], ys = [], dys = [], used = [];
    for (const p of pts) {
      const r = find(p.x - best.ox, p.y - best.oy);
      if (!r) continue;
      xs.push(p.x - r.x); ys.push(p.y - r.y); used.push(p.i);
    }
    const ox = median(xs), oy = median(ys);
    for (const p of pts) { const r = find(p.x - ox, p.y - oy); if (r) dys.push(p.bottom - (oy + r.bottom)); }
    return { s, ox, oy, zk, keyDy: median(dys), n: used.length, total: pts.length, used };
  }

  /**
   * Qué geometría se usa. Con sprites de baldosa o con plano de suelo, esa es SIEMPRE la elegida; los avatares solo dan una
   * diferencia informativa (`delta`) y nunca la corrigen (su desfase de pie no es fiable). Solo si no hay suelo se usan los avatares.
   */
  function pickCalibration(tiles, plane, avatars) {
    const geo = tiles || plane || avatars || null;
    const src = tiles ? 'tiles' : plane ? 'plano' : avatars ? 'avatares' : null;
    const delta = geo && avatars && geo !== avatars ? { dx: avatars.ox - geo.ox, dy: avatars.oy - geo.oy } : null;
    return { geo, src, delta };
  }
  /** Margen de seguridad (px): una banda de agua solo se pinta delante de un objeto si su clave lo supera en más de esto. */
  const ORDER_MARGIN = 4;

  /** Claves de orden (únicas y estables) de una banda de agua y de un borrador de objeto: nunca empatan entre fotogramas. */
  const bandZ = (key, b) => key - ORDER_MARGIN + b * 1e-3;
  const eraserZ = (key, rank) => key + 0.01 + rank * 1e-5;
  /**
   * Borradores de ESTE fotograma. `items` = piezas de sala [{ id, tag, bounds, ... }] leídas ahora mismo; se agrupan por `id` sin
   * guardar nada entre fotogramas (el cliente recicla sus objetos de Pixi, así que la identidad de un sprite no significa nada).
   * Entran los objetos que se solapan con agua real, no son de pared y no tienen el agua claramente delante. Cada pieza conserva el
   * orden de escena y todas comparten la clave del objeto. Devuelve [{ id, key, items }]; no modifica nada.
   */
  function eraserObjects(items, bandInfos, geo, maxPieces = 240) { return selectErasers(groupByObject(items), bandInfos, geo, maxPieces); }
  /** Segunda mitad de eraserObjects: con los grupos ya hechos (cacheables mientras la escena no cambie) solo se filtra. */
  function selectErasers(groups, bandInfos, geo, maxPieces = 240) {
    const out = [];
    let n = 0;
    for (const g of groups) {
      if (n + g.items.length > maxPieces) continue;
      if (wantsObject(g, bandInfos, geo)) { out.push({ id: g.id, key: g.key, items: g.items }); n += g.items.length; }
    }
    return out;
  }
  /**
   * Firma barata de la escena de sala: cuántas piezas hay y, por pieza, su objeto, su textura y su posición en pantalla
   * (a 1/4 de píxel). Si no cambia, los grupos de borradores del fotograma anterior siguen valiendo.
   * pieces: [{ id, tex, tx, ty, a, d }]; texId(tex) da un número estable por textura.
   */
  function sceneSignature(pieces, texId, idHash) {
    let h = pieces.length | 0;
    for (const p of pieces) {
      h = Math.imul(h ^ idHash(p.id), 16777619);
      h = Math.imul(h ^ texId(p.tex), 16777619);
      h = Math.imul(h ^ ((p.tx * 4) | 0), 16777619);
      h = Math.imul(h ^ ((p.ty * 4) | 0), 16777619);
      h = Math.imul(h ^ ((p.a * 64) | 0) ^ (((p.d * 64) | 0) << 11), 16777619);
    }
    return h | 0;
  }
  /** Orden de dibujo de una lista [{ z, … }]: por z ascendente y estable. */
  const drawOrder = (list) => list.map((v, i) => [v, i]).sort((a, b) => a[0].z - b[0].z || a[1] - b[1]).map((p) => p[0]);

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
  const bandKeyY = (g, U0, b) => g.oy + (U0 + (b + 1) * BAND_U) * TH * g.s + (g.keyDy || 0);

  // Parámetros de dibujo (en el módulo y en las pruebas).
  const RENDER = { SPLAT_R: 0.2, T0: 0.5, THICK_K: 0.28, THIN: 2.0 };
  const FOAM_V = 1.4, AIR_H = 0.3;
  /** Espuma: solo lo que va rápido o lo que va por el aire y está suelto. Una película fina en reposo es agua, no espuma. */
  function foamWeight(speed, nbc, aboveGround) {
    if (speed > FOAM_V) return Math.min(1.5, (speed - FOAM_V) * 0.8);
    if (aboveGround > AIR_H && nbc < 9) return 0.5;
    return 0;
  }
  /** Gota suelta (un píxel brillante): pocas vecinas Y rápida o en el aire; una partícula aislada en reposo se pinta como agua. */
  const isSpray = (nbc, speed, aboveGround) => nbc < 4 && (speed > 1.0 || aboveGround > 0.25);

  /** ¿Con qué campo coincide el id del objeto de sala de los avatares: el índice de UserUpdate o el id de usuario? */
  function chooseIdMode(recs, objIds) {
    let index = 0, uid = 0;
    for (const r of recs) { if (objIds.has(String(r.index))) index++; if (r.uid != null && objIds.has(String(r.uid))) uid++; }
    return { mode: index > 0 && index >= uid ? 'index' : uid > 0 ? 'uid' : null, index, uid };
  }
  /**
   * Emparejado por posición cuando ningún id coincide: cada avatar (x, y, z de baldosa) con el objeto de sala cuyo pie
   * (cx, bottom) esté más cerca del pie predicho, a menos de maxDist px, sin repetir objeto. Devuelve Map clave -> id de objeto.
   */
  function matchByPosition(recs, objs, geo, maxDist = 48) {
    const pairs = [];
    for (const r of recs) {
      const p = project(geo, r.x + 0.5, r.y + 0.5, r.z);
      for (const o of objs) { const d = Math.hypot(o.cx - p.x, o.bottom - (p.y + FOOT_DY * geo.s)); if (d <= maxDist) pairs.push([d, r.key, o.id]); }
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const usedK = new Set(), usedO = new Set(), out = new Map();
    for (const [, k, o] of pairs) { if (usedK.has(k) || usedO.has(o)) continue; usedK.add(k); usedO.add(o); out.set(k, o); }
    return out;
  }
  /**
   * Campo de tipos GLOBAL (no por banda): para cada tipo, una densidad suave de todas sus partículas en el mismo búfer
   * (xs, ys en píxeles del búfer). Rellena bufs[0..3] (Float32Array ≥ bw·bh) y devuelve qué tipos hay.
   */
  function kindField(xs, ys, kinds, n, bw, bh, r, bufs, doBlur, tmp, kern) {
    const NK = bufs.length, present = new Array(NK).fill(false), len = bw * bh;
    for (let k = 0; k < NK; k++) bufs[k].fill(0, 0, len);
    for (let i = 0; i < n; i++) { const k = kinds[i]; if (kern) splatK(bufs[k], bw, bh, xs[i], ys[i], kern, 1); else splat(bufs[k], bw, bh, xs[i], ys[i], r, 1); present[k] = true; }
    if (doBlur && !kern) for (let k = 0; k < NK; k++) if (present[k]) blur121(bufs[k], bw, bh, tmp);
    return present;
  }
  /** Densidad típica de cada tipo: la media de su propio campo justo donde están SUS partículas. */
  function kindNorms(bufs, xs, ys, kinds, n, bw, bh) {
    const NK = bufs.length, sum = new Float64Array(NK), cnt = new Int32Array(NK);
    for (let i = 0; i < n; i++) {
      const x = Math.min(bw - 1, Math.max(0, xs[i] | 0)), y = Math.min(bh - 1, Math.max(0, ys[i] | 0)), k = kinds[i];
      sum[k] += bufs[k][y * bw + x]; cnt[k]++;
    }
    return Array.from({ length: NK }, (_, k) => (cnt[k] ? Math.max(1e-3, sum[k] / cnt[k]) : 1));
  }
  /**
   * Tipo de cada píxel por CONCENTRACIÓN RELATIVA: la densidad de cada tipo entre su densidad típica (norms), de modo que un
   * tipo escaso pero concentrado gana donde de verdad está y no lo borra el dominante. Con histéresis: se conserva el ganador
   * del fotograma anterior (prev) mientras llegue al 85 % del mejor. out[i] = tipo (255 = sin líquido); trace[i] = otro tipo que
   * pierde pero tiene concentración > 0,35 (se mezcla al 50 % por encima), o 255.
   */
  function composeKinds(bufs, len, norms, prev, out, trace, minSum = 0.15) {
    const NK = bufs.length, c = new Float64Array(NK);
    for (let i = 0; i < len; i++) {
      let sum = 0, best = 0;
      for (let k = 0; k < NK; k++) { const v = bufs[k][i]; sum += v; c[k] = v / norms[k]; if (c[k] > c[best]) best = k; }
      if (sum < minSum) { out[i] = 255; trace[i] = 255; continue; }
      let w = best;
      if (prev) { const p = prev[i]; if (p !== 255 && p < NK && c[p] >= 0.85 * c[best]) w = p; }
      out[i] = w;
      let tk = 255, tb = 0.35;
      for (let k = 0; k < NK; k++) if (k !== w && c[k] > tb) { tb = c[k]; tk = k; }
      trace[i] = tk;
    }
  }
  /** Tipo con más densidad absoluta (empate: el de menor número). */
  const pickKind = (a, b, c) => (b > a ? (c > b ? 2 : 1) : (c > a ? 2 : 0));

  /**
   * Calidad adaptativa (pura, para poder probarla). st = { cap, iters, quality, low }; total = coste de simulación + dibujo (ms).
   * Por encima del presupuesto actúa sobre lo que domina (dibujo: resolución; simulación: iteraciones) y luego sobre el tope de
   * partículas (2×2 también con mucho coste). Por debajo de 8 ms
   * RECUPERA de forma constante: iteraciones, píxeles 1× y +10 % de tope por ventana hasta el máximo.
   */
  const ADAPT = { DEFAULT_CAP: 4000, MAX_CAP: 8000, MIN_CAP: 1500, OK_MS: 8 };
  const adaptInit = () => ({ cap: ADAPT.DEFAULT_CAP, iters: 3, quality: 1, low: 0 });
  function adaptStep(st, total, render, step) {
    let { cap, iters, quality, low } = st;
    if (total > 14) { quality = 2; if (iters > 2) iters--; cap = Math.max(ADAPT.MIN_CAP, Math.floor(cap * 0.9)); low = 0; }
    else if (total > 10) {
      // según el desglose: si manda el dibujo, primero menos resolución; si manda la simulación, primero iteraciones; luego, tope
      if (render > step && quality === 1) quality = 2;
      else if (step >= render && iters > 2) iters--;
      else cap = Math.max(ADAPT.MIN_CAP, Math.floor(cap * 0.92));
      low = 0;
    }
    else if (total < ADAPT.OK_MS) {
      low++;
      if (quality > 1 && (render * 2.3 + step < 12 || low >= 4)) { quality = 1; low = 0; }
      if (iters < 3) iters++;
      if (cap < ADAPT.MAX_CAP) cap = Math.min(ADAPT.MAX_CAP, Math.max(cap + 100, Math.ceil(cap * 1.1)));
    } else low = 0;
    return { cap, iters, quality, low };
  }

  /**
   * Tabla de color por grosor para una paleta de 7 tonos: índice ((superficie ? 3 : 0) + ondulación) * TQN + grosor·16, con la
   * ondulación en 3 niveles (agua profunda). Sustituye la cuenta en coma flotante de cada píxel por una lectura.
   */
  const TQN = 1024, RIPPLE = [-0.09, 0.01, 0.11];
  function shadeTable(pal, THIN) {
    const lut = new Uint32Array(6 * TQN);
    for (let sfc = 0; sfc < 2; sfc++) for (let r = 0; r < 3; r++) for (let tq = 0; tq < TQN; tq++) {
      const t = tq / 16, idx = 5 - (t - THIN) * 0.42 + (sfc ? 0.8 : 0) + RIPPLE[r];
      lut[(sfc * 3 + r) * TQN + tq] = t < THIN ? pal[6] : pal[idx < 0 ? 0 : idx > 5 ? 5 : idx | 0];
    }
    return lut;
  }

  // ------------------------------------------------------------------ simulación en un hilo aparte
  // Un único código para los dos caminos: el Worker se construye con el texto de esta misma fábrica (makePure) y el camino de
  // reserva (hilo principal) usa las mismas clases. Protocolo (sin SharedArrayBuffer):
  //   principal -> worker: { t:'init', W, H, max, cap, iters, visc } | { t:'cmd', cmds:[…], give:[ArrayBuffer…] } | { t:'dispose' }
  //   worker -> principal: { t:'ready' } | { t:'snap', seq, buf, n, steamN, awake, kc, last, stepMs }   (buf transferido)
  // Los búferes de instantánea van y vuelven (doble búfer): en régimen estable no se asigna memoria.
  const SNAP_STEAM = 256;
  function snapLayout(max) {
    const pos = 0, spd = pos + 12 * max, pid = spd + 4 * max, kind = pid + 4 * max, nbc = kind + max, steam = (nbc + max + 3) & ~3;
    return { max, pos, spd, pid, kind, nbc, steam, size: steam + SNAP_STEAM * 16 };
  }
  function snapViews(buf, L) {
    const m = L.max;
    return {
      x: new Float32Array(buf, L.pos, m), y: new Float32Array(buf, L.pos + 4 * m, m), z: new Float32Array(buf, L.pos + 8 * m, m),
      spd: new Float32Array(buf, L.spd, m), pid: new Int32Array(buf, L.pid, m), kind: new Uint8Array(buf, L.kind, m), nbc: new Uint8Array(buf, L.nbc, m),
      sx: new Float32Array(buf, L.steam, SNAP_STEAM), sy: new Float32Array(buf, L.steam + 4 * SNAP_STEAM, SNAP_STEAM),
      sz: new Float32Array(buf, L.steam + 8 * SNAP_STEAM, SNAP_STEAM), sl: new Float32Array(buf, L.steam + 12 * SNAP_STEAM, SNAP_STEAM),
    };
  }
  /** Copia el estado de una Water a las vistas de una instantánea (posiciones, velocidad escalar, id de partícula, tipo, vecinas, vapor). */
  function packSnapshot(w, v) {
    const n = w.n;
    for (let i = 0; i < n; i++) {
      v.x[i] = w.px[i]; v.y[i] = w.py[i]; v.z[i] = w.pz[i];
      v.spd[i] = Math.hypot(w.vx[i], w.vy[i], w.vz[i]);
      v.pid[i] = w.pid[i]; v.kind[i] = w.kind[i]; v.nbc[i] = w.nbc[i];
    }
    const st = w.steam;
    for (let k = 0; k < st.n; k++) { v.sx[k] = st.x[k]; v.sy[k] = st.y[k]; v.sz[k] = st.z[k]; v.sl[k] = st.life[k]; }
  }
  /**
   * Interpolación entre dos instantáneas A (anterior) y B (última) con alpha ∈ [0, 1]. Una partícula solo se interpola si en
   * esa posición del búfer sigue siendo LA MISMA partícula (mismo id y tipo); si el hueco se ha reciclado o la lista se ha
   * compactado, se usa directamente la posición de B (nunca se mezcla una partícula con otra).
   * A y B: { n, v }. out: { px, py, pz, spd, kind, nbc }. Devuelve B.n.
   */
  function interpSnap(A, B, alpha, out) {
    const n = B.n, b = B.v, a = A ? A.v : null, an = A ? A.n : 0;
    for (let i = 0; i < n; i++) {
      if (a && i < an && a.pid[i] === b.pid[i] && a.kind[i] === b.kind[i]) {
        out.px[i] = a.x[i] + (b.x[i] - a.x[i]) * alpha; out.py[i] = a.y[i] + (b.y[i] - a.y[i]) * alpha; out.pz[i] = a.z[i] + (b.z[i] - a.z[i]) * alpha;
      } else { out.px[i] = b.x[i]; out.py[i] = b.y[i]; out.pz[i] = b.z[i]; }
      out.spd[i] = b.spd[i]; out.kind[i] = b.kind[i]; out.nbc[i] = b.nbc[i];
    }
    return n;
  }
  /** Aplica una orden a una Water (la misma función para el Worker y para el hilo principal). */
  function applyCmd(w, c) {
    switch (c.k) {
      case 'tiles': for (let i = 0; i < c.a.length; i += 4) w.setTile(c.a[i], c.a[i + 1], c.a[i + 2], c.a[i + 3]); break;
      case 'spawn': for (let i = 0; i < c.a.length; i += 7) w.spawn(c.a[i], c.a[i + 1], c.a[i + 2], c.a[i + 3], c.a[i + 4], c.a[i + 5], c.a[i + 6] | 0); break;
      case 'src': w.addSource(c.x, c.y, c.rate, c.kind); break;
      case 'drain': w.addDrain(c.x, c.y); break;
      case 'rm': w.removeAt(c.x, c.y); break;
      case 'av': w.setAvatars(c.list); break;
      case 'clear': w.clear(); break;
      case 'params': if (c.cap != null) w.cap = c.cap; if (c.iters != null) w.iters = c.iters; if (c.visc != null) w.visc = c.visc; break;
      case 'wake': w.wake(); break;
      default: break;
    }
  }

  /** Cuerpo del Worker. Solo usa P (la fábrica ya ejecutada) y self: así se puede serializar con toString(). */
  function workerMain(P, self) {
    const DT = 1 / 30;
    let w = null, L = null, paused = false, last = performance.now(), acc = 0, dirty = false, stepMs = 0, seq = 0, timer = null;
    const free = [];
    function snapshot() {
      const e = free.pop();
      if (!e) return false;                                       // el principal aún no ha devuelto ningún búfer: se salta esta
      P.packSnapshot(w, e.v);
      self.postMessage({ t: 'snap', seq: ++seq, buf: e.buf, n: w.n, steamN: w.steam.n, awake: w.awake, kc: w.kindCount.slice(), last: { hash: w.last.hash, nbr: w.last.nbr, solve: w.last.solve, col: w.last.col, visc: w.last.visc }, stepMs }, [e.buf]);
      return true;
    }
    function tick() {
      const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (w) {
        let stepped = false;
        if (!paused && w.n + w.sources.length > 0 && (w.awake || w.sources.length > 0)) {
          acc += dt;
          let k = 0;
          const t0 = performance.now();
          while (acc >= DT && k < 2) { w.step(DT); acc -= DT; k++; stepped = true; }
          if (stepped) stepMs = stepMs ? stepMs * 0.9 + ((performance.now() - t0) / k) * 0.1 : (performance.now() - t0) / k;
          if (acc > 2 * DT) acc = 0;
        } else acc = 0;
        const steaming = w.steam.n > 0;
        if (steaming && !paused) w.stepSteam(dt);
        if (stepped || dirty || steaming) { if (snapshot()) dirty = false; }
      }
      if (typeof setTimeout === 'function') timer = setTimeout(tick, 6);
    }
    self.onmessage = (e) => {
      const m = e.data;
      if (m.t === 'init') {
        w = new P.Water(m.W, m.H, m.max); w.cap = m.cap; w.iters = m.iters; w.visc = m.visc;
        L = P.snapLayout(m.max);
        for (let i = 0; i < 3; i++) { const buf = new ArrayBuffer(L.size); free.push({ buf, v: P.snapViews(buf, L) }); }
        last = performance.now();
        self.postMessage({ t: 'ready' });
        tick();
      } else if (m.t === 'cmd' && w) {
        for (const c of m.cmds) { if (c.k === 'pause') paused = !!c.v; else P.applyCmd(w, c); }
        if (m.cmds.length) dirty = true;
        for (const b of m.give) free.push({ buf: b, v: P.snapViews(b, L) });
      } else if (m.t === 'dispose') {
        if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
        w = null;
        if (typeof self.close === 'function') self.close();
      }
    };
    self.__tick = tick;                                            // gancho para pruebas
  }
  /** Texto del Worker: la fábrica serializada + el cuerpo del Worker. `factorySrc` = makePure.toString(). */
  function workerSource(factorySrc) {
    return `"use strict";\nconst makePure = ${factorySrc};\nconst P = makePure();\n(${workerMain.toString()})(P, self);\n`;
  }

  /** Lo común a los dos caminos: el terreno y las listas de fuentes y desagües viven en `terr` (en el principal) para la interfaz. */
  class SimBase {
    constructor(W, H, max, terr) {
      this.W = W; this.H = H; this.max = max; this.terr = terr;
      this._cap = 4000; this._iters = 3; this._visc = 1; this._paramsDirty = true;
      this.stepMs = 0; this.last = { hash: 0, nbr: 0, solve: 0, col: 0, visc: 0 };
    }
    get top() { return this.terr.top; }
    get floor() { return this.terr.floor; }
    get sources() { return this.terr.sources; }
    get drains() { return this.terr.drains; }
    topAt(x, y) { return this.terr.topAt(x, y); }
    hasSource(x, y) { return this.terr.hasSource(x, y); }
    hasDrain(x, y) { return this.terr.hasDrain(x, y); }
    get cap() { return this._cap; } set cap(v) { if (v !== this._cap) { this._cap = v; this._paramsDirty = true; this._applyParams(); } }
    get iters() { return this._iters; } set iters(v) { if (v !== this._iters) { this._iters = v; this._paramsDirty = true; this._applyParams(); } }
    get visc() { return this._visc; } set visc(v) { if (v !== this._visc) { this._visc = v; this._paramsDirty = true; this._applyParams(); } }
    _applyParams() {}
  }

  /** Simulación en el hilo principal (camino de reserva): la Water es a la vez el terreno y las partículas. */
  class LocalSim extends SimBase {
    constructor(W, H, max = 8000) {
      super(W, H, max, new Water(W, H, max));
      this.mode = 'principal'; this.local = true; this.failed = null; this.w = this.terr;
      this.spd = new Float32Array(max); this.acc = 0; this.paused = false;
      this.w.cap = this._cap; this.w.iters = this._iters; this.w.visc = this._visc;
    }
    _applyParams() { this.w.cap = this._cap; this.w.iters = this._iters; this.w.visc = this._visc; }
    get n() { return this.w.n; } get px() { return this.w.px; } get py() { return this.w.py; } get pz() { return this.w.pz; }
    get kind() { return this.w.kind; } get nbc() { return this.w.nbc; } get awake() { return this.w.awake; } get steam() { return this.w.steam; }
    get kindCount() { return this.w.kindCount; }
    setTile(x, y, f, t) { this.w.setTile(x, y, f, t); }
    spawn(x, y, z, vx, vy, vz, kind) { return this.w.spawn(x, y, z, vx, vy, vz, kind); }
    addSource(x, y, r, k) { this.w.addSource(x, y, r, k); }
    addDrain(x, y) { this.w.addDrain(x, y); }
    removeAt(x, y) { return this.w.removeAt(x, y); }
    setAvatars(list) { this.w.setAvatars(list); }
    clear() { this.w.clear(); }
    wake() { this.w.wake(); }
    setPaused(v) { this.paused = !!v; }
    /** Paso fijo de 30 Hz desacoplado del dibujo. Devuelve true si el estado ha cambiado este fotograma. */
    update(now, dt) {
      const w = this.w;
      let stepped = false;
      if (!this.paused && w.n + w.sources.length > 0 && (w.awake || w.sources.length > 0)) {
        this.acc += dt;
        let k = 0;
        const t0 = performance.now();
        while (this.acc >= 1 / 30 && k < 2) { w.step(1 / 30); this.acc -= 1 / 30; k++; stepped = true; }
        if (stepped) { this.stepMs = this.stepMs ? this.stepMs * 0.9 + ((performance.now() - t0) / k) * 0.1 : (performance.now() - t0) / k; Object.assign(this.last, w.last); }
        if (this.acc > 2 / 30) this.acc = 0;
      } else this.acc = 0;
      if (w.steam.n && !this.paused) w.stepSteam(dt);
      const n = w.n, vx = w.vx, vy = w.vy, vz = w.vz, spd = this.spd;
      for (let i = 0; i < n; i++) spd[i] = Math.hypot(vx[i], vy[i], vz[i]);
      return stepped;
    }
    dispose() {}
  }

  /**
   * Simulación en un Worker. `deps.makeWorker(src)` crea el Worker (Blob URL en el módulo; un falso en las pruebas) y
   * `deps.src` es el texto del Worker. Si el Worker no existe, falla o no responde en `readyTimeout` ms, `failed` se llena y quien
   * lo use debe pasar a LocalSim (con la misma interfaz). El estado que se ve es la última instantánea, interpolada en el tiempo.
   */
  class WorkerSim extends SimBase {
    constructor(W, H, max, deps, readyTimeout = 1500) {
      super(W, H, max, new Water(W, H, 16));                      // espejo mínimo: terreno y listas para la interfaz
      this.mode = 'worker'; this.local = false; this.failed = null; this.ready = false; this.readyTimeout = readyTimeout;
      this.L = snapLayout(max); this.q = []; this.tiles = []; this.spawns = []; this.give = []; this.inbox = [];
      this.A = null; this.B = null; this.tA = 0; this.tB = 0; this.interval = 33; this.paused = false;
      this.n = 0; this.awake = false; this.kindCount = [0, 0, 0, 0]; this.seqSeen = 0; this.received = 0; this.pending = 0;
      this.px = new Float32Array(max); this.py = new Float32Array(max); this.pz = new Float32Array(max); this.spd = new Float32Array(max);
      this.kind = new Uint8Array(max); this.nbc = new Uint8Array(max);
      this.steam = { n: 0, x: new Float32Array(SNAP_STEAM), y: new Float32Array(SNAP_STEAM), z: new Float32Array(SNAP_STEAM), life: new Float32Array(SNAP_STEAM) };
      this.deps = deps; this.t0 = performance.now(); this._lastSent = '';
      try {
        this.worker = deps.makeWorker(deps.src);
        this.worker.onmessage = (e) => this._onMessage(e.data);
        this.worker.onerror = (e) => { this.failed = `error del Worker: ${e?.message ?? e}`; };
        this.worker.postMessage({ t: 'init', W, H, max, cap: this._cap, iters: this._iters, visc: this._visc });
        this._paramsDirty = false;
      } catch (err) { this.failed = `no se pudo crear el Worker: ${err?.message ?? err}`; }
    }
    _onMessage(m) { if (m.t === 'ready') this.ready = true; else if (m.t === 'snap') this.inbox.push(m); }
    _applyParams() {}
    setTile(x, y, f, t) { this.terr.setTile(x, y, f, t); this.tiles.push(x, y, f, t); }
    spawn(x, y, z, vx, vy, vz, kind) {
      if (this.pending > 600) return -1;                          // el Worker va retrasado: no se acumulan órdenes sin fin
      this.spawns.push(x, y, z, vx, vy, vz, kind); this.pending++;
      return 0;
    }
    addSource(x, y, r, k) { this.terr.addSource(x, y, r, k); this.q.push({ k: 'src', x, y, rate: r, kind: k }); }
    addDrain(x, y) { this.terr.addDrain(x, y); this.q.push({ k: 'drain', x, y }); }
    removeAt(x, y) { const r = this.terr.removeAt(x, y); this.q.push({ k: 'rm', x, y }); return r; }
    setAvatars(list) {
      const key = list.length ? JSON.stringify(list) : '';
      if (key === this._lastSent) return;
      this._lastSent = key;
      this.q.push({ k: 'av', list: list.map((c) => ({ x: c.x, y: c.y, z: c.z, r: c.r, h: c.h })) });
    }
    clear() {
      this.terr.clear(); this.q.length = 0; this.spawns.length = 0; this.pending = 0; this.q.push({ k: 'clear' }); this._lastSent = '';
      this.n = 0; this.steam.n = 0;
      if (this.A) this.give.push(this.A.buf);
      if (this.B) this.give.push(this.B.buf);
      this.A = this.B = null;
    }
    wake() { if (!this.q.length || this.q[this.q.length - 1].k !== 'wake') this.q.push({ k: 'wake' }); }
    setPaused(v) { if (!!v !== this.paused) { this.paused = !!v; this.q.push({ k: 'pause', v: this.paused }); } }
    /** Manda las órdenes acumuladas y devuelve los búferes ya usados. Una sola vez por fotograma. */
    flush() {
      if (this.failed || !this.worker) return;
      const cmds = [];
      if (this.tiles.length) { cmds.push({ k: 'tiles', a: Float32Array.from(this.tiles) }); this.tiles.length = 0; }
      if (this._paramsDirty) { cmds.push({ k: 'params', cap: this._cap, iters: this._iters, visc: this._visc }); this._paramsDirty = false; }
      for (const c of this.q) cmds.push(c);
      this.q.length = 0;
      if (this.spawns.length) { cmds.push({ k: 'spawn', a: Float32Array.from(this.spawns) }); this.spawns.length = 0; this.pending = 0; }
      if (!cmds.length && !this.give.length) return;
      const give = this.give.splice(0);
      this.worker.postMessage({ t: 'cmd', cmds, give }, give);
    }
    update(now) {
      if (this.failed) return false;
      if (!this.ready && now - this.t0 > this.readyTimeout) { this.failed = 'el Worker no responde'; return false; }
      this.flush();
      let fresh = false;
      if (this.inbox.length) {
        const last = this.inbox[this.inbox.length - 1];
        for (const m of this.inbox) if (m !== last) this.give.push(m.buf);     // las instantáneas atrasadas se devuelven sin usar
        this.inbox.length = 0;
        if (this.A) this.give.push(this.A.buf);
        this.A = this.B;
        this.B = { buf: last.buf, v: snapViews(last.buf, this.L), n: last.n };
        this.tA = this.tB; this.tB = now; this.received++;
        this.interval = this.A ? Math.min(100, Math.max(16, this.tB - this.tA)) : 33;
        this.awake = last.awake; this.kindCount = last.kc; this.stepMs = last.stepMs; Object.assign(this.last, last.last);
        const st = this.steam, v = this.B.v;
        st.n = last.steamN;
        for (let k = 0; k < st.n; k++) { st.x[k] = v.sx[k]; st.y[k] = v.sy[k]; st.z[k] = v.sz[k]; st.life[k] = v.sl[k]; }
        fresh = true;
      }
      if (!this.B) return fresh;
      const alpha = this.A ? Math.min(1, Math.max(0, (now - this.tB) / this.interval)) : 1;
      this.n = interpSnap(this.A, this.B, alpha, this);
      return fresh || (alpha < 1 && this.n > 0);
    }
    dispose() {
      try { this.worker?.postMessage({ t: 'dispose' }); } catch { /* ya cerrado */ }
      try { this.worker?.terminate?.(); } catch { /* ya cerrado */ }
      try { this.deps?.dispose?.(); } catch { /* sin URL */ }
      this.worker = null; this.failed = this.failed ?? 'cerrado';
    }
  }

  /** Un pointerdown con Mayús sobre el lienzo arma la herramienta aunque no haya llegado el keydown de Mayús. */
  const pointerArm = (e, onCanvas) => e.type === 'pointerdown' && e.button === 0 && !!onCanvas && e.shiftKey === true;
  /**
   * Baldosa de agarre de la rejilla: la abierta con menor x+y (esquina del fondo, empate: menor x) cuyo vértice superior cae dentro de
   * `box` ({x0,y0,x1,y1}, coordenadas de la capa) encogida `margin`. Si ninguna cae dentro, la de vértice más cercano al centro.
   * Sin `box`, la de menor x+y.
   */
  function gripTile(W, H, isOpen, vertex, box, margin) {
    const m = margin || 0;
    const b = box ? { x0: box.x0 + m, y0: box.y0 + m, x1: box.x1 - m, y1: box.y1 - m } : null;
    const cx = b ? (box.x0 + box.x1) / 2 : 0, cy = b ? (box.y0 + box.y1) / 2 : 0;
    let best = null, near = null, nearD = Infinity;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if (!isOpen(x, y)) continue;
      const v = vertex(x, y);
      const inside = !b || (v.x >= b.x0 && v.x <= b.x1 && v.y >= b.y0 && v.y <= b.y1);
      if (inside && (!best || x + y < best.x + best.y || (x + y === best.x + best.y && x < best.x))) best = { x, y };
      if (b) { const d = (v.x - cx) ** 2 + (v.y - cy) ** 2; if (d < nearD) { nearD = d; near = { x, y }; } }
    }
    return best || near;
  }
  /** Si Mayús se armó por puntero, se suelta en cuanto un evento llega sin shiftKey (y no hay gesto en curso). */
  const shiftRelease = (e, byPointer, busy) => !!byPointer && !busy && !e.shiftKey;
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
  /**
   * Núcleo de splat precalculado: 16 tablas (desplazamientos subpíxel de 1/4) del disco suave de radio r. Con `blur`, el
   * desenfoque [1 2 1]² va ya dentro del núcleo (splat y desenfoque son lineales: es lo mismo que desenfocar después) y se
   * ahorra recorrer el búfer. Sin sqrt ni redondeos por píxel al pintar.
   */
  function makeKernel(r, blur) {
    const R = Math.ceil(r) + (blur ? 1 : 0) + 1, size = 2 * R + 2, tables = [];
    for (let oy = 0; oy < 4; oy++) for (let ox = 0; ox < 4; ox++) {
      const buf = new Float32Array(size * size);
      splat(buf, size, size, R + ox / 4, R + oy / 4, r, 1);
      if (blur) blur121(buf, size, size, new Float32Array(size));
      tables.push(buf);
    }
    // límites no nulos por fila de cada tabla: el núcleo es un disco y las esquinas del cuadrado no se recorren
    const lo = [], hi = [];
    for (const t of tables) {
      const l = new Int16Array(size), h = new Int16Array(size);
      for (let y = 0; y < size; y++) {
        let a = size, b = -1;
        for (let x = 0; x < size; x++) if (t[y * size + x] > 1e-6) { if (x < a) a = x; b = x; }
        l[y] = a; h[y] = b + 1;
      }
      lo.push(l); hi.push(h);
    }
    return { R, size, tables, lo, hi };
  }
  function splatK(buf, bw, bh, cx, cy, k, w, rmin, rmax) {
    let ix = Math.floor(cx), iy = Math.floor(cy), fx = Math.round((cx - ix) * 4), fy = Math.round((cy - iy) * 4);
    if (fx === 4) { fx = 0; ix++; } if (fy === 4) { fy = 0; iy++; }
    const ti = fy * 4 + fx, t = k.tables[ti], lo = k.lo[ti], hi = k.hi[ti], size = k.size, x0 = ix - k.R, y0 = iy - k.R;
    const ky0 = y0 < 0 ? -y0 : 0, ky1 = y0 + size > bh ? bh - y0 : size, kxmin = x0 < 0 ? -x0 : 0, kxmax = x0 + size > bw ? bw - x0 : size;
    for (let ky = ky0; ky < ky1; ky++) {
      const d = (y0 + ky) * bw + x0, sidx = ky * size;
      const a = lo[ky] > kxmin ? lo[ky] : kxmin, b = hi[ky] < kxmax ? hi[ky] : kxmax;
      for (let kx = a; kx < b; kx++) buf[d + kx] += w * t[sidx + kx];
      if (rmin && a < b) { const yy = y0 + ky; if (x0 + a < rmin[yy]) rmin[yy] = x0 + a; if (x0 + b > rmax[yy]) rmax[yy] = x0 + b; }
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
    SNAP_STEAM, snapLayout, snapViews, packSnapshot, interpSnap, applyCmd, workerMain, workerSource, SimBase, LocalSim, WorkerSim, shadeTable, TQN, makeKernel, splatK, STONE, ADAPT, adaptInit, adaptStep, kindField, kindNorms, composeKinds, pickKind, fitFloorTiles, pickCalibration, ORDER_MARGIN, bandZ, eraserZ, eraserObjects, drawOrder, foamWeight, isSpray, chooseIdMode, matchByPosition, pointerArm, shiftRelease, gripTile, splat, blur121, detectUsers, tileContains, estimateFloor, BAND_U, particleU, bandIndex, bandKeyY, RENDER, liquidCoverage, BODY, ZK, TW, TH, FOOT_DY, KINDS, PH, PS, RP, REST, KIND_PARAMS, Water,
    detectHeightMap, detectHeightMapUpdate, detectFloorMap, detectUserUpdate, updateShape, heightOf,
    project, unproject, pickTile, floorExtents, fitFloor, fitAvatars, median,
    selectErasers, sceneSignature, groupByObject, wantsObject, isWallSprite, particleKey, avatarPos, invMat, mulMat,
  };
}
const Pure = makePure();

// ------------------------------------------------------------------ módulo
const FLUIDOS_DEF = {
  id: 'fluidos',
  name: 'Fluidos',
  description: 'Agua, lava y slime hechos de partículas: llenan la sala, caen por las escaleras y rodean muebles y avatares. Solo lo ves tú.',
  version: '2.1.0',
  author: 'Habbui',

  setup(ctx) {
    const P = Pure;
    const { h } = ctx.ui;
    const ui = ctx.ui.raw;
    const room = ctx.room.raw;
    const canDrag = typeof ctx.room.drag === 'function';     // Studio antiguo: sin asa, quedan las flechas del panel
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
        shades: [rgba(0x0b2f8f, .95), rgba(0x1247b8, .9), rgba(0x1b63dc, .85), rgba(0x2b83f0, .78), rgba(0x45a0ff, .68), rgba(0x5fb4ff, .55), rgba(0x4fa9ff, .42)],
        rim: rgba(0xa6d9ff, .9), foam: rgba(0xeaf8ff, .95), spec: rgba(0xffffff, .95) },
      { id: 'lava', name: 'Lava', dot: 0xff6a1a, top: 0xff6a1a, edge: 0xffd27a,
        shades: [rgba(0x4a0f04, 1), rgba(0x7a1a06, 1), rgba(0xb02a08, 1), rgba(0xe8541a, 1), rgba(0xff7a24, 1), rgba(0xff9430, 1), rgba(0xff8a2a, .88)],
        rim: rgba(0xffe9a0, 1), foam: rgba(0xfff0b0, 1), spec: rgba(0xfff6c8, 1) },
      { id: 'limo', name: 'Slime', dot: 0x7be04a, top: 0x7be04a, edge: 0xd8ff9e,
        shades: [rgba(0x255f16, .97), rgba(0x2f7d1c, .95), rgba(0x47a52a, .93), rgba(0x5cbf36, .91), rgba(0x78d84a, .88), rgba(0x6cd03c, .8), rgba(0x7ee04e, .62)],
        rim: rgba(0xb4f080, .95), foam: rgba(0xe6ffc0, .97), spec: rgba(0xf4ffd0, .95) },
      // 3: piedra (lava enfriada por el agua); no se puede verter, solo nace de la reacción
      { id: 'piedra', name: 'Piedra', dot: 0x555a63, top: 0x555a63, edge: 0xaab0bb,
        shades: [rgba(0x0c0d10, 1), rgba(0x16181d, 1), rgba(0x23262d, 1), rgba(0x30343c, 1), rgba(0x434852, 1), rgba(0x575c68, 1), rgba(0x4a4f5a, .95)],
        rim: rgba(0x8b919e, 1), foam: rgba(0x9aa0ac, 1), spec: rgba(0xb6bcc8, 1) },
    ];
    const POURABLE = 3;                 // agua, lava y limo
    const SIN = new Uint8Array(64);
    for (let i = 0; i < 64; i++) SIN[i] = Math.round(7.5 + 7.5 * Math.sin((i / 64) * Math.PI * 2));
    const BAYER = new Uint8Array([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);

    const DT = 1 / 30;                  // paso de simulación fijo
    const MAX_CLONES = 240;
    const AV_R = 0.22, AV_H = 1.6;      // cápsula de un avatar
    const POUR_RATE = 60;               // partículas por segundo y unidad de caudal al verter
    const SRC_RATE = 30;                // ídem para una fuente

    // ---------------------------------------------------------------- estado
    const cfg = {
      type: Math.min(2, Math.max(0, ctx.storage.get('tipo', 0) | 0)),
      flow: Number(ctx.storage.get('caudal', 2)) || 2,
      visc: Number(ctx.storage.get('visc', 0.5)),
      grid: !!ctx.storage.get('rejilla', false),
      solid: !!ctx.storage.get('solidos2', true),      // los muebles son cajas sólidas (por defecto)
      thread: ctx.storage.get('hilo', true) !== false,      // simulación en un Worker (por defecto) o en el hilo principal
      dots: false,                                     // depuración: una partícula = un punto de 2×2 px
      mode: 'verter',
      paused: false,
    };
    if (!Number.isFinite(cfg.visc)) cfg.visc = 0.5;
    const nudge = { x: Number(ctx.storage.get('nx', 0)) | 0, y: Number(ctx.storage.get('ny', 0)) | 0 };
    let notice = '';
    if (!ctx.storage.get('nudge201', false)) {        // una sola vez: el ajuste manual antiguo compensaba un error que ya se corrige solo
      if (nudge.x || nudge.y) notice = 'ajuste manual reiniciado (2.0.1)';
      nudge.x = nudge.y = 0; ctx.storage.set('nx', 0); ctx.storage.set('ny', 0); ctx.storage.set('nudge201', true);
    }

    let map = null;                 // { width, height, raw, at }
    let floor = null;               // { width, height, heights, at }
    let wt = null;                  // simulación: LocalSim (hilo principal) o WorkerSim (Worker); misma interfaz
    let simNote = '';               // por qué se usa el hilo principal, si se usa
    const WORKER_SRC = (() => { try { return P.workerSource(makePure.toString()); } catch { return ''; } })();
    /** Crea la simulación: en un Worker (Blob URL) si se puede y está activado; si no, en el hilo principal. */
    function makeSim(W, H) {
      simNote = '';
      if (cfg.thread && WORKER_SRC && typeof Worker === 'function' && typeof Blob === 'function' && typeof URL?.createObjectURL === 'function') {
        let url = null;
        const deps = {
          src: WORKER_SRC,
          makeWorker(src) { url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' })); return new Worker(url); },
          dispose() { if (url) { URL.revokeObjectURL(url); url = null; } },     // la URL se libera al apagar el módulo o cambiar de sala
        };
        const s = new P.WorkerSim(W, H, 8000, deps);
        if (!s.failed) return s;
        simNote = `hilo principal (sin Worker: ${s.failed})`;
        s.dispose();
      } else simNote = cfg.thread ? 'hilo principal (sin Worker en este navegador)' : 'hilo principal (elegido)';
      if (simNote.startsWith('hilo principal (sin')) ctx.log('simulación:', simNote);
      return new P.LocalSim(W, H, 8000);
    }
    /** El Worker ha fallado o no responde: se sigue en el hilo principal con el mismo terreno, fuentes y desagües. */
    function toLocal(reason) {
      const old = wt;
      simNote = `hilo principal (sin Worker: ${reason})`;
      ctx.log('simulación:', simNote);
      const nw = new P.LocalSim(old.W, old.H, old.max);
      const srcs = old.sources.slice(), drs = old.drains.slice();
      nw.cap = old.cap; nw.iters = old.iters; nw.visc = old.visc;
      old.dispose();
      wt = nw;
      applyGround();
      for (const s of srcs) nw.addSource(s.x, s.y, s.rate, s.kind);
      for (const d of drs) nw.addDrain(d.x, d.y);
      terrainDirty = true; gridDirty = true;
    }
    /** Cambia entre Worker e hilo principal (se pierden las partículas; se conserva el terreno, las fuentes y los desagües). */
    function rebuildSim() {
      if (!wt) return;
      const old = wt, srcs = old.sources.slice(), drs = old.drains.slice(), cap = old.cap, iters = old.iters, visc = old.visc;
      old.dispose();
      wt = makeSim(map.width, map.height);
      wt.cap = cap; wt.iters = iters; wt.visc = visc;
      applyGround();
      for (const s of srcs) wt.addSource(s.x, s.y, s.rate, s.kind);
      for (const d of drs) wt.addDrain(d.x, d.y);
      pourAcc = 0; pourTile = null; terrainDirty = true; gridDirty = true; rendered = false;
    }
    let floorH = null;              // alturas del suelo (sin furnis) por baldosa
    let fitH = null;                // alturas para ajustar el plano del suelo (el suelo, o una estimación si no hay FloorHeightMap)
    let bandU0 = 0, bandN = 1, bandCnt = new Int32Array(2), bandCur = new Int32Array(2);
    let spdA = null, airA = null;
    let sxA = null, syA = null, keyA = null, bandA = null, sortA = null, onTopA = null;
    const avatars = new Map();      // índice -> { x, y, z, since, moving, posture, fx, fy, tx, ty, t0, miss }
    const badHeaders = new Set();
    let loggedUpd = 0, loggedUsers = 0;
    let terrainDirty = true;
    let idMode = null;                  // cómo se empareja un avatar con su objeto de sala: 'index' | 'uid' | 'pos' | null (sin emparejar)
    let posMap = new Map(), lastIdTry = -1e9, idLogged = false;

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
      wt?.dispose();
      wt = makeSim(m.width, m.height);
      resetAdaptive();
      buildFloorH();
      applyGround();
      applyViscosity();
      const N = wt.max;
      sxA = new Float32Array(N); syA = new Float32Array(N); keyA = new Float32Array(N); bandA = new Int32Array(N); spdA = new Float32Array(N); airA = new Float32Array(N); kxA = new Float32Array(N); kyA = new Float32Array(N); kkA = new Uint8Array(N); sortA = new Int32Array(N); onTopA = new Uint8Array(N); bandA.fill(-1);
      disposeBands();
      bandA.fill(-1);
      avatars.clear();
      geo = null; base = null; tileFit = null; corr.x = corr.y = 0; corrCand = null; floorNodes = []; geoKey = '';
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
          for (const u of ents) {
            const a = avatars.get(u.index);
            if (a) a.uid = u.id;
            else avatars.set(u.index, { uid: u.id, x: u.x, y: u.y, z: u.z, since: now, moving: false, posture: false, fx: u.x, fy: u.y, tx: u.x, ty: u.y, t0: now, miss: 0 });
          }
          if (loggedUsers++ < 3) ctx.log(`entidades (cabecera ${id}): ${ents.length}`);
          return;
        }
        const us = P.detectUserUpdate(b, map);
        if (us) {
          for (const u of us) {
            const a = avatars.get(u.index);
            if (a && a.x === u.x && a.y === u.y && a.z === u.z && a.moving === u.moving && a.tx === u.mvx && a.ty === u.mvy) { a.posture = u.posture; continue; }
            avatars.set(u.index, { uid: a ? a.uid : null, x: u.x, y: u.y, z: u.z, since: now, moving: u.moving, posture: u.posture, fx: u.x, fy: u.y, tx: u.mvx, ty: u.mvy, t0: now, miss: 0 });
          }
        }
      }
    }

    // ---------------------------------------------------------------- Pixi
    let steamG = null;
    let gripG = null, grip = null, gripStart = null;
    let root = null, gridG = null, hoverG = null, fxG = null, gClassWarn = 0, lastClassTry = 0;
    let waterScene = null, outSprite = null, rt = null, rtMode = false;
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
        gridG = new cl.graphics(); hoverG = new cl.graphics(); fxG = new cl.graphics(); steamG = new cl.graphics();
        for (const g of [root, gridG, hoverG, fxG, steamG]) { g.eventMode = 'none'; g.interactiveChildren = false; g.label = 'habbui:fluidos'; }
        tmpMat = new (layer.worldTransform.constructor)();
        // Escena de agua aparte (no está en el escenario) que se renderiza a una textura con los borradores de los muebles.
        waterScene = new cl.container(); waterScene.sortableChildren = true; waterScene.eventMode = 'none'; waterScene.label = 'habbui:fluidos-agua';
        try {
          const rend = target.renderer;
          if (typeof rend.generateTexture !== 'function' || typeof rend.render !== 'function') throw new Error('el renderer no tiene generateTexture/render');
          const probe2 = new cl.graphics(); probe2.rect(0, 0, 4, 4).fill(0xffffff);
          rt = rend.generateTexture(probe2); probe2.destroy();
          if (!rt?.source || typeof rt.source.resize !== 'function') throw new Error('textura de render sin source.resize');
          try { rt.source.scaleMode = 'nearest'; } catch { /* sin modo de escala */ }
          outSprite = new Sprite(rt); outSprite.eventMode = 'none'; outSprite.visible = false; root.addChild(outSprite);
          rtMode = true; rtW = rtH = 0;
        } catch (err) { rtMode = false; ctx.log('sin render a textura: el agua se pinta sin oclusión por borrado', err); }
        terrainDirty = true;
      }
      if (canDrag && (!gripG || gripG.destroyed)) {
        const GC = target.classes(true).graphics;
        gripG = new GC(); gripG.label = 'habbui:fluidos-asa'; gripG.zIndex = 1e9;
        gripG.eventMode = 'none';       // da igual: ctx.room.drag no usa los eventos de Pixi
        gripG.visible = false;
        grip?.destroy();
        grip = ctx.room.drag(gripG, {
          pad: 6,
          onStart: () => { gripStart = { x: nudge.x, y: nudge.y }; },
          onMove: (d) => gripStart && setNudgeTo(gripStart.x + d.dx, gripStart.y + d.dy, false),       // en vivo, sin escribir en storage
          onEnd: (d) => {
            const s0 = gripStart; gripStart = null;
            if (!s0) return;
            if (d.cancelled) setNudgeTo(s0.x, s0.y, false); else setNudgeTo(s0.x + d.dx, s0.y + d.dy);   // se guarda al soltar
          },
          onKey: (e) => {
            const k = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
            if (!k) return false;
            const n = e.shiftKey ? 10 : 1; setNudge(k[0] * n, k[1] * n); return true;
          },
        });
      }
      if (gripG && gripG.parent !== root) root.addChild(gripG);
      if (root.parent !== layer) { layer.addChildAt(root, 0); layer.addChildAt(fxG, 1); layer.addChildAt(steamG, 2); }
      // rejilla y cursor de depuración dentro de la raíz con zIndex muy bajo: quedan por debajo del agua y de las copias de muebles
      if (gridG.parent !== root) { gridG.zIndex = -1e9; hoverG.zIndex = -1e9 + 1; root.addChild(gridG); root.addChild(hoverG); }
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

    /** Averigua qué relaciona al avatar con su objeto de sala: el índice, el id de usuario, o (si nada coincide) la posición. */
    function discoverIds(now) {
      lastIdTry = now;
      const objs = room.objects().filter((o) => o.kind === 'avatar' && o.bounds.width > 0);
      if (!objs.length) return;
      const ids = new Set(objs.map((o) => String(o.id)));
      const recs = [...avatars].map(([index, a]) => ({ index, uid: a.uid }));
      const r = P.chooseIdMode(recs, ids);
      if (!idLogged && recs.length) { idLogged = true; ctx.log('avatares: ids de los objetos', [...ids].slice(0, 8), '· entidades (índice, id de usuario)', recs.slice(0, 8).map((q) => [q.index, q.uid]), '· coincidencias', r); }
      if (r.mode) { idMode = r.mode; return; }
      if (!geo) return;
      const cand = [...avatars].filter(([, a]) => !a.moving && !a.posture).map(([index, a]) => ({ key: index, x: a.x, y: a.y, z: a.z }));
      posMap = P.matchByPosition(cand, objs.map((o) => ({ id: String(o.id), cx: o.bounds.x + o.bounds.width / 2, bottom: o.bounds.y + o.bounds.height })), geo, 48 * geo.s);
      idMode = posMap.size ? 'pos' : null;
    }
    function avObject(index, a) {
      if (idMode === 'index') return room.object(index);
      if (idMode === 'uid') return a.uid != null ? room.object(a.uid) : undefined;
      if (idMode === 'pos') { const id = posMap.get(index); return id != null ? room.object(id) : undefined; }
      return undefined;
    }

    function avatarFit(now) {
      if ((idMode === null || idMode === 'pos') ? now - lastIdTry > 1500 : now - lastIdTry > 6000) discoverIds(now);
      const samples = [];
      for (const [idx, a] of avatars) {
        if (a.moving || a.posture || now - a.since < 800) continue;
        const v = avObject(idx, a);
        if (!v || v.kind !== 'avatar') continue;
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

    // Ajuste exacto por baldosas: cada plane.floor@N es el rombo de una baldosa. Una vez ajustado, mientras la cámara solo se
    // desplace (misma escala, mismas distancias entre piezas de muestra) el origen se mueve con una pieza de referencia: no se
    // vuelve a buscar. Si cambia el zoom o las piezas, se ajusta de nuevo.
    let tileFit = null;
    function tileFitOk() {
      const t = tileFit;
      if (!t || t.ref.destroyed || !t.ref.parent) return null;
      const rb = t.ref.getBounds();
      if (Math.abs(rb.width - t.w) > 0.5) return null;
      for (const r of t.rel) {
        if (r.n.destroyed || !r.n.parent) return null;
        const b = r.n.getBounds();
        if (Math.abs(b.x - rb.x - r.dx) > 1.5 || Math.abs(b.y - rb.y - r.dy) > 1.5) return null;
      }
      return { ...t.base, ox: rb.x + t.oxr, oy: rb.y + t.oyr };
    }
    function refitTiles() {
      const nodes = floorNodes.filter((n) => n && !n.destroyed && n.parent && n.visible !== false);
      if (nodes.length < 4) return null;
      const boxes = nodes.map((n) => { const b = n.getBounds(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
      const heights = floor && floorH ? floorH : fitH;
      const f = P.fitFloorTiles(boxes, map.width, map.height, (x, y) => heights[y * map.width + x]);
      if (!f) return null;
      const r0 = boxes[f.used[0]];
      tileFit = {
        base: f, ref: nodes[f.used[0]], w: r0.width, oxr: f.ox - r0.x, oyr: f.oy - r0.y,
        rel: f.used.slice(1, 13).map((i) => ({ n: nodes[i], dx: boxes[i].x - r0.x, dy: boxes[i].y - r0.y })),
      };
      if (!tileLogged) { tileLogged = true; ctx.log(`calibración por baldosas: ${f.n} de ${f.total} sprites de suelo casan; zoom ${f.s.toFixed(2)}, keyDy ${f.keyDy.toFixed(1)}`); }
      return f;
    }
    let tileLogged = false;

    function calibrate(now) {
      if (!floorNodes.length ? now - lastScan > 500 : now - lastScan > 4000) scanFloor(now);
      let src = null;
      if (fitH && floorNodes.length >= 4) {
        let fit = tileFitOk();
        if (!fit) { tileFit = null; fit = refitTiles(); }
        if (fit) { base = fit; baseSrc = 'tiles'; src = 'tiles'; }
      }
      if (!src) {
        // Sin sprites por baldosa: caja del plano del suelo (izquierda, derecha, arriba).
        const box = fitH ? floorBox() : null;
        if (box) {
          const key = `${box.left.toFixed(1)},${box.right.toFixed(1)},${box.top.toFixed(1)}`;
          if (!(key === geoKey && base && baseSrc === 'plano')) {
            const f = P.fitFloor(P.floorExtents(map.width, map.height, (x, y) => fitH[y * map.width + x]), box);
            if (f && f.s > 0.2 && f.s < 4) { base = f; baseSrc = 'plano'; geoKey = key; }
          }
          if (base && baseSrc === 'plano') src = 'plano';
        }
      }
      // Los avatares son solo un contraste informativo cuando hay suelo; nunca corrigen la geometría.
      if (src) {
        if (now - lastAvatarFit > 1500) {
          lastAvatarFit = now;
          const af = avatarFit(now);
          if (af) { const c = P.pickCalibration(base, null, af).delta; diag.dOx = c.dx; diag.dOy = c.dy; }
        }
      } else if (now - lastAvatarFit > 500 || !base) {
        // Sin suelo en pantalla: se usan los avatares quietos.
        lastAvatarFit = now;
        const af = avatarFit(now);
        if (af && (!base || baseSrc !== 'avatares' || Math.abs(base.ox - af.ox) > 0.3 || Math.abs(base.oy - af.oy) > 0.3 || Math.abs(base.s - af.s) > 1e-3)) {
          base = af; baseSrc = 'avatares';
        }
      }
      return base ? composeGeo() : false;
    }

    function recalibrate() {
      tileFit = null; corr.x = corr.y = 0; corrCand = null; base = null; geo = null; geoKey = ''; lastAvatarFit = 0; lastScan = -1e9; floorNodes = [];
      diag.dOx = diag.dOy = NaN;
      ctx.ui.toast('Calibrando de nuevo');
    }
    function setNudgeTo(x, y, persist = true) {
      nudge.x = Math.round(x); nudge.y = Math.round(y);
      if (persist) { ctx.storage.set('nx', nudge.x); ctx.storage.set('ny', nudge.y); }
      lastDiagText = '';
    }
    function setNudge(dx, dy) { if (dx === 0 && dy === 0) setNudgeTo(0, 0); else setNudgeTo(nudge.x + dx, nudge.y + dy); }

    // ---------------------------------------------------------------- agua: pantalla de fluido en píxeles
    // Las partículas se reparten en bandas por profundidad (y de pantalla de su baldosa en el suelo). Cada banda tiene su lienzo:
    // se "salpican" las partículas en un búfer de grosor (uno por tipo), se suaviza, se umbraliza y se colorea por grosor
    // (absorción) con una paleta de 7 tonos. Los Sprites de las bandas comparten raíz con las copias de los muebles.
    const bands = [];
    const bandInfos = [];                              // cajas de las bandas con líquido real (para elegir las copias)
    let kw = [new Float32Array(0), new Float32Array(0), new Float32Array(0), new Float32Array(0)], kOut = new Uint8Array(0), kTrace = new Uint8Array(0), kPrev = new Uint8Array(0), kPrevKey = '', denT = new Float32Array(0), denF = new Float32Array(0), blurTmp = new Float32Array(0);
    let kxA = null, kyA = null, kkA = null;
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
      if (!b.sprite) { b.sprite = new Sprite(b.tex); b.sprite.eventMode = 'none'; (rtMode ? waterScene : root).addChild(b.sprite); }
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
    function ensureKW(len) {
      if (kw[0].length >= len) return;
      const n = Math.ceil(len * 1.25);
      kw = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    }
    function ensureKO(len) {
      if (kOut.length >= len) return;
      const n = Math.ceil(len * 1.25);
      kOut = new Uint8Array(n); kTrace = new Uint8Array(n); kPrev = new Uint8Array(n); kPrevKey = '';
    }
    function ensureDen(len) {
      if (denT.length >= len) return;
      const n = Math.ceil(len * 1.25);
      denT = new Float32Array(n); denF = new Float32Array(n);
    }

    const RP = { bin: 0, splat: 0, blur: 0, kind: 0, shade: 0, upload: 0, erasers: 0, rt: 0 };      // ms del último dibujo
    const RPavg = { bin: 0, splat: 0, blur: 0, kind: 0, shade: 0, upload: 0, erasers: 0, rt: 0 };   // medias móviles
    const SPavg = { hash: 0, nbr: 0, solve: 0, col: 0, visc: 0 };
    const uploadsStat = { bands: 0, dirty: 0, clean: 0 };                                               // bandas con líquido / repintadas / intactas (último dibujo)

    // Núcleos de splat precalculados (con el desenfoque dentro) y tablas de color por grosor: sin sqrt, exp ni redondeos por píxel.
    const kernels = new Map();
    const kernelFor = (r, blur) => { const key = `${r.toFixed(3)}|${blur ? 1 : 0}`; let k = kernels.get(key); if (!k) { k = P.makeKernel(r, blur); kernels.set(key, k); if (kernels.size > 12) kernels.delete(kernels.keys().next().value); } return k; };
    const TQN = P.TQN;                                                                                   // grosor en pasos de 1/16 (hasta 64)
    const shadeLUT = TYPES.map((T) => P.shadeTable(T.shades, P.RENDER.THIN));
    let bandSig = new Int32Array(2), sigAllPrev = 0, fieldKey = '', fieldOk = false;
    let rowMin = new Int32Array(0), rowMax = new Int32Array(0);                                          // extensión del líquido por fila (solo se sombrea lo que hay)

    function renderParticles(now, q, doBlur) {
      const tA = performance.now(); let tm = tA; const lap = (k) => { const t = performance.now(); RP[k] += t - tm; tm = t; };
      for (const k in RP) RP[k] = 0;
      const n = wt.n, W = map.width, s = geo.s, ox = geo.ox, oy = geo.oy;
      const Xs = P.TW * s, Ys = P.TH * s, Zs = geo.zk * s;
      const rpx = Math.max(4, Math.round(P.RENDER.SPLAT_R * Xs * 1.4142)), rq = rpx / q;
      const { T0, THIN } = P.RENDER;
      const px = wt.px, py = wt.py, pz = wt.pz, nbc = wt.nbc, kindA = wt.kind, spdIn = wt.spd;
      const nbMax = bandN;
      if (bandSig.length < nbMax + 1) bandSig = new Int32Array(nbMax + 1);
      bandSig.fill(0, 0, nbMax);
      bandCnt.fill(0);
      const kc = [0, 0, 0, 0];
      let kx0 = Infinity, ky0 = Infinity, kx1 = -Infinity, ky1 = -Infinity, sigAll = 0;
      for (let i = 0; i < n; i++) {
        const x = px[i], y = py[i], z = pz[i];
        const tile = Math.floor(y) * W + Math.floor(x);
        const fh = floorH[tile] >= 0 ? floorH[tile] : 0, tp = wt.top[tile];
        const onTop = tp > fh + 0.05 && z >= tp - 0.12;
        const sx = ox + (x - y) * Xs, sy = oy + (x + y) * Ys - z * Zs;
        sxA[i] = sx; syA[i] = sy;
        spdA[i] = spdIn[i]; airA[i] = z - tp;
        const b = P.bandIndex(P.particleU(x, y, fh, onTop), bandU0, P.BAND_U, bandA[i], nbMax);
        bandA[i] = b; bandCnt[b + 1]++;
        // firma de la banda: posiciones a 0,5 px y tipo; si no cambia, la banda no se vuelve a pintar
        const hsh = Math.imul((sx * 2 + 0.5) | 0, 73856093) ^ Math.imul((sy * 2 + 0.5) | 0, 19349663) ^ Math.imul(kindA[i] + 1, 83492791);
        bandSig[b] = (bandSig[b] + hsh) | 0; sigAll = (sigAll + hsh) | 0;
        if (!P.isSpray(nbc[i], spdA[i], airA[i])) {
          kc[kindA[i]]++;
          if (sx < kx0) kx0 = sx; if (sx > kx1) kx1 = sx; if (sy < ky0) ky0 = sy; if (sy > ky1) ky1 = sy;
        }
      }
      for (let b = 0; b < nbMax; b++) bandCnt[b + 1] += bandCnt[b];
      for (let b = 0; b < nbMax; b++) bandCur[b] = bandCnt[b];
      for (let i = 0; i < n; i++) sortA[bandCur[bandA[i]]++] = i;
      lap('bin');
      bandInfos.length = 0;
      let used = 0, nDirty = 0;

      // Tipo de fluido por píxel: un campo GLOBAL (todas las bandas juntas), no el de cada banda; por concentración relativa.
      let mixed = (kc[0] > 0) + (kc[1] > 0) + (kc[2] > 0) + (kc[3] > 0) > 1;
      let only = 0; for (let k = 1; k < 4; k++) if (kc[k] > kc[only]) only = k;
      let Kx0 = 0, Ky0 = 0, bwK = 0, bhK = 0, fieldChanged = false;
      if (mixed) {
        Kx0 = Math.floor((kx0 - rpx - 1) / 32) * 32 - 64; Ky0 = Math.floor((ky0 - rpx - 1) / 16) * 16 - 32;
        const Kx1 = Math.ceil((kx1 + rpx + 1) / 32) * 32 + 64, Ky1 = Math.ceil((ky1 + rpx + 1) / 16) * 16 + 32;
        bwK = (Kx1 - Kx0) / q; bhK = (Ky1 - Ky0) / q;
        if (bwK * bhK > 3000000) mixed = false;
        else {
          const kkey = `${Kx0},${Ky0},${bwK},${bhK},${q},${doBlur ? 1 : 0}`;
          if (!fieldOk || kkey !== fieldKey || sigAll !== sigAllPrev) {              // el campo solo se rehace si algo ha cambiado
            fieldChanged = true;
            ensureKW(bwK * bhK); if (blurTmp.length < bwK) blurTmp = new Float32Array(bwK + 64);
            let m = 0;
            for (let i = 0; i < n; i++) {
              if (P.isSpray(nbc[i], spdA[i], airA[i])) continue;
              kxA[m] = (sxA[i] - Kx0) / q; kyA[m] = (syA[i] - Ky0) / q; kkA[m] = kindA[i]; m++;
            }
            P.kindField(kxA, kyA, kkA, m, bwK, bhK, rq * 1.15, kw, false, blurTmp, kernelFor(rq * 1.15, doBlur));
            const len = bwK * bhK, norms = P.kindNorms(kw, kxA, kyA, kkA, m, bwK, bhK);
            ensureKO(len);
            P.composeKinds(kw, len, norms, kPrevKey === kkey ? kPrev : null, kOut, kTrace);
            kPrev.set(kOut.subarray(0, len)); kPrevKey = kkey; fieldKey = kkey; fieldOk = true;
          }
        }
      }
      sigAllPrev = sigAll;
      lap('kind');
      const tick = Math.floor(now / 130), ph = tick * 2, kern = kernelFor(rq, doBlur), kernF = kernelFor(rq * 0.8, false);

      for (let b = 0; b < nbMax; b++) {
        const bd = bands[b] ?? (bands[b] = makeBand());
        const a = bandCnt[b], e = bandCnt[b + 1];
        if (a === e) {                                  // vacía: el Sprite sigue vivo, solo se oculta
          if (!bd.empty) { bd.empty = true; bd.box = null; bd.prev = null; bd.sig = null; if (bd.sprite) bd.sprite.visible = false; }
          continue;
        }
        const key = P.bandKeyY(geo, bandU0, b);
        // ¿Hace falta repintar la banda? No si sus partículas siguen donde estaban (a 0,5 px), nada global ha cambiado y ya ha
        // convergido el suavizado temporal; solo el agua profunda (que ondula) sigue al ritmo de la animación.
        const sig = bandSig[b];
        const changed = bd.sig !== sig || bd.cnt !== e - a || bd.q !== q || bd.blur !== doBlur;
        if (changed) bd.settle = 5;
        const dirty = changed || bd.settle > 0 || (mixed && fieldChanged) || (bd.deep && bd.tick !== tick) || bd.empty || !bd.info || !bd.sprite;
        bd.sig = sig; bd.cnt = e - a; bd.q = q; bd.blur = doBlur;
        if (!dirty) { bd.key = key; bandInfos.push(bd.info); used++; bd.sprite.visible = true; continue; }
        if (!changed && bd.settle > 0) bd.settle--;       // cada repintado sin cambios acerca el suavizado temporal a su valor final
        nDirty++;
        // Caja de la banda: ajustada a las partículas, redondeada a 32×16 px y que solo crece mientras la banda está activa
        // (así el búfer, el patrón de tramado y el suavizado temporal no cambian de un fotograma a otro).
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let k = a; k < e; k++) {
          const i = sortA[k], r = P.isSpray(nbc[i], spdA[i], airA[i]) ? 2 : rpx + 1;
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
        if (len > 2500000) { bd.empty = true; bd.info = null; if (bd.sprite) bd.sprite.visible = false; continue; }
        bd.empty = false; bd.bx = x0; bd.by = y0; used++;
        bd.key = key;
        const colW = 64, cols = new Uint8Array(Math.ceil(w / colW) + 1);
        bd.info = { x: x0, y: y0, width: w, height: hh, key, colW, cols };
        bandInfos.push(bd.info);
        ensureDen(len);
        denT.fill(0, 0, len);
        if (rowMin.length < bh) { rowMin = new Int32Array(bh + 64); rowMax = new Int32Array(bh + 64); }
        rowMin.fill(bw, 0, bh); rowMax.fill(-1, 0, bh);
        let anyFoam = false;
        const sprayList = [];
        for (let k = a; k < e; k++) {
          const i = sortA[k];
          if (P.isSpray(nbc[i], spdA[i], airA[i])) { sprayList.push(i); continue; }
          const cx = (sxA[i] - x0) / q, cy = (syA[i] - y0) / q;
          P.splatK(denT, bw, bh, cx, cy, kern, 1, rowMin, rowMax);
          for (let c = Math.max(0, Math.floor((sxA[i] - x0 - rpx) / colW)), c1 = Math.min(cols.length - 1, Math.floor((sxA[i] - x0 + rpx) / colW)); c <= c1; c++) cols[c] = 1;
          const fw = P.foamWeight(spdA[i], nbc[i], airA[i]);
          if (fw > 0) { if (!anyFoam) { denF.fill(0, 0, len); anyFoam = true; } P.splatK(denF, bw, bh, cx, cy, kernF, fw); }
        }
        lap('splat');
        const tot = denT;                                 // el desenfoque ya va dentro del núcleo
        // Suavizado temporal por banda y píxel: 60 % del fotograma actual, 40 % del anterior (solo si la caja no ha cambiado).
        const pkey = `${x0},${y0},${bw},${bh},${q}`;
        if (bd.prev && bd.pkey === pkey) { const pv = bd.prev; for (let p = 0; p < len; p++) { const v = tot[p] * 0.6 + pv[p] * 0.4; tot[p] = v; pv[p] = v; } }
        else { if (!bd.prev || bd.prev.length < len) bd.prev = new Float32Array(len); bd.prev.set(tot.subarray(0, len)); bd.pkey = pkey; }
        // el suavizado temporal arrastra un 40 % de lo anterior: se unen las extensiones del fotograma previo
        if (bd.rowKey === pkey && bd.rowMin) { for (let y = 0; y < bh; y++) { if (bd.rowMin[y] < rowMin[y]) rowMin[y] = bd.rowMin[y]; if (bd.rowMax[y] > rowMax[y]) rowMax[y] = bd.rowMax[y]; } }
        if (!bd.rowMin || bd.rowMin.length < bh) { bd.rowMin = new Int32Array(bh); bd.rowMax = new Int32Array(bh); }
        bd.rowMin.set(rowMin.subarray(0, bh)); bd.rowMax.set(rowMax.subarray(0, bh)); bd.rowKey = pkey;
        lap('blur');

        ensureBand(bd, w, hh);
        const u32 = bd.u32, stride = bd.cw, ch = bd.ch;
        u32.fill(0);
        const kOffX = (x0 - Kx0) / q, kOffY = (y0 - Ky0) / q;
        const bx0 = x0 / q, by0 = y0 / q;                 // para el tramado anclado a la pantalla (no al búfer)
        let deep = false;
        for (let y = 0; y < bh; y++) {
          const row = y * bw, gy = y0 + y * q;
          const xa = rowMin[y] > 0 ? rowMin[y] : 0, xb = rowMax[y] < bw ? rowMax[y] : bw;       // fila sin líquido: nada que sombrear
          for (let x = xa; x < xb; x++) {
            const t = tot[row + x], ba = BAYER[((bx0 + x) & 3) | (((by0 + y) & 3) << 2)];
            if (t < T0 + ba * 0.02) continue;
            const gx = x0 + x * q;
            let kd = only, tk = 255;
            if (mixed) { const kx = kOffX + x, ky = kOffY + y; if (kx >= 0 && kx < bwK && ky >= 0 && ky < bhK) { const ki = ky * bwK + kx; if (kOut[ki] !== 255) kd = kOut[ki]; tk = kTrace[ki]; } }
            const T = TYPES[kd];
            const ta = y > 0 ? tot[row - bw + x] : 0, surface = ta < t * 0.5;
            const tq = t >= 63.9 ? TQN - 1 : (t * 16) | 0;
            let rip = 1;
            if (t > 8) { deep = true; const wv = SIN[(gx * 3 + gy * 5 + ph) & 63]; rip = wv < 5 ? 0 : wv > 10 ? 2 : 1; }
            let c = shadeLUT[kd][((surface ? 3 : 0) + rip) * TQN + tq];
            if (t >= THIN) {
              if (ta < T0 && t > 2.5) c = T.rim;
              else if (surface && t > 6 && ((gx * 13 + gy * 7) & 63) < 2) c = T.spec;   // destellos escasos y fijos, solo en agua gruesa
            }
            if (tk !== 255 && tk !== kd) c = (((c >>> 1) & 0x7f7f7f7f) + ((TYPES[tk].shades[4] >>> 1) & 0x7f7f7f7f)) >>> 0;   // rastro del otro fluido al 50 %
            if (anyFoam && denF[row + x] > 0.5 + ba * 0.03) c = T.foam;
            if (q === 1) u32[y * stride + x] = c;
            else for (let dy = 0; dy < q; dy++) for (let dx = 0; dx < q; dx++) { const yy = y * q + dy, xx = x * q + dx; if (yy < ch && xx < stride) u32[yy * stride + xx] = c; }
          }
        }
        bd.deep = deep; bd.tick = tick;
        lap('shade');
        for (const i of sprayList) {                        // gotas sueltas: un píxel brillante
          const xx = Math.round(sxA[i] - x0), yy = Math.round(syA[i] - y0), T = TYPES[kindA[i]];
          for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) { const px2 = xx + dx, py2 = yy + dy; if (px2 >= 0 && py2 >= 0 && px2 < stride && py2 < ch) u32[py2 * stride + px2] = T.foam; }
        }
        bd.c2.putImageData(bd.img, 0, 0);               // el lienzo se rellena entero antes de subirlo: nunca se sube uno a medias
        bd.tex.source.update();
        lap('upload');
        bd.sprite.visible = true;
        bd.sprite.zIndex = P.bandZ(key, b);              // clave única y estable; el objeto gana los empates (margen de seguridad)
      }
      uploadsStat.bands = used; uploadsStat.dirty = nDirty; uploadsStat.clean = used - nDirty;
      bandCount = used;
      rendered = true;
    }

    // ---------------------------------------------------------------- oclusión por borrado (nunca se tocan los sprites del cliente)
    // El agua se dibuja en una escena aparte (`waterScene`, fuera del escenario) que se renderiza a una textura. Entre las bandas
    // de agua, por orden de profundidad, van "borradores": un Sprite por cada pieza de los objetos de sala que tapan el agua, con la
    // textura, la transformación y el alpha que tiene el original en ESTE fotograma y blendMode 'erase'. Lo que va delante de un
    // mueble se dibuja después del borrador y lo cubre; lo que va detrás queda borrado donde el mueble es opaco. Los originales no
    // se ocultan, no se mueven y no se copian a pantalla: no hay nada que pueda saltar, ni dibujarse dos veces.
    const eraserPool = [];             // por posición (no por identidad: el cliente recicla sus objetos)
    let erasersUsed = 0, tmpWorld = null, sceneErr = 0, rtW = 0, rtH = 0;
    const MAT = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

    /** Transformación global al día (la de este fotograma), no la del anterior. Solo lee. */
    function glob(p, out) {
      if (typeof p.getGlobalTransform === 'function') {
        try { const m = p.getGlobalTransform(out, false); if (m && Number.isFinite(m.a)) return m; } catch { /* usa worldTransform */ }
      }
      return p.worldTransform;
    }

    function setEraser(c, m) {
      if (typeof c.setFromMatrix === 'function') { tmpMat.a = m.a; tmpMat.b = m.b; tmpMat.c = m.c; tmpMat.d = m.d; tmpMat.tx = m.tx; tmpMat.ty = m.ty; c.setFromMatrix(tmpMat); return; }
      const sx = Math.hypot(m.a, m.b) || 1e-6, det = m.a * m.d - m.b * m.c;
      c.position.set(m.tx, m.ty); c.rotation = Math.atan2(m.b, m.a); c.scale.set(sx, det / sx);
    }

    /** Reconstruye los borradores. La agrupación por objeto solo se rehace si cambia la firma de la escena (piezas, texturas,
     *  posiciones); cada fotograma solo se filtra por el agua actual y se actualizan texturas, alpha y transformaciones. */
    let ersSig = null, ersGroups = null, ersSigs = 0;
    const texIds = new WeakMap(); let texNext = 1;
    const texId = (t) => { if (!t || typeof t !== 'object') return 0; let v = texIds.get(t); if (!v) { v = texNext++; texIds.set(t, v); } return v; };
    const idHashes = new Map();
    const idHash = (id) => { let v = idHashes.get(id); if (v === undefined) { v = 5381; const str = String(id); for (let i = 0; i < str.length; i++) v = (Math.imul(v, 33) + str.charCodeAt(i)) | 0; idHashes.set(id, v); if (idHashes.size > 4000) idHashes.clear(); } return v; };
    function buildErasers() {
      if (!tmpWorld) tmpWorld = new (tmpMat.constructor)();
      const sprites = room.sprites(), pieces = [], live = [];
      for (const sp of sprites) {
        const p = sp.pixi;
        if (!p || p.destroyed || p.visible === false || !p.texture || !p.anchor) continue;
        const wtf = p.worldTransform;
        pieces.push({ id: sp.identifier, tex: p.texture, tx: wtf.tx, ty: wtf.ty, a: wtf.a, d: wtf.d });
        live.push(sp);
      }
      const sig = P.sceneSignature(pieces, texId, idHash);
      if (ersGroups === null || sig !== ersSig) {
        ersSig = sig; ersSigs++;
        const items = live.map((sp) => ({ id: sp.identifier, tag: sp.tag, bounds: sp.bounds, pixi: sp.pixi }));
        ersGroups = P.groupByObject(items);
      }
      let n = 0, rank = 0;
      for (const o of P.selectErasers(ersGroups, bandInfos, geo, MAX_CLONES)) {
        for (const it of o.items) {
          const p = it.pixi, wa = p.groupAlpha ?? p.worldAlpha ?? p.alpha;
          if (!(wa > 0)) continue;
          let c = eraserPool[n];
          if (!c) { c = new Sprite(p.texture); c.eventMode = 'none'; c.blendMode = 'erase'; eraserPool[n] = c; waterScene.addChild(c); }
          n++;
          if (c.texture !== p.texture) c.texture = p.texture;
          c.anchor.set(p.anchor.x, p.anchor.y);
          c.alpha = wa;
          setEraser(c, glob(p, tmpWorld));
          c.zIndex = P.eraserZ(o.key, rank++);
          c.visible = true;
        }
      }
      for (let i = n; i < eraserPool.length; i++) eraserPool[i].visible = false;
      erasersUsed = n;
    }

    /** Renderiza la escena de agua (bandas + borradores) a la textura y la coloca en la capa de la sala. */
    function renderScene(p0, ls) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const b of bandInfos) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.width); y1 = Math.max(y1, b.y + b.height); }
      const w = Math.min(4096, Math.ceil(x1 - x0)), hh = Math.min(4096, Math.ceil(y1 - y0));
      if (!(w > 0 && hh > 0)) { outSprite.visible = false; return; }
      // source.resize() no cambia el marco de la textura (se quedaba en 4×4 y el agua salía diminuta en una esquina):
      // se crea una textura nueva del tamaño necesario, con margen para no recrearla en cada fotograma.
      if (w > rtW || hh > rtH) {
        const W = Math.min(4096, Math.ceil(Math.max(w, rtW) / 64) * 64 + 64), H = Math.min(4096, Math.ceil(Math.max(hh, rtH) / 64) * 64 + 64);
        const g = new (target.classes(true).graphics)(); g.rect(0, 0, W, H).fill({ color: 0, alpha: 0 });
        const nt = target.renderer.generateTexture(g); g.destroy();
        try { nt.source.scaleMode = 'nearest'; } catch { /* sin modo de escala */ }
        const old = rt; rt = nt; outSprite.texture = rt; old?.destroy(true);
        rtW = W; rtH = H;
      }
      waterScene.position.set(-x0, -y0);
      for (const b of bands) if (b.sprite && b.sprite.visible) { b.sprite.position.set(b.bx, b.by); b.sprite.scale.set(1); }
      const te0 = performance.now();
      buildErasers();
      const te1 = performance.now();
      target.renderer.render({ container: waterScene, target: rt, clear: true });
      RPavg.erasers = RPavg.erasers * 0.9 + (te1 - te0) * 0.1; RPavg.rt = RPavg.rt * 0.9 + (performance.now() - te1) * 0.1;
      outSprite.visible = true;
      outSprite.scale.set(ls);
      outSprite.position.set(Math.round(p0.x + x0 * ls), Math.round(p0.y + y0 * ls));
    }
    /** Sin render a textura (API no disponible o error): las bandas se pintan directamente en la capa, sin oclusión. */
    function fallbackDirect() {
      rtMode = false;
      for (const b of bands) if (b.sprite) { b.sprite.parent?.removeChild(b.sprite); root.addChild(b.sprite); }
      for (const c of eraserPool) c.visible = false;
      if (outSprite) outSprite.visible = false;
    }

    ctx.onCleanup(() => {
      wt?.dispose();                                                  // termina el Worker y libera la URL del Blob
      // Solo se destruye lo nuestro: no se ha escrito nada en ningún sprite del cliente, así que no hay nada que restaurar.
      for (const c of eraserPool) c.destroy();
      eraserPool.length = 0;
      disposeBands();
      outSprite?.destroy(); rt?.destroy(true); waterScene?.destroy();
      grip?.destroy(); grip = null; gripStart = null;
      for (const g of [gripG, root, gridG, hoverG, fxG, steamG]) { if (g && !g.destroyed) { g.parent?.removeChild(g); g.destroy(); } }
      gripG = root = gridG = hoverG = fxG = steamG = outSprite = rt = waterScene = null;
    });

    // ---------------------------------------------------------------- rejilla, marcas y cursor (Graphics planos de depuración)
    let view = { ox: 0, oy: 0, s: 1, p0x: 0, p0y: 0, ls: 1 };
    function diamond(g, cx, ty, Ws, Hs) { g.moveTo(cx, ty).lineTo(cx + Ws, ty + Hs).lineTo(cx, ty + 2 * Hs).lineTo(cx - Ws, ty + Hs).closePath(); }

    // Asa de la rejilla: un vértice real de la rejilla (esquina del fondo, o la más cercana a la vista si esa queda fuera de pantalla).
    // Solo se ve con «Ver rejilla»: sin rejilla no hay nada con lo que juzgar el ajuste. Un juego de ventana encima podría quedar
    // bajo la pulsación; se acepta (el asa es pequeña y está al fondo).
    let gripKey = '', gripT = null;
    function drawGrip(layer) {
      if (!gripG || gripG.destroyed) return;
      const show = !!(grip && cfg.grid && geo && wt);
      gripG.visible = show;
      if (!show) { gripKey = ''; return; }
      const { ox, oy, s, ls } = view, Ws = P.TW * s, Hs = P.TH * s, Zs = geo.zk * s;
      const vertex = (x, y) => ({ x: ox + (x - y) * Ws, y: oy + (x + y) * Hs - wt.top[y * wt.W + x] * Zs });
      if (!grip.dragging || !gripT) {        // durante el arrastre la baldosa se congela: el asa sigue bajo el puntero
        let box = null;
        const sc = target.renderer?.screen;
        if (sc && layer) { const a = layer.toLocal({ x: 0, y: 0 }), b = layer.toLocal({ x: sc.width, y: sc.height }); box = { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) }; }
        gripT = P.gripTile(wt.W, wt.H, (x, y) => wt.floor[y * wt.W + x] >= 0, vertex, box, 16 * ls);
      }
      if (!gripT) { gripG.visible = false; gripKey = ''; return; }
      const v = vertex(gripT.x, gripT.y), act = grip.active;
      const key = `${v.x.toFixed(1)},${v.y.toFixed(1)},${ls.toFixed(4)},${gripT.x},${gripT.y},${act}`;
      if (key === gripKey) return;
      gripKey = key;
      const k = ls;
      gripG.clear();
      gripG.circle(v.x, v.y, 9 * k).fill({ color: 0x0d1240, alpha: 1 });
      gripG.circle(v.x, v.y, 7 * k).fill({ color: 0xff2bd6, alpha: 1 });
      gripG.moveTo(v.x - 4 * k, v.y).lineTo(v.x + 4 * k, v.y).moveTo(v.x, v.y - 4 * k).lineTo(v.x, v.y + 4 * k).stroke({ width: 1.5 * k, color: 0xffffff, alpha: 1 });
      if (act) gripG.circle(v.x, v.y, 12 * k).stroke({ width: 1.5 * k, color: 0xffffff, alpha: 1 });
    }

    function drawGrid() {
      gridG.clear();
      if (!wt) return;
      const { ox, oy, s } = view, Ws = P.TW * s, Hs = P.TH * s, Zs = geo.zk * s;
      if (cfg.grid) {
        // dos pasadas (contorno oscuro y línea magenta) para que se vea sobre suelos blancos y oscuros
        for (const [w, color, alpha] of [[3, 0x0d1240, 0.55], [1, 0xff2bd6, 1]]) {
          for (let y = 0; y < wt.H; y++) for (let x = 0; x < wt.W; x++) {
            const t = wt.floor[y * wt.W + x];
            if (!(t >= 0)) continue;
            diamond(gridG, ox + (x - y) * Ws, oy + (x + y) * Hs - wt.top[y * wt.W + x] * Zs, Ws, Hs);
          }
          gridG.stroke({ width: w, color, alpha });
        }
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
      if (!idMode || idMode === 'pos') return;      // sin una relación fiable id <-> avatar no se sabe quién se ha ido
      for (const [idx, a] of avatars) {
        if (avObject(idx, a)) { a.miss = 0; continue; }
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
    let steppedWin = false, renderedWin = false, lowRuns = 0;
    /** Vuelve a los valores de partida: tope, iteraciones, resolución y la historia de costes. */
    function resetAdaptive() {
      const d = P.adaptInit();
      if (wt) { wt.cap = Number(ctx.storage.get('tope', d.cap)) || d.cap; wt.iters = d.iters; wt.stepMs = 0; }
      quality = d.quality; lowRuns = 0; stepCost = 0; renderCost = 0; renderSkip = 0; steppedWin = renderedWin = false;
    }
    const adaptOn = ctx.storage.get('adaptativo', true) !== false;          // desactivable solo para medir (banco de pruebas)
    function adapt(now) {
      lastAdapt = now;
      if (!adaptOn) return;
      // sin simulación o sin dibujo en la ventana, esos costes ya no dicen nada: se olvidan poco a poco
      if (!steppedWin || !wt.n) stepCost *= 0.5;
      if (!renderedWin || !wt.n) renderCost *= 0.5;
      steppedWin = renderedWin = false;
      // en un Worker la simulación no bloquea el hilo principal: solo cuenta si no llega a 30 Hz (un paso de más de ~24 ms)
      const simCost = wt.mode === 'worker' ? (stepCost > 24 ? stepCost : 0) : stepCost;
      const r = P.adaptStep({ cap: wt.cap, iters: wt.iters, quality, low: lowRuns }, simCost + renderCost, renderCost, simCost);
      wt.cap = r.cap; wt.iters = r.iters; quality = r.quality; lowRuns = r.low;
    }

    function frameCb() {
      const now = performance.now();
      const dtReal = Math.min(0.1, (now - lastT) / 1000);
      lastT = now;
      if (!map || !wt) { if (gripG && !gripG.destroyed) gripG.visible = false; status(now); return; }
      const layer = room._pixiLayer();
      if (!layer || !ensureGraphics(layer)) { status(now); return; }
      let geoChanged = calibrate(now);
      if (!geo) { root.visible = false; if (gripG) gripG.visible = false; gridG.clear(); hoverG.clear(); fxG.clear(); status(now); return; }

      const p0 = layer.toLocal({ x: 0, y: 0 }), p1 = layer.toLocal({ x: 1, y: 0 });
      const ls = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
      const lo = layer.toLocal({ x: geo.ox, y: geo.oy });
      view = { ox: lo.x, oy: lo.y, s: geo.s * ls, p0x: p0.x, p0y: p0.y, ls };
      const lk = `${view.ox.toFixed(2)},${view.oy.toFixed(2)},${view.s.toFixed(4)}`;
      if (lk !== lastLayerKey) { lastLayerKey = lk; geoChanged = true; }
      if (now - purgeAt > 2000) purgeAvatars(now);

      if (dragging && cfg.mode === 'verter' && pourTile && !cfg.paused) pourAt(pourTile, dtReal);
      if (!cfg.paused) updateAvatars(now);

      // Simulación: en un Worker (a 30 Hz, con su propio reloj) o en el hilo principal. Aquí solo se recoge la última instantánea,
      // interpolada en el tiempo, o se da el paso fijo si es el camino de reserva.
      if (wt.failed && wt.mode === 'worker') toLocal(wt.failed);
      wt.setPaused(cfg.paused);
      const stepped = wt.update(now, dtReal);
      if (wt.stepMs) stepCost = wt.stepMs;
      if (stepped) { steppedWin = true; for (const kk in SPavg) SPavg[kk] = SPavg[kk] * 0.9 + wt.last[kk] * 0.1; }
      if (now - lastAdapt > 1500) adapt(now);

      const has = wt.n > 0;
      const idleTick = has && now - lastRender > 200;                       // en reposo: brillo lento a 5 fps
      let need = stepped || geoChanged || terrainDirty || idleTick || (has && !rendered);
      if (need && renderCost > 9 && stepped && !geoChanged && !terrainDirty && (renderSkip ^= 1)) need = false;
      if (need) {
        if (has) { const t0 = performance.now(); renderParticles(now, quality, quality === 1 && renderCost < 6); renderCost = renderCost * 0.8 + (performance.now() - t0) * 0.2; lastRender = now; renderedWin = true; for (const k of ['bin', 'splat', 'blur', 'kind', 'shade', 'upload']) RPavg[k] = RPavg[k] * 0.8 + RP[k] * 0.2; }
        else if (rendered) { for (const b of bands) if (b.sprite) b.sprite.visible = false; rendered = false; bandInfos.length = 0; }
      }
      root.visible = true;                                   // la raíz también lleva la rejilla y el cursor; las bandas vacías ya van ocultas
      if (has && rtMode && bandInfos.length) {
        try { renderScene(p0, ls); } catch (err) { if (!sceneErr++) ctx.log('error al renderizar el agua a textura; se pinta sin oclusión', err); fallbackDirect(); }
      }
      if (!rtMode) {
        for (const b of bands) if (b.sprite && b.sprite.visible) { b.sprite.scale.set(ls); b.sprite.position.set(Math.round(p0.x + b.bx * ls), Math.round(p0.y + b.by * ls)); }
      } else if (!has || !bandInfos.length) { if (outSprite) outSprite.visible = false; }

      if (geoChanged || terrainDirty || gridDirty) { drawGrid(); gridDirty = false; hoverDirty = true; }
      drawGrip(layer);
      terrainDirty = false;
      const hk = shift && hoverTile ? `${hoverTile.x},${hoverTile.y},${cfg.mode},${cfg.type}` : '';
      if (hoverDirty || hk !== hoverKey || geoChanged) { hoverKey = hk; hoverDirty = false; drawHover(); }
      if (cfg.dots) { drawDots(); dotsShown = true; } else if (dotsShown) { fxG.clear(); dotsShown = false; }
      drawSteam();
      status(now);
    }
    let dotsShown = false, steamShown = false;
    /** Vapor de la reacción lava + agua: píxeles blancos que suben y se apagan. */
    function drawSteam() {
      const st = wt.steam;
      if (!st.n) { if (steamShown) { steamG.clear(); steamShown = false; } return; }
      steamG.clear(); steamShown = true;
      const { ox, oy, s } = view, Xs = P.TW * s, Ys = P.TH * s, Zs = geo.zk * s;
      for (let k = 0; k < st.n; k++) {
        steamG.rect(Math.round(ox + (st.x[k] - st.y[k]) * Xs), Math.round(oy + (st.x[k] + st.y[k]) * Ys - st.z[k] * Zs), 2, 2).fill({ color: 0xf2f8ff, alpha: Math.min(0.9, st.life[k] * 1.2) });
      }
    }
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

    let shiftByPointer = false;
    function onPointer(e) {
      if (grip && grip.dragging) return;                 // el asa tiene el gesto
      if (P.shiftRelease(e, shiftByPointer, dragging || swallowClick)) { shiftByPointer = false; setShift(false); }
      if (e.type === 'pointermove') {
        if (e.target === target.canvas || dragging) hoverTile = pickAt(e);
        if (dragging) { stop(e); applyTool(pickAt(e), false); }
        return;
      }
      if (e.type === 'pointerdown') {
        swallowClick = false;
        if (!shift || e.button !== 0 || e.target !== target.canvas) { sync(); return; }
        if (grip && grip.hits(e.clientX, e.clientY)) { sync(); return; }     // sin stop: la pulsación es del asa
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
    const onKey = (e) => { if (e.key === 'Shift') { shiftByPointer = false; setShift(e.type === 'keydown'); } };
    // Un pointerdown con shiftKey arma la herramienta aunque el keydown de Mayús no haya llegado (entrada enfocada, automatización).
    const onArm = (e) => {
      if (listening || !P.pointerArm(e, e.target === target.canvas)) return;
      if (grip && grip.hits(e.clientX, e.clientY)) return;
      shiftByPointer = !shift; setShift(true); onPointer(e);
    };
    win.addEventListener('pointerdown', onArm, true);
    const onBlur = () => setShift(false);
    win.addEventListener('keydown', onKey, true);
    win.addEventListener('keyup', onKey, true);
    win.addEventListener('blur', onBlur);
    ctx.onCleanup(() => {
      win.removeEventListener('keydown', onKey, true);
      win.removeEventListener('keyup', onKey, true);
      win.removeEventListener('pointerdown', onArm, true);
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
    const typeBtns = TYPES.slice(0, POURABLE).map((t, i) => h('button', { class: 'fl-tab', type: 'button', 'aria-pressed': String(cfg.type === i), onclick: () => setType(i) },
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
    const threadIn = h('input', { type: 'checkbox', id: 'fl-thread', checked: cfg.thread, onchange: () => { cfg.thread = threadIn.checked; ctx.storage.set('hilo', cfg.thread); rebuildSim(); } });
    const pauseBtn = h('button', { class: 'fl-tab', type: 'button', 'aria-pressed': 'false', onclick: () => { cfg.paused = !cfg.paused; pauseBtn.setAttribute('aria-pressed', String(cfg.paused)); } }, 'Pausa');
    const nb = (label, dx, dy, tip) => h('button', { class: 'fl-tab', type: 'button', title: tip, 'aria-label': tip, onclick: () => setNudge(dx, dy) }, label);

    panel.body.append(
      statusEl,
      h('div', { class: 'fl-tabs', style: 'margin-top:8px' }, ...modeBtns, clearBtn),
      h('div', { class: 'fl-tabs', style: 'margin-top:6px' }, ...typeBtns),
      h('div', { style: 'margin-top:8px' }, h('div', { class: 'fl-lab' }, h('span', null, 'Caudal'), flowVal), flowIn),
      h('div', { style: 'margin-top:4px' }, h('div', { class: 'fl-lab' }, h('span', null, 'Viscosidad'), viscVal), viscIn),
      h('div', { class: 'pi-row', style: 'margin-top:8px' }, h('label', { for: 'fl-grid', class: 'pi-muted' }, 'Ver rejilla'), gridIn, pauseBtn),
      h('div', { class: 'pi-row', style: 'margin-top:4px' }, h('label', { for: 'fl-thread', class: 'pi-muted' }, 'Simulación en hilo aparte'), threadIn),
      h('div', { class: 'pi-row', style: 'margin-top:4px' }, h('label', { for: 'fl-dots', class: 'pi-muted' }, 'Ver partículas (depuración)'), dotsIn),
      h('div', { class: 'pi-row', style: 'margin-top:4px' }, h('label', { for: 'fl-solid', class: 'pi-muted' }, 'Furnis sólidos (el agua los rodea y los salta)'), solidIn),
      h('div', { class: 'fl-tabs', style: 'margin-top:8px' }, h('button', { class: 'fl-tab', type: 'button', onclick: () => recalibrate() }, 'Calibrar'),
        ...(canDrag
          ? [h('button', { class: 'fl-tab', type: 'button', title: 'Quitar el ajuste manual', 'aria-label': 'Quitar el ajuste manual', onclick: () => setNudge(0, 0) }, 'Quitar ajuste')]
          : [nb('◀', -1, 0, 'Mover 1 px a la izquierda'), nb('▶', 1, 0, 'Mover 1 px a la derecha'), nb('▲', 0, -1, 'Mover 1 px arriba'), nb('▼', 0, 1, 'Mover 1 px abajo'), nb('0', 0, 0, 'Quitar el ajuste manual')])),
      h('div', { class: 'pi-muted', style: 'font-size:11.5px;margin-top:8px;line-height:1.45' },
        canDrag
          ? 'Mayús + clic (o arrastrar) sobre el suelo usa la herramienta. Con «Ver rejilla», arrastra el punto magenta para encajar la rejilla en el suelo; tras tocarlo, las flechas lo mueven 1 px (Mayús: 10 px) y Esc lo suelta. Fuente y Desagüe: otra vez sobre la misma baldosa la quita. Solo lo ves tú.'
          : 'Mayús + clic (o arrastrar) sobre el suelo usa la herramienta. Fuente y Desagüe: otra vez sobre la misma baldosa la quita. Solo lo ves tú.'),
      diagEl,
    );

    function renderVals() { flowVal.textContent = cfg.flow.toFixed(1); viscVal.textContent = `${Math.round(cfg.visc * 100)}%`; }
    function setMode(id) { cfg.mode = id; modeDefs.forEach(([m], i) => modeBtns[i].setAttribute('aria-pressed', String(m === id))); hoverDirty = true; }
    function setType(i) { cfg.type = i; ctx.storage.set('tipo', i); typeBtns.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); hoverDirty = true; }
    /** Vaciar: fuera todas las partículas, fuentes, desagües y cápsulas de avatares; el tipo de lo que se vierta después no hereda nada. */
    function clearAll() {
      if (wt) { wt.clear(); gridDirty = true; terrainDirty = true; pourAcc = 0; pourTile = null; acc = 0; }
      resetAdaptive();                                          // Vaciar también reinicia la calidad adaptativa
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
        dt = `calibración: ${baseSrc === 'tiles' ? 'baldosas exactas' : baseSrc === 'plano' ? 'caja del plano (aprox.)' : 'avatares (aprox.)'} · zoom ${geo.s.toFixed(2)}`;
        if (Number.isFinite(diag.dOx)) dt += `\ncontraste con avatares (${diag.n}, solo informativo): Δx ${diag.dOx.toFixed(1)} Δy ${diag.dOy.toFixed(1)} px`;
        dt += `\najuste manual ${nudge.x},${nudge.y} px`;
        if (wt) dt += `\npartículas ${wt.n}/${wt.cap} · sim ${stepCost.toFixed(1)} ms (it ${wt.iters}) · dibujo ${renderCost.toFixed(1)} ms · calidad ${quality}× · bandas ${bandCount} · borradores ${erasersUsed}${rtMode ? '' : ' (SIN oclusión: no hay render a textura)'}`;
        dt += `\nsimulación: ${wt.mode === 'worker' ? 'hilo aparte' : simNote || 'hilo principal'}`;
        { const f = (o) => Object.entries(o).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(' · '); dt += `\nsim ms: ${f(SPavg)}\ndibujo ms: ${f(RPavg)}`; }
        dt += `\nsuelo: ${floor && floorH ? 'FloorHeightMap' : 'mapa de apilado (sin FloorHeightMap): ajuste con estimación'}`;
        if (notice) dt += `\n${notice}`;
      }
      dt += `${dt ? '\n' : ''}avatares: ${idMode === 'index' ? 'id del objeto = índice' : idMode === 'uid' ? 'id del objeto = id de usuario' : idMode === 'pos' ? 'emparejados por posición (aproximado)' : 'contraste con avatares DESACTIVADO: no encuentro la relación id/índice (mira la consola)'} · ${avatars.size} seguidos`;
      if (dt !== lastDiagText) { lastDiagText = dt; diagEl.textContent = dt; }
    }

    ctx.log('listo: esperando el mapa de la sala (si no llega, vuelve a entrar en ella).');
  },
};

if (typeof Habbui !== 'undefined' && Habbui.modules) Habbui.modules.register(FLUIDOS_DEF);
if (typeof module !== 'undefined' && module.exports) { module.exports.Pure = Pure; module.exports.makePure = makePure; }
