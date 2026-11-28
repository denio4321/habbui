// Fluidos: agua, lava o limo que fluyen por el suelo de la sala respetando la altura de las baldosas y de los furnis.
// Todo es local: solo lo ves tú. No envía ningún paquete ni cambia nada para los demás.
//
// Se instala desde el menú de Habbui Studio (Alt+H → Instalar módulo → este archivo, o la URL
// https://habbui.deniolabs.dev/modules/fluidos.js).
//
// Uso: Mayús + clic (o arrastrar) sobre el suelo aplica la herramienta elegida del panel.
// El mapa de alturas lo manda el servidor al entrar en la sala: si el panel dice que aún no lo ha visto,
// sal de la sala y vuelve a entrar.
//
// Estructura: la lógica pura (paquetes, simulación, geometría) está en `Pure` y se exporta para las pruebas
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

  /** FloorHeightMap: contiene un string "xxxx\r0000\r…" (filas separadas por \r; 0-9 a-z alturas, x vacío). */
  function detectFloorMap(b) {
    if (!framed(b)) return null;
    const bodyLen = b.length - BODY;
    if (bodyLen < 7) return null;
    const dv = dvOf(b);
    for (let off = 0; off <= 12; off++) {
      if (off + 2 > bodyLen) break;
      const len = dv.getUint16(BODY + off), end = off + 2 + len;
      if (len < 5 || end > bodyLen || bodyLen - end > 8) continue;
      let s = '', ok = true;
      for (let i = 0; i < len; i++) {
        const c = b[BODY + off + 2 + i];
        if (!(c === 13 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122))) { ok = false; break; }
        s += String.fromCharCode(c);
      }
      if (!ok) continue;
      const rows = s.split('\r');
      if (rows[rows.length - 1] === '') rows.pop();
      if (rows.length < 2 || rows.some((r) => r.length === 0)) continue;
      const width = rows[0].length;
      if (rows.some((r) => r.length !== width) || width > MAX_DIM || rows.length > MAX_DIM || width * rows.length < 4) continue;
      const heights = new Float32Array(width * rows.length);
      let open = 0;
      for (let y = 0; y < rows.length; y++) for (let x = 0; x < width; x++) {
        const h = floorCharHeight(rows[y].charCodeAt(x));
        heights[y * width + x] = h < 0 ? NaN : h;
        if (h >= 0) open++;
      }
      if (!open) continue;
      return { width, height: rows.length, heights };
    }
    return null;
  }

  /**
   * UserUpdate: {i n} n × {(i índice)(i x)(i y)(S z)(i cabeza)(i cuerpo)(i ?)(S acciones)}; ocupa el cuerpo entero.
   * Devuelve [{ index, x, y, z, action, moving, posture }].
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
      out.push({ index, x, y, z: parseFloat(zs), action, moving: /(^|\/)mv /.test(action), posture: /(^|\/)(sit|lay) /.test(action) });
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

  /** Baldosa bajo el punto de pantalla, la más cercana al espectador cuyo rombo (a su altura) lo contiene. */
  function pickTile(g, W, H, heightAt, maxH, sx, sy) {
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
        if (!best || tx + ty > best.x + best.y) best = { x: tx, y: ty };
      }
    }
    return best;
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

  // ------------------------------------------------------------------ simulación (tuberías virtuales)
  // Rejilla con un borde cerrado de 1 baldosa para no comprobar límites. Índice: (y + 1) * S + x + 1.
  const KINDS = 3;                           // 0 agua, 1 lava, 2 limo
  const G = 18;                              // "gravedad": baldosas por segundo²
  const SETTLE = 5e-5;                       // cambio de profundidad por subpaso por debajo del cual está quieto
  const SETTLE_STEPS = 24;
  const DRAIN_RATE = 5;                      // volumen por segundo que quita un desagüe

  class Sim {
    constructor(W, H, g = G) {
      this.W = W; this.H = H; this.S = W + 2; this.g = g;
      const N = this.S * (H + 2);
      this.N = N;
      this.ground = new Float32Array(N);
      this.depth = new Float32Array(N);
      this.open = new Uint8Array(N);
      this.kind = new Uint8Array(N);
      this.fl = new Float32Array(N); this.fr = new Float32Array(N);
      this.fu = new Float32Array(N); this.fd = new Float32Array(N);
      this.sources = [];                    // { i, rate, kind }
      this.drains = [];                     // { i }
      this.kRate = [1.3, 5.5, 9];           // amortiguación de los flujos por segundo y tipo
      this.yield = [0, 0.05, 0.09];         // desnivel mínimo para que empiece a fluir (lava y limo se amontonan)
      this.openCount = 0;
      this.total = 0;                       // volumen total tras el último subpaso
      this.capPerTile = 8;                  // las fuentes se paran si hay más volumen medio que esto
      this.quiet = 0;
      this.awake = false;
      this.maxDelta = 0;
      this._damp = new Float64Array(KINDS);
    }
    idx(x, y) { return (y + 1) * this.S + x + 1; }
    inside(x, y) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
    wake() { this.quiet = 0; this.awake = true; }
    levelAt(x, y) { const i = this.idx(x, y); return this.ground[i] + this.depth[i]; }
    depthAt(x, y) { return this.depth[this.idx(x, y)]; }
    volume() { let v = 0; const d = this.depth; for (let i = 0; i < this.N; i++) v += d[i]; return v; }

    /** Altura del suelo (stacking) de una baldosa; NaN o negativo la quita de la sala (su agua va a las vecinas). */
    setGround(x, y, h) {
      if (!this.inside(x, y)) return;
      const i = this.idx(x, y), S = this.S;
      if (!(h >= 0)) {
        if (this.open[i]) {
          const nb = [i - 1, i + 1, i - S, i + S].filter((j) => this.open[j]);
          const d = this.depth[i];
          if (nb.length && d > 0) for (const j of nb) { this.depth[j] += d / nb.length; this.kind[j] = this.kind[i]; }
          this.open[i] = 0; this.openCount--;
          this.depth[i] = 0; this.fl[i] = this.fr[i] = this.fu[i] = this.fd[i] = 0;
        }
        this.ground[i] = 0;
      } else {
        if (!this.open[i]) { this.open[i] = 1; this.openCount++; }
        this.ground[i] = h;
      }
      this.wake();
    }

    addVolume(x, y, v, kind = 0) {
      if (!this.inside(x, y) || !(v > 0)) return 0;
      const i = this.idx(x, y);
      if (!this.open[i]) return 0;
      if (this.depth[i] < 0.02 || v > this.depth[i]) this.kind[i] = kind;
      this.depth[i] += v;
      this.total += v;
      this.wake();
      return v;
    }

    addSource(x, y, rate, kind = 0) {
      if (!this.inside(x, y) || !this.open[this.idx(x, y)]) return false;
      const i = this.idx(x, y);
      this.sources = this.sources.filter((s) => s.i !== i);
      this.sources.push({ i, rate, kind });
      this.wake();
      return true;
    }
    addDrain(x, y) {
      if (!this.inside(x, y) || !this.open[this.idx(x, y)]) return false;
      const i = this.idx(x, y);
      if (!this.drains.some((d) => d.i === i)) this.drains.push({ i });
      this.wake();
      return true;
    }
    removeAt(x, y) {
      const i = this.idx(x, y), n = this.sources.length + this.drains.length;
      this.sources = this.sources.filter((s) => s.i !== i);
      this.drains = this.drains.filter((d) => d.i !== i);
      return this.sources.length + this.drains.length !== n;
    }
    hasSource(x, y) { const i = this.idx(x, y); return this.sources.some((s) => s.i === i); }
    hasDrain(x, y) { const i = this.idx(x, y); return this.drains.some((d) => d.i === i); }

    clear() {
      this.depth.fill(0); this.fl.fill(0); this.fr.fill(0); this.fu.fill(0); this.fd.fill(0);
      this.sources = []; this.drains = [];
      this.total = 0; this.quiet = SETTLE_STEPS; this.awake = false;
    }

    /** Empujón de flujo hacia las 4 vecinas (ondas al caer una gota). Conserva el volumen: solo mueve agua. */
    impulse(x, y, a) {
      if (!this.inside(x, y)) return;
      const i = this.idx(x, y);
      if (!this.open[i] || !(this.depth[i] > 0)) return;
      this.fl[i] += a; this.fr[i] += a; this.fu[i] += a; this.fd[i] += a;
      this.wake();
    }

    /** ¿Hay algo que simular? (agua o fuentes). Sin eso el módulo no gasta CPU. */
    active() { return this.sources.length > 0 || (this.awake && this.total > 1e-7); }

    /** Un subpaso de tiempo dt (segundos). */
    step(dt) {
      const { S, open, ground, depth, kind, fl, fr, fu, fd, N } = this;
      const damp = this._damp;
      for (let k = 0; k < KINDS; k++) damp[k] = Math.exp(-this.kRate[k] * dt);
      const yl = this.yield, gdt = this.g * dt;

      // Fuentes y desagües (los únicos puntos donde cambia el volumen).
      const room = this.total < this.openCount * this.capPerTile;
      if (room) for (const s of this.sources) if (open[s.i]) { depth[s.i] += s.rate * dt; kind[s.i] = s.kind; }
      for (const d of this.drains) if (open[d.i]) depth[d.i] = Math.max(0, depth[d.i] - DRAIN_RATE * dt);

      // 1) Flujos hacia las 4 vecinas: f = max(0, f·amortiguación + g·dt·(nivel_i − nivel_j)); y nunca sacar más agua de la que hay.
      for (let i = S + 1; i < N - S - 1; i++) {
        if (!open[i]) continue;
        const di = depth[i], Li = ground[i] + di, k = kind[i], dm = damp[k], yy = yl[k];
        let a = 0, b = 0, c = 0, d = 0, t;
        if (open[i - 1]) { t = Li - ground[i - 1] - depth[i - 1]; a = fl[i] * dm + gdt * (t > yy ? t - yy : t < 0 ? t : 0); if (a < 0) a = 0; }
        if (open[i + 1]) { t = Li - ground[i + 1] - depth[i + 1]; b = fr[i] * dm + gdt * (t > yy ? t - yy : t < 0 ? t : 0); if (b < 0) b = 0; }
        if (open[i - S]) { t = Li - ground[i - S] - depth[i - S]; c = fu[i] * dm + gdt * (t > yy ? t - yy : t < 0 ? t : 0); if (c < 0) c = 0; }
        if (open[i + S]) { t = Li - ground[i + S] - depth[i + S]; d = fd[i] * dm + gdt * (t > yy ? t - yy : t < 0 ? t : 0); if (d < 0) d = 0; }
        const sum = (a + b + c + d) * dt;
        if (sum > di) { const q = sum > 0 ? di / sum : 0; a *= q; b *= q; c *= q; d *= q; }
        fl[i] = a; fr[i] = b; fu[i] = c; fd[i] = d;
      }

      // 2) Profundidad: entra lo que mandan las vecinas y sale lo propio. El tipo de líquido sigue al flujo dominante.
      let total = 0, maxDelta = 0;
      for (let i = S + 1; i < N - S - 1; i++) {
        if (!open[i]) continue;
        const inL = fr[i - 1], inR = fl[i + 1], inU = fd[i - S], inD = fu[i + S];
        const inflow = inL + inR + inU + inD;
        const delta = dt * (inflow - (fl[i] + fr[i] + fu[i] + fd[i]));
        const old = depth[i];
        let nd = old + delta;
        if (nd < 0) nd = 0;
        if (inflow * dt > 0.35 * old || old < 1e-3) {
          let m = inL, j = i - 1;
          if (inR > m) { m = inR; j = i + 1; }
          if (inU > m) { m = inU; j = i - S; }
          if (inD > m) { j = i + S; m = inD; }
          if (m > 0) kind[i] = kind[j];
        }
        depth[i] = nd;
        total += nd;
        const ad = Math.abs(nd - old);
        if (ad > maxDelta) maxDelta = ad;
      }
      this.total = total;
      this.maxDelta = maxDelta;
      if (maxDelta < SETTLE && this.sources.length === 0) { if (++this.quiet >= SETTLE_STEPS) this.awake = false; }
      else { this.quiet = 0; this.awake = true; }
    }

    /** Avanza `seconds` con pasos de `dt` (para pruebas y simulaciones sueltas). */
    run(seconds, dt = 1 / 60) {
      const n = Math.round(seconds / dt);
      for (let k = 0; k < n; k++) this.step(dt);
    }
  }


  // ------------------------------------------------------------------ rejilla fina: R×R celdas por baldosa
  // Las celdas heredan la altura de su baldosa. La "gravedad" crece con R² para que el agua vaya a la misma
  // velocidad en baldosas por segundo. Volumen de baldosa = suma de profundidades de sus celdas / R².
  class Fluid {
    constructor(W, H, R = 1) {
      this.W = W; this.H = H; this.R = R;
      this.sim = new Sim(W * R, H * R, G * R * R);
      this.srcTiles = new Map();           // "x,y" -> { x, y, kind }
      this.drainTiles = new Map();
    }
    _each(x, y, fn) { const R = this.R; for (let dy = 0; dy < R; dy++) for (let dx = 0; dx < R; dx++) fn(x * R + dx, y * R + dy); }
    inside(x, y) { return x >= 0 && y >= 0 && x < this.W && y < this.H; }
    setGround(x, y, h) { if (this.inside(x, y)) this._each(x, y, (cx, cy) => this.sim.setGround(cx, cy, h)); }
    groundAt(x, y) { if (!this.inside(x, y)) return NaN; const s = this.sim, i = s.idx(x * this.R, y * this.R); return s.open[i] ? s.ground[i] : NaN; }
    /** Nivel de la superficie en el centro de la baldosa. */
    levelAt(x, y) { const m = this.R >> 1, s = this.sim, i = s.idx(x * this.R + m, y * this.R + m); return s.ground[i] + s.depth[i]; }
    tileVolume(x, y) { let v = 0; this._each(x, y, (cx, cy) => { v += this.sim.depth[this.sim.idx(cx, cy)]; }); return v / (this.R * this.R); }
    addVolume(x, y, v, kind = 0) { if (this.inside(x, y)) this._each(x, y, (cx, cy) => this.sim.addVolume(cx, cy, v, kind)); }
    addSource(x, y, rate, kind = 0) {
      if (!this.inside(x, y) || !(this.groundAt(x, y) >= 0)) return false;
      this._each(x, y, (cx, cy) => this.sim.addSource(cx, cy, rate, kind));
      this.srcTiles.set(`${x},${y}`, { x, y, kind });
      return true;
    }
    addDrain(x, y) {
      if (!this.inside(x, y) || !(this.groundAt(x, y) >= 0)) return false;
      this._each(x, y, (cx, cy) => this.sim.addDrain(cx, cy));
      this.drainTiles.set(`${x},${y}`, { x, y });
      return true;
    }
    removeAt(x, y) {
      this._each(x, y, (cx, cy) => this.sim.removeAt(cx, cy));
      const a = this.srcTiles.delete(`${x},${y}`), b = this.drainTiles.delete(`${x},${y}`);
      return a || b;
    }
    hasSource(x, y) { return this.srcTiles.has(`${x},${y}`); }
    hasDrain(x, y) { return this.drainTiles.has(`${x},${y}`); }
    clear() { this.sim.clear(); this.srcTiles.clear(); this.drainTiles.clear(); }
    volume() { return this.sim.volume() / (this.R * this.R); }
    step(dt) { this.sim.step(dt); }
    active() { return this.sim.active(); }
    wake() { this.sim.wake(); }
    /** Ondas en la celda central de la baldosa (cae una gota). */
    ripple(x, y, a) { const m = this.R >> 1; this.sim.impulse(x * this.R + m, y * this.R + m, a); }
  }

  /** Subdivisión por baldosa: 4×4, o 2×2 / 1×1 si la sala es grande. */
  function chooseSubdiv(W, H, maxCells = 40000, wanted = 4) {
    for (let r = wanted; r > 1; r = r >> 1) if (W * H * r * r <= maxCells) return r;
    return 1;
  }

  // ------------------------------------------------------------------ orden de pintado (algoritmo del pintor)
  /** Banda de dibujo de una celda: celdas con la misma suma cx+cy (agrupadas de R en R) van juntas. */
  const bandOf = (cx, cy, R) => Math.floor((cx + cy) / R);
  /** y de pantalla de la esquina inferior del rombo de una celda a la altura `level` (la del suelo, no la del agua). */
  const cellKey = (g, R, cx, cy, level) => g.oy + (cx + cy + 2) * (TH * g.s / R) - level * g.zk * g.s;
  /** Clave de un sprite de sala: el borde inferior de su caja. */
  const spriteKey = (b) => b.y + b.height;
  /**
   * Un sprite colgado de la pared: su pie, proyectado al suelo, cae fuera de la sala por detrás.
   * Los muebles del suelo (a cualquier altura) caen siempre dentro (z ≥ 0 solo los corre hacia delante).
   */
  function isWallSprite(b, g) {
    const p = unproject(g, b.x + b.width / 2, b.y + b.height, 0);
    return p.x < -0.2 || p.y < -0.2;
  }
  /** ¿Hace falta una copia de este sprite sobre el agua? Debe solaparse con ella y no estar del todo detrás. */
  function wantsClone(b, wet, minKey, g) {
    if (!(b.width > 0) || !wet) return false;
    if (b.x >= wet.x + wet.width || b.x + b.width <= wet.x || b.y >= wet.y + wet.height || b.y + b.height <= wet.y) return false;
    if (spriteKey(b) < minKey - 2) return false;
    return !isWallSprite(b, g);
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

  return {
    BODY, ZK, TW, TH, FOOT_DY, KINDS, Fluid, chooseSubdiv, bandOf, cellKey, spriteKey, isWallSprite, wantsClone, invMat, mulMat,
    detectHeightMap, detectHeightMapUpdate, detectFloorMap, detectUserUpdate, updateShape, heightOf,
    project, unproject, pickTile, floorExtents, fitFloor, fitAvatars, median, Sim,
  };
})();

// ------------------------------------------------------------------ módulo
const FLUIDOS_DEF = {
  id: 'fluidos',
  name: 'Fluidos',
  description: 'Agua, lava y limo en píxeles que fluyen por la sala respetando alturas y furnis. Solo lo ves tú.',
  version: '1.1.0',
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

    // ---------------------------------------------------------------- tipos de fluido y paletas
    const rgba = (hex, a) => (((Math.round(a * 255) << 24) | (((hex) & 255) << 16) | (((hex >> 8) & 255) << 8) | ((hex >> 16) & 255)) >>> 0);
    // shades[0] oscuro/profundo ... [4] claro. face: paredes del agua. foam: orilla. crust: costra de la lava.
    const TYPES = [
      { id: 'agua', name: 'Agua', dot: 0x3aa7ff, edge: 0xcdeaff, top: 0x3aa7ff,
        shades: [rgba(0x1c4f9c, .9), rgba(0x2a6fc4, .82), rgba(0x3f8fe0, .74), rgba(0x6bb6f2, .66), rgba(0xb5e3ff, .58)],
        face: [rgba(0x143c7a, .92), rgba(0x1f5aa8, .88)], foam: rgba(0xeaf8ff, .95), crust: 0 },
      { id: 'lava', name: 'Lava', dot: 0xff6a1a, edge: 0xffd27a, top: 0xff6a1a,
        shades: [rgba(0x6b1405, 1), rgba(0xb02a08, 1), rgba(0xe8541a, 1), rgba(0xff9a2e, 1), rgba(0xffe08a, 1)],
        face: [rgba(0x8a1c06, 1), rgba(0xc23a0e, 1)], foam: rgba(0xfff0b0, 1), crust: rgba(0x2e0b04, 1) },
      { id: 'limo', name: 'Limo', dot: 0x7be04a, edge: 0xd8ff9e, top: 0x7be04a,
        shades: [rgba(0x2f7d1c, .95), rgba(0x47a52a, .92), rgba(0x68c93c, .9), rgba(0x93e65c, .88), rgba(0xc9ff9a, .86)],
        face: [rgba(0x24611a, .96), rgba(0x37882a, .94)], foam: rgba(0xe6ffc0, .97), crust: 0 },
    ];
    const SIN = new Uint8Array(64);                       // onda 0..15 para las ondulaciones
    for (let i = 0; i < 64; i++) SIN[i] = Math.round(7.5 + 7.5 * Math.sin((i / 64) * Math.PI * 2));
    const BAYER = new Uint8Array([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5]);

    const EPSC = 0.02;                  // profundidad mínima de una celda para pintarla
    const DT = 1 / 30;                  // paso de simulación fijo
    const MAX_CLONES = 240;

    // ---------------------------------------------------------------- estado
    const cfg = {
      type: Math.min(TYPES.length - 1, Math.max(0, ctx.storage.get('tipo', 0) | 0)),
      flow: Number(ctx.storage.get('caudal', 2)) || 2,
      visc: Number(ctx.storage.get('visc', 0.5)),
      grid: !!ctx.storage.get('rejilla', false),
      mode: 'verter',
      paused: false,
    };
    if (!Number.isFinite(cfg.visc)) cfg.visc = 0.5;

    let map = null;                 // { width, height, raw, at }
    let floor = null;               // { width, height, heights, at }
    let fl = null;                  // Fluid (rejilla fina)
    let floorH = null;              // alturas del suelo (sin furnis) por baldosa
    let maxH = 1;
    let subSteps = 2;
    const avatars = new Map();      // índice -> { x, y, z, since, moving, posture }
    const badHeaders = new Set();
    let loggedUpd = 0;
    let terrainDirty = true;
    const idCheck = { ok: 0, bad: 0 };

    const heightAt = (x, y) => (fl ? fl.groundAt(x, y) : NaN);

    function applyViscosity() {
      if (!fl) return;
      const m = 0.25 + 1.5 * cfg.visc, base = [1.3, 5.5, 9], yl = [0, 0.05, 0.09];
      for (let k = 0; k < P.KINDS; k++) { fl.sim.kRate[k] = base[k] * m; fl.sim.yield[k] = (yl[k] * m) / fl.R; }
    }

    function buildFloorH() {
      floorH = new Float32Array(map.width * map.height);
      const useFloor = floor && floor.width === map.width && floor.height === map.height;
      for (let i = 0; i < floorH.length; i++) floorH[i] = useFloor ? floor.heights[i] : P.heightOf(map.raw[i]);
    }

    function newRoom(m) {
      map = m;
      const R = P.chooseSubdiv(m.width, m.height);
      fl = new P.Fluid(m.width, m.height, R);
      subSteps = R >= 4 ? 3 : 2;
      maxH = 1;
      for (let y = 0; y < m.height; y++) for (let x = 0; x < m.width; x++) {
        const hh = P.heightOf(m.raw[y * m.width + x]);
        if (hh >= 0) { fl.setGround(x, y, hh); if (hh > maxH) maxH = hh; }
      }
      fl.clear();
      applyViscosity();
      buildFloorH();
      wetList = new Int32Array(fl.sim.N);
      bandStart = new Int32Array(Math.ceil((fl.sim.W + fl.sim.H) / R) + 2);
      disposeBands();
      particles.n = 0;
      avatars.clear();
      geo = null; floorNodes = []; geoKey = '';
      terrainDirty = true;
      ctx.log(`rejilla fina ${R}×${R} (${fl.sim.W}×${fl.sim.H} celdas)`);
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
            const hh = P.heightOf(c.v);
            fl.setGround(c.x, c.y, hh);
            if (hh > maxH) maxH = hh;
          }
          terrainDirty = true;
          if (loggedUpd++ < 3) ctx.log(`actualización de alturas (cabecera ${id}): ${up.changes.length} baldosas`);
          return;
        }
      }
      const fm = P.detectFloorMap(b);
      if (fm) {
        fm.at = now;
        const fresh = map && now - map.at < 5000;
        if (!fresh) { floor = fm; ctx.log(`mapa del suelo (cabecera ${id}): ${fm.width}×${fm.height}, a la espera del mapa de alturas`); }
        else if (map.width === fm.width && map.height === fm.height) {
          floor = fm; buildFloorH(); geoKey = '';
          ctx.log(`mapa del suelo (cabecera ${id}): ${fm.width}×${fm.height}`);
        } else ctx.log('mapa del suelo ignorado: no coincide con el mapa de alturas', `${fm.width}×${fm.height}`);
        return;
      }
      if (map) {
        const us = P.detectUserUpdate(b, map);
        if (us) {
          for (const u of us) {
            const a = avatars.get(u.index);
            if (!a || a.x !== u.x || a.y !== u.y || a.z !== u.z || a.moving !== u.moving) avatars.set(u.index, { x: u.x, y: u.y, z: u.z, since: now, moving: u.moving, posture: u.posture });
            else a.posture = u.posture;
          }
        }
      }
    }

    // ---------------------------------------------------------------- Pixi: raíz con orden por profundidad, rejilla, partículas
    let root = null, gridG = null, hoverG = null, fxG = null, gClassWarn = 0, lastClassTry = 0;
    let Sprite = null, Texture = null;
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
    let tmpMat = null;

    // ---------------------------------------------------------------- calibración
    let geo = null, geoSrc = '', geoKey = '', floorNodes = [], lastScan = -1e9, tagsLogged = false, lastAvatarFit = 0;
    const diag = { floorFit: null, avatarFit: null, dOx: NaN, dOy: NaN };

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
      return P.fitAvatars(samples, geo?.s || sceneScale() || 0, P.FOOT_DY);
    }

    function calibrate(now) {
      if (!floorNodes.length ? now - lastScan > 500 : now - lastScan > 4000) scanFloor(now);
      const box = floorBox();
      let fit = null, changed = false;
      if (box && floorH) {
        const key = `${box.left.toFixed(1)},${box.right.toFixed(1)},${box.top.toFixed(1)}`;
        if (key === geoKey && geo && geoSrc === 'plano') fit = geo;
        else {
          const f = P.fitFloor(P.floorExtents(map.width, map.height, (x, y) => floorH[y * map.width + x]), box);
          if (f && f.s > 0.2 && f.s < 4) {
            fit = f; geoKey = key;
            changed = !geo || geoSrc !== 'plano' || Math.abs(geo.ox - f.ox) > 0.05 || Math.abs(geo.oy - f.oy) > 0.05 || Math.abs(geo.s - f.s) > 1e-4;
            geo = f; geoSrc = 'plano';
          }
        }
      }
      if (fit) {
        if (now - lastAvatarFit > 1500) {
          lastAvatarFit = now;
          const af = avatarFit(now);
          diag.avatarFit = af;
          if (af) { diag.dOx = af.ox - fit.ox; diag.dOy = af.oy - fit.oy; }
        }
        return changed;
      }
      if (now - lastAvatarFit > 500 || !geo) {
        lastAvatarFit = now;
        const af = avatarFit(now);
        diag.avatarFit = af;
        if (af && (!geo || geoSrc !== 'avatares' || Math.abs(geo.ox - af.ox) > 0.3 || Math.abs(geo.oy - af.oy) > 0.3 || Math.abs(geo.s - af.s) > 1e-3)) {
          geo = af; geoSrc = 'avatares'; return true;
        }
      }
      return false;
    }

    // ---------------------------------------------------------------- agua en píxeles
    // Una "banda" por cada R diagonales de celdas: un lienzo propio -> una textura -> un Sprite con zIndex = su clave de
    // profundidad. Las copias de los muebles/avatares que tapan el agua comparten la raíz y se ordenan con la misma clave.
    const bands = [];
    let wetList = new Int32Array(0), bandStart = new Int32Array(0);
    const wetBox = { x: 0, y: 0, width: 0, height: 0 };
    let minKey = Infinity, wetCells = 0, rendered = false, lastRender = 0, renderCost = 0, renderSkip = 0, frameNo = 0;

    function makeBand() { return { cv: null, c2: null, img: null, u32: null, cw: 0, ch: 0, tex: null, sprite: null, bx: 0, by: 0, key: 0 }; }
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
      bands.length = 0;
    }

    function renderWater(now, cheap) {
      const sim = fl.sim, R = fl.R, WR = sim.W, HR = sim.H, S = sim.S, W = map.width;
      const s = geo.s, ox = geo.ox, oy = geo.oy;
      const Hc = Math.max(1, Math.round((P.TH * s) / R)), Wc = 2 * Hc;
      const stepX = (P.TW * s) / R, stepY = (P.TH * s) / R, Zs = geo.zk * s;
      const D = sim.depth, Gd = sim.ground, open = sim.open, kindA = sim.kind;
      const tick = Math.floor(now / 110), ph = tick * 2;
      const nb = Math.floor((WR + HR - 2) / R) + 1;
      let wx0 = Infinity, wy0 = Infinity, wx1 = -Infinity, wy1 = -Infinity, nWet = 0;
      minKey = Infinity;

      for (let k = 0; k < nb; k++) {
        const b = bands[k] ?? (bands[k] = makeBand());
        bandStart[k] = nWet;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, key = -Infinity;
        for (let cd = k * R; cd < k * R + R && cd <= WR + HR - 2; cd++) {
          const cxs = Math.max(0, cd - (HR - 1)), cxe = Math.min(WR - 1, cd);
          for (let cx = cxs; cx <= cxe; cx++) {
            const cy = cd - cx, i = (cy + 1) * S + cx + 1, dep = D[i];
            if (!(dep > EPSC) || !open[i]) continue;
            wetList[nWet++] = i;
            const X = Math.round(ox + (cx - cy) * stepX), Y = Math.round(oy + cd * stepY - (Gd[i] + dep) * Zs);
            if (X - Wc - 2 < x0) x0 = X - Wc - 2;
            if (X + Wc + 2 > x1) x1 = X + Wc + 2;
            if (Y - 1 < y0) y0 = Y - 1;
            const yb = Y + 2 * Hc + Math.ceil(dep * Zs) + 2;
            if (yb > y1) y1 = yb;
            const fh = floorH[Math.floor(cy / R) * W + Math.floor(cx / R)];
            const kk = oy + (cd + 2) * stepY - (fh >= 0 ? fh : Gd[i]) * Zs;
            if (kk > key) key = kk;
          }
        }
        if (nWet === bandStart[k]) { b.empty = true; if (b.sprite) b.sprite.visible = false; continue; }
        b.empty = false;
        b.bx = x0; b.by = y0; b.key = key;
        if (x0 < wx0) wx0 = x0; if (y0 < wy0) wy0 = y0; if (x1 > wx1) wx1 = x1; if (y1 > wy1) wy1 = y1;
        if (key < minKey) minKey = key;
        b.w = x1 - x0; b.h = y1 - y0;
      }
      bandStart[nb] = nWet;
      wetCells = nWet;
      wetBox.x = wx0; wetBox.y = wy0; wetBox.width = wx1 - wx0; wetBox.height = wy1 - wy0;

      for (let k = 0; k < nb; k++) {
        const b = bands[k];
        if (b.empty) continue;
        ensureBand(b, b.w, b.h);
        const u32 = b.u32, stride = b.cw, bx = b.bx, by = b.by, bh = b.ch;
        u32.fill(0);
        for (let q = bandStart[k]; q < bandStart[k + 1]; q++) {
          const i = wetList[q], cx = (i % S) - 1, cy = ((i / S) | 0) - 1, cd = cx + cy;
          const dep = D[i], L = Gd[i] + dep, kind = kindA[i], T = TYPES[kind], pal = T.shades;
          const X = Math.round(ox + (cx - cy) * stepX) - bx, Y = Math.round(oy + cd * stepY - L * Zs) - by;
          // vecinas: nivel de superficie para la luz y para las paredes
          const jl = i - 1, jr = i + 1, ju = i - S, jd = i + S;
          const Ll = open[jl] ? Gd[jl] + D[jl] : L, Lr = open[jr] ? Gd[jr] + D[jr] : L, Lu = open[ju] ? Gd[ju] + D[ju] : L, Ld = open[jd] ? Gd[jd] + D[jd] : L;
          const lit = (Lr + Ld - Ll - Lu) * R * 5;                 // luz desde arriba-izquierda: sube hacia la derecha-abajo = clara
          let sh = kind === 1 ? 3 : dep > 0.5 ? 1 : dep > 0.18 ? 2 : 3;
          if (lit > 0.5) sh++; else if (lit < -0.5) sh--;
          if (sh < 0) sh = 0; else if (sh > 4) sh = 4;

          // paredes frontales hasta el nivel de la vecina (la de abajo-izquierda y la de abajo-derecha)
          for (let f = 0; f < 2; f++) {
            const j = f === 0 ? jd : jr;
            const lj = open[j] ? Gd[j] + D[j] : Gd[i];
            const fpx = Math.round(Math.min(dep, L - lj) * Zs);
            if (fpx < 1) continue;
            const fc = T.face;
            for (let xx = 0; xx < Wc; xx++) {
              const x = f === 0 ? X - Wc + xx : X + xx;
              const y0 = f === 0 ? Y + Hc + (xx >> 1) : Y + 2 * Hc - (xx >> 1) - 1;
              for (let yy = 0; yy < fpx; yy++) { const y = y0 + yy; if (y >= 0 && y < bh && x >= 0 && x < stride) u32[y * stride + x] = (yy === 0 || (f === 1 && yy < 2)) ? fc[1] : fc[f === 0 ? 0 : 1]; }
            }
          }

          // cima: rombo de 2·Wc × 2·Hc con ondulación (patrón ordenado que se mueve)
          const gx0 = bx + X;
          for (let r = 0; r < 2 * Hc; r++) {
            const hw = (r < Hc ? 2 * (r + 1) : 2 * (2 * Hc - r)) + 1;
            const y = Y + r;
            if (y < 0 || y >= bh) continue;
            const gy = by + y, row = y * stride;
            let xa = X - hw, xb = X + hw;
            if (xa < 0) xa = 0; if (xb > stride) xb = stride;
            if (cheap) { const c = pal[sh]; for (let x = xa; x < xb; x++) u32[row + x] = c; continue; }
            const yph = gy * 5 + ph, yb = (gy & 3) << 2;
            for (let x = xa; x < xb; x++) {
              const gx = bx + x, w = SIN[(gx * 3 + yph) & 63], t = BAYER[(gx & 3) | yb];
              let c;
              if (kind === 1) c = w < t - 7 ? T.crust : pal[Math.min(4, sh + 1 + (w > t + 8 ? 1 : 0))];
              else c = pal[w > t + 6 ? Math.min(4, sh + 1) : sh];
              u32[row + x] = c;
            }
          }
          // orilla: 1 px en las aristas que dan a celdas secas o fuera de la sala
          const foam = T.foam, dry = (j) => !open[j] || !(D[j] > EPSC);
          if (dry(ju)) for (let dx = 0; dx < Wc; dx++) { const x = X + dx, y = Y + (dx >> 1); if (y >= 0 && y < bh && x < stride) u32[y * stride + x] = foam; }
          if (dry(jl)) for (let dx = 1; dx <= Wc; dx++) { const x = X - dx, y = Y + (dx >> 1); if (y >= 0 && y < bh && x >= 0) u32[y * stride + x] = foam; }
          if (dry(jd)) for (let dx = 0; dx < Wc; dx++) { const x = X - Wc + dx, y = Y + Hc + (dx >> 1); if (y >= 0 && y < bh && x >= 0) u32[y * stride + x] = foam; }
          if (dry(jr)) for (let dx = 0; dx < Wc; dx++) { const x = X + dx, y = Y + 2 * Hc - (dx >> 1) - 1; if (y >= 0 && y < bh && x < stride) u32[y * stride + x] = foam; }
        }
        b.c2.putImageData(b.img, 0, 0);
        b.tex.source.update();
        b.sprite.visible = true;
        b.sprite.zIndex = b.key;
      }
      for (let k = nb; k < bands.length; k++) { const b = bands[k]; b.empty = true; if (b.sprite) b.sprite.visible = false; }
      rendered = true;
    }

    // ---------------------------------------------------------------- copias de muebles y avatares que tapan el agua
    const clones = new Map();         // pixi original -> Sprite copia
    const clonePool = [];
    let occ = [];                     // pixi originales que hay que copiar
    let lastOcc = -1e9;
    const MAT = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };

    function pickOccluders(now) {
      lastOcc = now;
      occ = [];
      if (!wetBox.width) return;
      for (const sp of room.sprites()) {
        if (occ.length >= MAX_CLONES) break;
        const t = sp.tag;
        if (t && t.startsWith('plane')) continue;
        const p = sp.pixi;
        if (!p || p.destroyed || p.visible === false || !p.texture || !p.anchor) continue;
        if (P.wantsClone(sp.bounds, wetBox, minKey, geo)) occ.push(p);
      }
    }

    function setClone(c, m) {
      if (typeof c.setFromMatrix === 'function') { tmpMat.a = m.a; tmpMat.b = m.b; tmpMat.c = m.c; tmpMat.d = m.d; tmpMat.tx = m.tx; tmpMat.ty = m.ty; c.setFromMatrix(tmpMat); return; }
      const sx = Math.hypot(m.a, m.b) || 1e-6, det = m.a * m.d - m.b * m.c;
      c.position.set(m.tx, m.ty); c.rotation = Math.atan2(m.b, m.a); c.scale.set(sx, det / sx);
    }

    function syncClones(layer) {
      const used = new Set();
      const inv = P.invMat(layer.worldTransform);
      for (const p of occ) {
        if (p.destroyed || !p.parent || p.visible === false) continue;
        const wa = p.groupAlpha ?? p.worldAlpha ?? p.alpha;
        if (wa <= 0) continue;
        let c = clones.get(p);
        if (!c) {
          c = clonePool.pop();
          if (!c) { c = new Sprite(p.texture); c.eventMode = 'none'; }
          clones.set(p, c);
          root.addChild(c);
        }
        used.add(p);
        if (c.texture !== p.texture) c.texture = p.texture;
        c.anchor.set(p.anchor.x, p.anchor.y);
        c.tint = p.tint; c.alpha = wa; c.blendMode = p.blendMode;
        P.mulMat(inv, p.worldTransform, MAT);
        setClone(c, MAT);
        const bb = p.getBounds();
        c.zIndex = bb.y + bb.height;
        c.visible = true;
      }
      for (const [p, c] of clones) if (!used.has(p)) { clones.delete(p); root.removeChild(c); clonePool.push(c); }
    }
    function dropClones() { for (const [, c] of clones) { root.removeChild(c); clonePool.push(c); } clones.clear(); occ = []; }

    ctx.onCleanup(() => {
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
      if (!fl) return;
      const { ox, oy, s } = view, Ws = P.TW * s, Hs = P.TH * s, Zs = geo.zk * s;
      if (cfg.grid) {
        for (let y = 0; y < fl.H; y++) for (let x = 0; x < fl.W; x++) {
          const g0 = fl.groundAt(x, y);
          if (!(g0 >= 0)) continue;
          diamond(gridG, ox + (x - y) * Ws, oy + (x + y) * Hs - g0 * Zs, Ws, Hs);
        }
        gridG.stroke({ width: 1, color: 0xffffff, alpha: 0.4 });
      }
      const mark = (list, color, fill) => {
        for (const it of list.values()) {
          const cx = ox + (it.x - it.y) * Ws, ty = oy + (it.x + it.y) * Hs - fl.levelAt(it.x, it.y) * Zs, k = 0.45;
          diamond(gridG, cx, ty + Hs * (1 - k), Ws * k, Hs * k);
          gridG.fill({ color: fill(it), alpha: 0.9 }); gridG.stroke({ width: 1.5, color, alpha: 1 });
        }
      };
      mark(fl.srcTiles, 0xffffff, (it) => TYPES[it.kind].top);
      mark(fl.drainTiles, 0xff5a5a, () => 0x14161c);
    }

    let hoverTile = null, hoverKey = '';
    function drawHover() {
      hoverG.clear();
      if (!hoverTile || !shift || !fl) return;
      const { ox, oy, s } = view, Ws = P.TW * s, Hs = P.TH * s, Zs = geo.zk * s;
      diamond(hoverG, ox + (hoverTile.x - hoverTile.y) * Ws, oy + (hoverTile.x + hoverTile.y) * Hs - fl.levelAt(hoverTile.x, hoverTile.y) * Zs, Ws, Hs);
      const col = cfg.mode === 'desague' ? 0xff5a5a : TYPES[cfg.type].top;
      hoverG.fill({ color: col, alpha: 0.25 }); hoverG.stroke({ width: 2, color: col, alpha: 0.95 });
    }

    // ---------------------------------------------------------------- partículas (píxeles enteros)
    const MAXP = 200;
    const particles = { n: 0, x: new Float32Array(MAXP), y: new Float32Array(MAXP), vx: new Float32Array(MAXP), vy: new Float32Array(MAXP),
      life: new Float32Array(MAXP), type: new Uint8Array(MAXP), kind: new Uint8Array(MAXP), tx: new Int16Array(MAXP), ty: new Int16Array(MAXP), floorY: new Float32Array(MAXP) };
    function spawn(type, x, y, vx, vy, life, kind, tx, ty, floorY) {
      if (particles.n >= MAXP) return;
      const k = particles.n++;
      particles.x[k] = x; particles.y[k] = y; particles.vx[k] = vx; particles.vy[k] = vy; particles.life[k] = life;
      particles.type[k] = type; particles.kind[k] = kind; particles.tx[k] = tx; particles.ty[k] = ty; particles.floorY[k] = floorY;
    }
    const tileCenter = (x, y) => ({ x: geo.ox + (x - y) * P.TW * geo.s, y: geo.oy + (x + y + 1) * P.TH * geo.s - fl.levelAt(x, y) * geo.zk * geo.s });
    let dropAcc = 0, bubbleAcc = 0;
    function updateParticles(dt) {
      const pr = particles;
      for (let k = 0; k < pr.n; k++) {
        pr.life[k] -= dt;
        pr.vy[k] += 700 * dt;
        pr.x[k] += pr.vx[k] * dt; pr.y[k] += pr.vy[k] * dt;
        let dead = pr.life[k] <= 0;
        if (!dead && pr.type[k] === 0 && pr.y[k] >= pr.floorY[k]) {             // gota que llega a la superficie: salpicadura y onda
          fl.ripple(pr.tx[k], pr.ty[k], 0.35);
          for (let q = 0; q < 3; q++) spawn(1, pr.x[k], pr.floorY[k], (Math.random() - 0.5) * 70, -60 - Math.random() * 70, 0.35, pr.kind[k], 0, 0, pr.floorY[k] + 2);
          dead = true;
        } else if (!dead && pr.type[k] === 1 && pr.y[k] >= pr.floorY[k]) dead = true;
        if (dead) {                                                               // quitar intercambiando con el último
          const l = --pr.n;
          if (k !== l) for (const a of [pr.x, pr.y, pr.vx, pr.vy, pr.life, pr.type, pr.kind, pr.tx, pr.ty, pr.floorY]) a[k] = a[l];
          k--;
        }
      }
    }
    function drawParticles() {
      fxG.clear();
      const pr = particles;
      if (!pr.n) return;
      const sz = Math.max(1, Math.round(geo.s * 2)) * view.ls;
      for (let k = 0; k < pr.n; k++) {
        const T = TYPES[pr.kind[k]];
        const px = Math.round(view.p0x + pr.x[k] * view.ls), py = Math.round(view.p0y + pr.y[k] * view.ls);
        fxG.rect(px, py, sz, pr.type[k] === 0 ? sz * 2 : sz).fill({ color: pr.type[k] === 0 ? T.top : T.edge, alpha: 1 });
      }
    }

    // ---------------------------------------------------------------- bucle por fotograma
    let lastT = performance.now(), acc = 0, lastStatus = 0, lastLayerKey = '', hoverDirty = true, gridDirty = true;
    let dragging = false, pourTile = null;

    function frameCb() {
      const now = performance.now();
      const dtReal = Math.min(0.1, (now - lastT) / 1000);
      lastT = now; frameNo++;
      if (!map || !fl) { status(now); return; }
      const layer = room._pixiLayer();
      if (!layer || !ensureGraphics(layer)) { status(now); return; }
      let geoChanged = calibrate(now);
      if (!geo) { root.visible = false; gridG.clear(); hoverG.clear(); fxG.clear(); status(now); return; }

      const p0 = layer.toLocal({ x: 0, y: 0 }), p1 = layer.toLocal({ x: 1, y: 0 });
      const ls = Math.hypot(p1.x - p0.x, p1.y - p0.y) || 1;
      const lo = layer.toLocal({ x: geo.ox, y: geo.oy });
      view = { ox: lo.x, oy: lo.y, s: geo.s * ls, p0x: p0.x, p0y: p0.y, ls };
      const lk = `${view.ox.toFixed(2)},${view.oy.toFixed(2)},${view.s.toFixed(4)}`;
      if (lk !== lastLayerKey) { lastLayerKey = lk; geoChanged = true; }

      // Verter: caudal continuo y gotas que caen del puntero.
      if (dragging && cfg.mode === 'verter' && pourTile && !cfg.paused) {
        fl.addVolume(pourTile.x, pourTile.y, cfg.flow * dtReal, cfg.type);
        dropAcc += dtReal * (10 + cfg.flow * 8);
        const c = tileCenter(pourTile.x, pourTile.y);
        while (dropAcc >= 1) { dropAcc -= 1; spawn(0, c.x + (Math.random() - 0.5) * 20 * geo.s, c.y - (60 + Math.random() * 30) * geo.s, 0, 60, 2, cfg.type, pourTile.x, pourTile.y, c.y); }
      }
      // Fuentes: burbujas.
      if (fl.srcTiles.size && !cfg.paused) {
        bubbleAcc += dtReal * 6;
        while (bubbleAcc >= 1) {
          bubbleAcc -= 1;
          const arr = [...fl.srcTiles.values()], it = arr[(Math.random() * arr.length) | 0], c = tileCenter(it.x, it.y);
          spawn(1, c.x + (Math.random() - 0.5) * 16 * geo.s, c.y, (Math.random() - 0.5) * 20, -50 - Math.random() * 30, 0.4, it.kind, 0, 0, c.y + 4);
        }
      }
      if (particles.n) updateParticles(dtReal);

      // Simulación con paso fijo, desacoplada del dibujo.
      let stepped = false;
      const active = !cfg.paused && fl.active();
      if (active) {
        acc += dtReal;
        let n = 0;
        while (acc >= DT && n < 3) { for (let k = 0; k < subSteps; k++) fl.step(DT / subSteps); acc -= DT; n++; stepped = true; }
        if (acc > DT * 3) acc = 0;
      } else acc = 0;

      const wet = fl.sim.total > 1e-4;
      const idleTick = wet && now - lastRender > 110;                      // en reposo: ondulación a ~9 fps
      let need = stepped || geoChanged || terrainDirty || idleTick || (wet && !rendered);
      if (need && renderCost > 8 && stepped && !geoChanged && !terrainDirty && (renderSkip ^= 1)) need = false;
      if (need) {
        if (wet) { const t0 = performance.now(); renderWater(now, renderCost > 14); renderCost = renderCost * 0.8 + (performance.now() - t0) * 0.2; lastRender = now; }
        else if (rendered) { for (const b of bands) if (b.sprite) b.sprite.visible = false; rendered = false; wetBox.width = 0; }
      }
      root.visible = wet;
      if (wet) {
        // posición de las bandas (píxeles enteros del cuarto de la sala) y copias de lo que tapa el agua
        for (const b of bands) if (b.sprite && b.sprite.visible) { b.sprite.scale.set(ls); b.sprite.position.set(Math.round(p0.x + b.bx * ls), Math.round(p0.y + b.by * ls)); }
        if (now - lastOcc > 120 || geoChanged) pickOccluders(now);
        syncClones(layer);
      } else if (clones.size) dropClones();

      if (geoChanged || terrainDirty || gridDirty) { drawGrid(); gridDirty = false; hoverDirty = true; }
      terrainDirty = false;
      const hk = shift && hoverTile ? `${hoverTile.x},${hoverTile.y},${cfg.mode},${cfg.type}` : '';
      if (hoverDirty || hk !== hoverKey || geoChanged || stepped) { hoverKey = hk; hoverDirty = false; drawHover(); }
      if (particles.n || fxDirty) { drawParticles(); fxDirty = particles.n > 0; }
      status(now);
    }
    let fxDirty = false;
    ctx.onCleanup(target.beforeRender(frameCb));

    // ---------------------------------------------------------------- ratón (Mayús + clic)
    let shift = false, swallowClick = false, listening = false, dragAction = null, lastCell = '';
    const BLOCK = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup', 'click', 'dblclick'];

    function pickAt(e) {
      if (!geo || !fl) return null;
      const p = target.fromClient({ x: e.clientX, y: e.clientY });
      return P.pickTile(geo, fl.W, fl.H, heightAt, maxH + 0.5, p.x, p.y);
    }
    function stop(e) { e.stopImmediatePropagation(); e.stopPropagation(); if (e.cancelable) e.preventDefault(); }

    function applyTool(t, first) {
      if (!t || !fl) return;
      const cell = `${t.x},${t.y}`;
      if (!first && cell === lastCell) return;
      lastCell = cell;
      if (cfg.mode === 'verter') { pourTile = t; return; }
      if (cfg.mode === 'fuente') {
        if (first) dragAction = fl.hasSource(t.x, t.y) ? 'quitar' : 'poner';
        if (dragAction === 'quitar') fl.removeAt(t.x, t.y); else fl.addSource(t.x, t.y, cfg.flow, cfg.type);
      } else if (cfg.mode === 'desague') {
        if (first) dragAction = fl.hasDrain(t.x, t.y) ? 'quitar' : 'poner';
        if (dragAction === 'quitar') fl.removeAt(t.x, t.y); else fl.addDrain(t.x, t.y);
      }
      gridDirty = true; fl.wake();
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
    const pauseBtn = h('button', { class: 'fl-tab', type: 'button', 'aria-pressed': 'false', onclick: () => { cfg.paused = !cfg.paused; pauseBtn.setAttribute('aria-pressed', String(cfg.paused)); } }, 'Pausa');

    panel.body.append(
      statusEl,
      h('div', { class: 'fl-tabs', style: 'margin-top:8px' }, ...modeBtns, clearBtn),
      h('div', { class: 'fl-tabs', style: 'margin-top:6px' }, ...typeBtns),
      h('div', { style: 'margin-top:8px' }, h('div', { class: 'fl-lab' }, h('span', null, 'Caudal'), flowVal), flowIn),
      h('div', { style: 'margin-top:4px' }, h('div', { class: 'fl-lab' }, h('span', null, 'Viscosidad'), viscVal), viscIn),
      h('div', { class: 'pi-row', style: 'margin-top:8px' }, h('label', { for: 'fl-grid', class: 'pi-muted' }, 'Ver rejilla'), gridIn, pauseBtn),
      h('div', { class: 'pi-muted', style: 'font-size:11.5px;margin-top:8px;line-height:1.45' },
        'Mayús + clic (o arrastrar) sobre el suelo usa la herramienta. Fuente y Desagüe: otra vez sobre la misma baldosa la quita. Solo lo ves tú.'),
      diagEl,
    );

    function renderVals() { flowVal.textContent = cfg.flow.toFixed(1); viscVal.textContent = `${Math.round(cfg.visc * 100)}%`; }
    function setMode(id) { cfg.mode = id; modeDefs.forEach(([m], i) => modeBtns[i].setAttribute('aria-pressed', String(m === id))); hoverDirty = true; }
    function setType(i) { cfg.type = i; ctx.storage.set('tipo', i); typeBtns.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); hoverDirty = true; }
    function clearAll() { if (fl) { fl.clear(); gridDirty = true; terrainDirty = true; particles.n = 0; fxDirty = true; } ctx.ui.toast('Sala vaciada'); }
    renderVals();

    let lastStatusText = '', lastDiagText = '';
    function status(now) {
      if (now - lastStatus < 250) return;
      lastStatus = now;
      let text, warn = false;
      if (!map) { text = 'Aún no he visto el mapa de la sala. Sal de la sala y vuelve a entrar: el servidor lo manda al entrar.'; warn = true; }
      else if (!geo) { text = `Sala ${map.width}×${map.height}. Calibrando: no encuentro el suelo ni avatares quietos en pantalla.`; warn = true; }
      else {
        text = `Sala ${map.width}×${map.height} · fluido ${fl.volume().toFixed(1)} · ${fl.srcTiles.size} fuentes · ${fl.drainTiles.size} desagües`
          + (cfg.paused ? ' · en pausa' : !fl.active() ? ' · en reposo' : '');
      }
      if (text !== lastStatusText) { lastStatusText = text; statusEl.textContent = text; statusEl.classList.toggle('warn', warn); }
      let dt = '';
      if (geo) {
        dt = `calibración: ${geoSrc === 'plano' ? 'plano del suelo' : 'avatares'} · zoom ${geo.s.toFixed(2)}`;
        if (Number.isFinite(diag.dOx)) dt += `\nplano vs avatares: Δx ${diag.dOx.toFixed(1)} Δy ${diag.dOy.toFixed(1)} px`;
        if (fl) dt += `\nrejilla ${fl.R}×${fl.R} · celdas mojadas ${wetCells} · dibujo ${renderCost.toFixed(1)} ms · copias ${clones.size}`;
      }
      if (idCheck.ok + idCheck.bad) dt += `${dt ? '\n' : ''}avatar id = índice: ${idCheck.ok} sí / ${idCheck.bad} no`;
      if (dt !== lastDiagText) { lastDiagText = dt; diagEl.textContent = dt; }
    }

    ctx.log('listo: esperando el mapa de la sala (si no llega, vuelve a entrar en ella).');
  },
};

if (typeof Habbui !== 'undefined' && Habbui.modules) Habbui.modules.register(FLUIDOS_DEF);
if (typeof module !== 'undefined' && module.exports) module.exports.Pure = Pure;
