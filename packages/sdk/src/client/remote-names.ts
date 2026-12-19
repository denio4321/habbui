/**
 * Nombres de paquetes desde Sulek, como hace G-Earth: se piden por la versión del cliente
 * (`https://api.sulek.dev/releases/<versión>/messages`) y se guardan en caché.
 *
 * Sulek registra las builds del cliente HTML5 (`…_classic-js-…`) con todos sus nombres, y los headers cambian en
 * cada build: por eso mandan sobre cualquier tabla escrita a mano. Una respuesta vacía se vuelve a pedir pasadas unas horas; una con nombres
 * se guarda para siempre (los headers no cambian dentro de una build).
 *
 * Sulek no manda cabeceras CORS: desde una página normal `fetch` falla. Habbui Studio lo pide desde su service
 * worker y lo expone como `globalThis.__habbuiFetch`; fuera de Studio, pasa tu propio `fetch`.
 */
import type { PacketInfoJSON } from '../protocol/packetinfo';

export type TextFetch = (url: string) => Promise<string>;

export const SULEK_API_URL = 'https://api.sulek.dev/releases/$hotelversion$/messages';
const CACHE_PREFIX = 'habbui:packetinfo:sulek:';
const RETRY_EMPTY_MS = 6 * 60 * 60 * 1000;

export interface RemoteNamesOptions {
  /** Cómo descargar el JSON. Por defecto `globalThis.__habbuiFetch` (Studio) o `fetch`. */
  fetch?: TextFetch;
  /** Dónde guardar la caché. Por defecto `localStorage`; `null` para no guardar. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

const defaultFetch: TextFetch = (url) => {
  const g = globalThis as { __habbuiFetch?: TextFetch };
  if (typeof g.__habbuiFetch === 'function') return g.__habbuiFetch(url);
  return fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))));
};

/** Mismo recorte que G-Earth: `ChatMessageEvent` → `Chat`, `PongMessageComposer` → `Pong`. */
const stripName = (n: string) => n.replace(/(((Message)?Composer)|((Message)?Event))$/, '');

export function parseSulek(json: unknown): PacketInfoJSON[] {
  const m = (json as { messages?: { incoming?: unknown[]; outgoing?: unknown[] } })?.messages;
  const out: PacketInfoJSON[] = [];
  const add = (list: unknown[] | undefined, direction: 'in' | 'out') => {
    for (const x of list ?? []) {
      const o = x as { id?: unknown; name?: unknown };
      if (typeof o.id === 'number' && typeof o.name === 'string' && o.name) out.push({ direction, id: o.id, name: stripName(o.name) });
    }
  };
  add(m?.incoming, 'in');
  add(m?.outgoing, 'out');
  return out;
}

/** Nombres de Sulek para una versión del cliente. Nunca lanza: si algo falla, devuelve []. */
export async function loadSulekPacketInfo(hotelVersion: string, opts: RemoteNamesOptions = {}): Promise<PacketInfoJSON[]> {
  if (!hotelVersion) return [];
  const storage = opts.storage === undefined ? (globalThis as { localStorage?: Storage }).localStorage ?? null : opts.storage;
  const key = CACHE_PREFIX + hotelVersion;
  try {
    const cached = storage?.getItem(key);
    if (cached) {
      const c = JSON.parse(cached) as { at: number; entries: PacketInfoJSON[] };
      if (c.entries.length || Date.now() - c.at < RETRY_EMPTY_MS) return c.entries;
    }
  } catch { /* caché rota: se vuelve a pedir */ }
  try {
    const text = await (opts.fetch ?? defaultFetch)(SULEK_API_URL.replace('$hotelversion$', encodeURIComponent(hotelVersion)));
    const entries = parseSulek(JSON.parse(text));
    try { storage?.setItem(key, JSON.stringify({ at: Date.now(), entries })); } catch { /* sin sitio */ }
    return entries;
  } catch {
    return [];
  }
}
