/**
 * Transformaciones visuales de objetos de sala (solo en tu cliente). Aquí van las partes puras: mezclar,
 * pasar baldosas a píxeles, escalar alrededor de un punto. `HabboRoom.transformObject` las aplica a Pixi.
 */
export interface TileDelta { x?: number; y?: number; z?: number }

export interface ObjectTransform {
  /** Desplazamiento en px de pantalla con zoom 1 (se multiplica por el zoom actual de la sala). */
  dx?: number;
  dy?: number;
  /** Desplazamiento en baldosas isométricas: dx = (x − y)·32, dy = (x + y)·16 − z·32 (con zoom 1). */
  tiles?: TileDelta;
  /** Se multiplica por el alpha del cliente. */
  alpha?: number;
  /** No pintar el objeto. */
  hidden?: boolean;
  /** Escala alrededor del centro de la base del objeto. */
  scale?: number;
}

export interface ObjectTransformHandle {
  /** Mezcla estos campos con los actuales (`tiles` se mezcla por eje). Un campo en `undefined` se quita. */
  set(partial: ObjectTransform): this;
  get(): ObjectTransform;
  /** Deja de aplicarla: el objeto vuelve solo a su sitio en el fotograma siguiente. */
  clear(): void;
}

export const TILE_W = 32;
export const TILE_H = 16;
export const TILE_Z = 32;

/** Baldosas isométricas → px de pantalla con zoom 1. */
export function tilesToPx(t?: TileDelta): { x: number; y: number } {
  const x = t?.x ?? 0, y = t?.y ?? 0, z = t?.z ?? 0;
  return { x: (x - y) * TILE_W, y: (x + y) * TILE_H - z * TILE_Z };
}

/** Desplazamiento total en px de pantalla para un zoom dado (dx/dy + baldosas). */
export function offsetPx(t: ObjectTransform, zoom = 1): { x: number; y: number } {
  const p = tilesToPx(t.tiles);
  return { x: ((t.dx ?? 0) + p.x) * zoom, y: ((t.dy ?? 0) + p.y) * zoom };
}

/** Mezcla `b` sobre `a` sin tocar ninguno. Valores `undefined` en `b` quitan el campo. */
export function mergeTransform(a: ObjectTransform, b: ObjectTransform): ObjectTransform {
  const out: Record<string, any> = { ...a };
  for (const k of Object.keys(b) as (keyof ObjectTransform)[]) {
    if (k === 'tiles') continue;
    if (b[k] === undefined) delete out[k]; else out[k] = b[k];
  }
  if ('tiles' in b) {
    if (b.tiles === undefined) delete out.tiles;
    else {
      const tiles: Record<string, number> = { ...(a.tiles as any) };
      for (const [ax, v] of Object.entries(b.tiles)) if (v === undefined) delete tiles[ax]; else tiles[ax] = v as number;
      out.tiles = tiles;
    }
  } else if (a.tiles) out.tiles = { ...a.tiles };
  return out as ObjectTransform;
}

/** ¿No cambia nada? */
export function isIdentity(t: ObjectTransform): boolean {
  const p = tilesToPx(t.tiles);
  return !t.dx && !t.dy && !p.x && !p.y && (t.alpha === undefined || t.alpha === 1) && !t.hidden && (t.scale === undefined || t.scale === 1);
}

/** Nueva posición de un punto al escalar `s` alrededor de `anchor` (mismas coordenadas para todo). */
export function scaleAround(pos: { x: number; y: number }, anchor: { x: number; y: number }, s: number): { x: number; y: number } {
  return { x: anchor.x + (pos.x - anchor.x) * s, y: anchor.y + (pos.y - anchor.y) * s };
}

/** Un vector global (px de pantalla) → vector local de un padre con matriz { a, b, c, d } (parte lineal de worldTransform). */
export function globalToLocalDelta(m: { a: number; b: number; c: number; d: number }, dx: number, dy: number): { x: number; y: number } {
  const det = m.a * m.d - m.b * m.c;
  if (!det) return { x: dx, y: dy };
  return { x: (m.d * dx - m.c * dy) / det, y: (-m.b * dx + m.a * dy) / det };
}

interface Rec { px: any; sx?: [number, number]; sy?: [number, number]; alpha?: [number, number]; rend?: [boolean, boolean] }

/**
 * Registro de deshacer de UN fotograma. El cliente reescribe la posición cada fotograma pero NO la escala, el alpha
 * ni (quizá) `renderable`: esas se aplican en absoluto (base × valor), restaurando antes lo escrito el fotograma anterior.
 * Solo se restaura si el sprite sigue teniendo exactamente el valor que escribimos; si no, el cliente lo reescribió
 * (o reutilizó el nodo para otro objeto) y se deja en paz. Nada se guarda entre fotogramas salvo este registro.
 */
export class FrameUndo {
  #recs: Rec[] = [];
  #cur = new Map<any, Rec>();

  #rec(px: any): Rec {
    let r = this.#cur.get(px);
    if (!r) { r = { px }; this.#cur.set(px, r); this.#recs.push(r); }
    return r;
  }

  /** Multiplica la escala (absoluta: base × s). */
  scale(px: any, s: number) {
    const r = this.#rec(px);
    if (!r.sx) {
      const bx = px.scale.x, by = px.scale.y;
      px.scale.x = bx * s; px.scale.y = by * s;
      r.sx = [bx, px.scale.x]; r.sy = [by, px.scale.y];
    }
  }
  alpha(px: any, a: number) {
    const r = this.#rec(px);
    if (!r.alpha) { const b = px.alpha; px.alpha = b * a; r.alpha = [b, px.alpha]; }
  }
  hide(px: any) {
    const r = this.#rec(px);
    if (!r.rend) { const b = px.renderable; px.renderable = false; r.rend = [b, false]; }
  }

  /** Devuelve lo escrito el fotograma anterior (solo si sigue intacto). */
  undo() {
    for (const r of this.#recs) {
      const px = r.px;
      if (!px || px.destroyed) continue;
      if (r.sx && px.scale.x === r.sx[1]) px.scale.x = r.sx[0];
      if (r.sy && px.scale.y === r.sy[1]) px.scale.y = r.sy[0];
      if (r.alpha && px.alpha === r.alpha[1]) px.alpha = r.alpha[0];
      if (r.rend && px.renderable === r.rend[1]) px.renderable = r.rend[0];
    }
    this.#recs = [];
    this.#cur.clear();
  }
}
