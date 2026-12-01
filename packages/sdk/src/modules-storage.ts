/**
 * `ctx.storage` de los módulos. Sin host (userscripts, otras extensiones, playground) es el localStorage de la página con
 * el prefijo `habbui:<id>:`, como siempre. Con host (Habbui Studio) vive en la extensión: el user script de cada módulo
 * trae una capacidad `storage` de un solo uso que el SDK reclama al recibir el elemento de la cola; con ella se lee todo
 * el almacén del módulo antes de `setup` (así `get` sigue siendo síncrono) y las escrituras se agrupan y se mandan
 * después. Si hay respaldo y falla la carga, el módulo no arranca: nunca se vuelve a localStorage.
 */

/** Respaldo de almacenamiento que trae el user script de un módulo (lo implementa Studio). */
export interface StorageBackend {
  load(legacy?: Record<string, string>): Promise<{ store: Record<string, string>; accepted: string[] }>;
  write(entries: Record<string, string | null>): Promise<void>;
}

export interface StorageApi { get<T>(key: string, fallback: T): T; set(key: string, value: unknown): void }

/** Lo que se necesita de un elemento de la cola para reclamar su almacenamiento. */
export interface StorageItem { id: string; storage?: { claim(): StorageBackend } }

const MAX_KEY = 128;
const MAX_VALUE = 64 * 1024;
const FLUSH_MS = 200;
const RETRY_MS = [2000, 4000, 8000];
const LOAD_TIMEOUT = 5000;
const WRITE_TIMEOUT = 10_000;
/** Espacios de nombres propios del SDK en `habbui:*`: un módulo con ese id no puede reclamarlos como suyos. */
const SDK_NS = ['modules', 'installed', 'moved', 'migrated', 'migrate', 'menu', 'hidden', 'packetinfo', 'module'];
const ID_RE = /^[\w.-]{1,64}$/;

const STALE_MSG = 'No se pudo leer el almacenamiento del módulo: Habbui Studio se ha actualizado, recarga el juego';
const LOAD_MSG = 'No se pudo leer el almacenamiento del módulo: recarga el juego';

interface Store {
  cache: Map<string, string>;
  dirty: Map<string, string | null>;
  ready: Promise<void>;
  inflight?: Promise<void>;
  timer?: ReturnType<typeof setTimeout>;
  retries: number;
  quotaToasted?: boolean;
}

const code = (e: unknown) => (e instanceof Error ? e.message : String(e));

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** El almacenamiento de siempre: localStorage con prefijo por módulo. */
export function localStorageStorage(id: string): StorageApi {
  return {
    get: (k, fallback) => { try { const v = localStorage.getItem(`habbui:${id}:${k}`); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set: (k, v) => localStorage.setItem(`habbui:${id}:${k}`, JSON.stringify(v)),
  };
}

/** Claves antiguas `habbui:<id>:*` de un módulo, para migrarlas al almacén de la extensión. */
function collectLegacy(id: string): Record<string, string> {
  if (!ID_RE.test(id) || SDK_NS.includes(id)) { console.warn(`[habbui] «${id}»: id no apto para migrar sus ajustes antiguos de localStorage`); return {}; }
  const prefix = `habbui:${id}:`, out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) { const v = localStorage.getItem(k); if (v != null) out[k.slice(prefix.length)] = v; }
    }
  } catch { /* sin acceso */ }
  return out;
}

export class ModuleStorage {
  #backends = new Map<string, StorageBackend>();
  #claimErr = new Set<string>();
  #stores = new Map<string, Store>();
  #hooked = false;
  #toast: (msg: string) => void;
  constructor(toast: (msg: string) => void = () => {}) { this.#toast = toast; }

  /** Reclama la capacidad del elemento de la cola ENSEGUIDA (antes de esperar nada): solo se puede una vez. */
  claim(item: StorageItem): void {
    const id = item.id;
    if (!item.storage) {
      if (!this.#backends.has(id)) console.warn(`[habbui] el módulo «${id}» no trae almacenamiento de Studio: se usa localStorage`);
      return; // si ya hubo respaldo se conserva: un elemento sin él no puede degradar el almacenamiento
    }
    try {
      const b = item.storage.claim();
      if (!b || typeof b.load !== 'function' || typeof b.write !== 'function') throw new Error('respaldo inválido');
      this.#backends.set(id, b);
      this.#claimErr.delete(id);
    } catch { this.#claimErr.add(id); }
  }

  /** Quita el respaldo de un elemento descartado de la cola. */
  discard(id: string): void { this.#backends.delete(id); this.#claimErr.delete(id); }

  /** Desinstalación: se pierden la caché y las escrituras pendientes. */
  drop(id: string): void {
    const s = this.#stores.get(id);
    if (s?.timer !== undefined) clearTimeout(s.timer);
    this.#stores.delete(id);
    this.discard(id);
  }

  /** Adelanta la carga para que el viaje a la extensión se solape con el resto del arranque. */
  prefetch(id: string): void {
    if (this.#backends.has(id) && !this.#claimErr.has(id)) this.preload(id).catch(() => {});
  }

  preload(id: string): Promise<void> {
    const have = this.#stores.get(id);
    if (have) return have.ready;
    const backend = this.#backends.get(id);
    if (!backend) return Promise.reject(new Error('sin almacenamiento'));
    this.#hook();
    const store: Store = { cache: new Map(), dirty: new Map(), retries: 0, ready: undefined as unknown as Promise<void> };
    store.ready = (async () => {
      const legacy = collectLegacy(id);
      const res = await backend.load(legacy);
      if (!res || typeof res.store !== 'object' || !res.store || !Array.isArray(res.accepted)) throw new Error('respuesta inválida');
      for (const [k, v] of Object.entries(res.store)) if (typeof v === 'string') store.cache.set(k, v);
      const prefix = `habbui:${id}:`;
      const rejected: string[] = [];
      for (const k of Object.keys(legacy)) {
        if (res.accepted.includes(k)) { try { localStorage.removeItem(prefix + k); } catch { /* sin acceso */ } }
        else rejected.push(k);
      }
      if (rejected.length) console.warn(`[habbui] «${id}»: ${rejected.length} ajuste(s) antiguos no caben en el almacén de Studio y siguen en localStorage:`, rejected);
    })();
    this.#stores.set(id, store);
    store.ready.catch(() => { if (this.#stores.get(id) === store) this.#stores.delete(id); });
    return store.ready;
  }

  /**
   * El almacenamiento que ve el módulo al arrancar. Sin host, o con un módulo sin respaldo (integrado, o con el `wrap`
   * antiguo), es localStorage. Con respaldo se espera a la carga y, si falla, LANZA: nunca hay vuelta a localStorage.
   */
  async open(id: string, host: boolean): Promise<StorageApi> {
    if (!host) return localStorageStorage(id);
    if (this.#claimErr.has(id)) throw new Error('almacenamiento ya reclamado por otro código');
    if (!this.#backends.has(id)) {
      if (this.#stores.has(id)) throw new Error(LOAD_MSG);
      return localStorageStorage(id);
    }
    try { await withTimeout(this.preload(id), LOAD_TIMEOUT); }
    catch (e) { console.error(`[habbui] almacenamiento de «${id}»`, e); throw new Error(code(e) === 'stale' ? STALE_MSG : LOAD_MSG); }
    return this.#extStorage(id);
  }

  #extStorage(id: string): StorageApi {
    return {
      get: (k, fallback) => {
        const v = this.#stores.get(id)?.cache.get(k);
        if (v === undefined) return fallback;
        try { return JSON.parse(v); } catch { return fallback; }
      },
      set: (k, value) => {
        const s = this.#stores.get(id);
        const json = JSON.stringify(value);
        if (k.length > MAX_KEY || (json !== undefined && json.length > MAX_VALUE)) {
          const e = new Error(k.length > MAX_KEY ? 'clave demasiado larga (máximo 128)' : 'valor demasiado grande (máximo 64 KB)');
          e.name = 'QuotaExceededError';
          throw e;
        }
        if (!s) return;
        if (json === undefined) { s.cache.delete(k); s.dirty.set(k, null); }
        else { s.cache.set(k, json); s.dirty.set(k, json); }
        this.#schedule(id, FLUSH_MS);
      },
    };
  }

  #schedule(id: string, ms: number) {
    const s = this.#stores.get(id);
    if (!s || s.timer !== undefined) return;
    s.timer = setTimeout(() => { s.timer = undefined; void this.#flush(id); }, ms);
  }

  /** Una sola escritura en vuelo por módulo: el orden se conserva y gana la última. */
  #flush(id: string): Promise<void> | undefined {
    const s = this.#stores.get(id), backend = this.#backends.get(id);
    if (!s || !backend || s.inflight || !s.dirty.size) return undefined;
    const batch = Object.fromEntries(s.dirty);
    s.dirty.clear();
    s.inflight = (async () => {
      let next: number | undefined;
      try {
        await withTimeout(Promise.resolve().then(() => backend.write(batch)), WRITE_TIMEOUT);
        s.retries = 0;
        if (s.dirty.size) next = 0;
      } catch (e) {
        const c = code(e);
        if (c === 'quota') {
          if (!s.quotaToasted) { s.quotaToasted = true; this.#toast(`«${id}»: no cabe más en el almacenamiento del módulo (1 MB); los cambios solo valen en esta sesión`); }
        } else if (['rate-limited', 'stale', 'sin respuesta', 'timeout'].includes(c)) {
          for (const [k, v] of Object.entries(batch)) if (!s.dirty.has(k)) s.dirty.set(k, v);
          if (s.retries < RETRY_MS.length) next = RETRY_MS[s.retries++];
          else console.error(`[habbui] «${id}»: no se pudo guardar (${c}); se reintentará con el próximo cambio`);
        } else console.error(`[habbui] «${id}»: no se pudo guardar (${c})`);
      } finally { s.inflight = undefined; }
      if (next !== undefined && s.dirty.size && this.#stores.get(id) === s) this.#schedule(id, next);
    })();
    return s.inflight;
  }

  /** Manda ya lo pendiente de todos los módulos (al ocultar o cerrar la página). */
  flushAll(): void {
    for (const [id, s] of this.#stores) {
      if (s.timer !== undefined) { clearTimeout(s.timer); s.timer = undefined; }
      void this.#flush(id);
    }
  }

  #hook() {
    if (this.#hooked) return;
    this.#hooked = true;
    const g = globalThis as any;
    g.addEventListener?.('pagehide', () => this.flushAll());
    g.document?.addEventListener?.('visibilitychange', () => { if (g.document.visibilityState === 'hidden') this.flushAll(); });
  }
}
