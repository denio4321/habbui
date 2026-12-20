/**
 * Elige un punto del canvas donde "aparcar" el último movimiento del ratón que ve el juego: un punto sin ningún objeto
 * de la sala debajo y sin interfaz del juego encima. Puro (sin DOM ni Pixi): lo usa la sala y lo prueban los tests.
 * @internal
 */
export interface Box { x: number; y: number; width: number; height: number }
export interface ParkInput {
  /** Rectángulo del canvas en coordenadas de cliente. */
  rect: { left: number; top: number; width: number; height: number };
  /** Cliente -> global de Pixi. */
  toGlobal(clientX: number, clientY: number): { x: number; y: number };
  /** Cajas globales de las piezas de la sala. */
  roomBoxes: readonly Box[];
  /** ¿Hay algo dibujado encima de la sala en este punto global? Sin esto solo valen los puntos que `prefer` acepta. */
  covered?(g: { x: number; y: number }): boolean;
}
export interface ParkPoint { clientX: number; clientY: number }

const COLS = 12, ROWS = 8, PAD = 2, EDGE_INSET = 4, MAX_COVERED = 8;

/** @internal */
export function findParkPoint(input: ParkInput, prefer?: (clientX: number, clientY: number) => boolean): ParkPoint | null {
  const { rect, toGlobal, roomBoxes, covered } = input;
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  const grid: ParkPoint[] = [];
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    grid.push({ clientX: rect.left + ((c + 0.5) * rect.width) / COLS, clientY: rect.top + ((r + 0.5) * rect.height) / ROWS });
  }
  const edges: ParkPoint[] = [];
  for (const f of [0.25, 0.5, 0.75]) {
    edges.push({ clientX: rect.left + EDGE_INSET, clientY: rect.top + rect.height * f });
    edges.push({ clientX: rect.left + rect.width - EDGE_INSET, clientY: rect.top + rect.height * f });
  }
  const all = [...grid, ...edges];
  const pref = new Set<ParkPoint>();
  if (prefer) for (const p of all) { let ok = false; try { ok = !!prefer(p.clientX, p.clientY); } catch { /* sin preferencia */ } if (ok) pref.add(p); }
  const order: ParkPoint[] = [...pref];
  for (const p of edges) if (!pref.has(p)) order.push(p);
  for (const p of grid) if (!pref.has(p)) order.push(p);
  let asked = 0;
  for (const p of order) {
    if (!covered && !pref.has(p)) continue;
    const g = toGlobal(p.clientX, p.clientY);
    if (roomBoxes.some((b) => g.x >= b.x - PAD && g.x <= b.x + b.width + PAD && g.y >= b.y - PAD && g.y <= b.y + b.height + PAD)) continue;
    if (covered) {
      if (asked >= MAX_COVERED) return null;
      asked++;
      if (covered(g)) continue;
    }
    return p;
  }
  return null;
}
