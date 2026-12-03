/**
 * `ctx.net` de los módulos. Con host (Habbui Studio) las peticiones las hace el service worker de la extensión, solo a los
 * hosts que el módulo declara en `network` y el usuario aceptó al instalarlo; el user script de cada módulo trae una
 * capacidad `net` de un solo uso que el SDK reclama al recibir el elemento de la cola. Con host y sin respaldo nunca se
 * usa el `fetch` de la página. Sin host (userscripts, otras extensiones, playground) se usa el `fetch` de la página, con
 * su CSP y su CORS: ahí normalmente no sirve en habbo.*.
 */
import { isNetworkHost } from './modules-peek';

export type NetMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface NetRequestInit {
  method?: NetMethod;
  headers?: Record<string, string>;
  /** Texto: se manda tal cual. Objeto o lista: JSON.stringify, y `content-type` es application/json si no se indica. */
  body?: string | Record<string, unknown> | unknown[];
  /** 1000..30000, por defecto 15000. */
  timeoutMs?: number;
  /** true: Studio añade `Authorization: Bearer <secreto del módulo para el host de la URL>`. Con un `authorization` propio → `net-header`. */
  auth?: boolean;
}

/** Estado de un secreto guardado por Studio: nunca el valor. */
export interface NetSecretStatus { present: boolean; expiresAt: number | null }

export interface NetAuthorizeOptions {
  /** Host declarado al que quedará ligado el secreto. */
  host: string;
  /** URL https en exactamente ese host (ruta y query las elige el módulo). Studio añade `redirect_uri` y `state`. */
  url: string;
}

export interface NetResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly statusText: string;
  readonly url: string;
  readonly headers: { get(name: string): string | null; entries(): Array<[string, string]> };
  text(): Promise<string>;
  /** `JSON.parse(text)`: lanza SyntaxError si no es JSON. */
  json<T = unknown>(): Promise<T>;
}

export interface NetApi {
  /** Un estado HTTP de error NO rechaza: resuelve con `ok: false`. Solo los fallos de red o de política rechazan con `NetError`. */
  fetch(url: string, init?: NetRequestInit): Promise<NetResponse>;
  /** Abre el inicio de sesión del sitio en una ventana de Chrome; el token va directo a Studio. Resuelve con el nuevo estado. */
  authorize(opts: NetAuthorizeOptions): Promise<NetSecretStatus>;
  /** Si Studio guarda un secreto vigente para `host`. */
  secret(host: string): Promise<NetSecretStatus>;
  /** Borra el secreto de `host` (cerrar sesión). */
  forget(host: string): Promise<void>;
}

export type NetErrorCode =
  | 'net-unavailable' | 'forbidden' | 'net-host' | 'net-url' | 'net-method' | 'net-header' | 'net-body'
  | 'net-too-large' | 'net-timeout' | 'net-redirect' | 'net-failed' | 'rate-limited' | 'net-busy' | 'net-cancelled' | 'stale'
  | 'net-no-secret' | 'net-auth-busy' | 'net-auth-cancelled' | 'net-auth-failed';

export class NetError extends Error {
  /**
   * Motivo corto y saneado de un fallo (p. ej. de `net-auth-failed`), solo para diagnóstico.
   * Los módulos NO deben ramificar según él: sus valores pueden cambiar. Mira `code`.
   */
  readonly detail?: string;
  constructor(readonly code: NetErrorCode, message?: string, detail?: string) {
    super(message ?? code);
    this.name = 'NetError';
    if (typeof detail === 'string' && detail.length <= 200) this.detail = detail;
  }
}

/** Formato entre el SDK y el service worker de Studio. */
export interface NetWireRequest { url: string; method: NetMethod; headers: Array<[string, string]>; body: string | null; timeoutMs: number; auth: boolean }
export interface NetWireResponse { status: number; statusText: string; url: string; headers: Array<[string, string]>; body: string }

/** Respaldo de red que trae el user script de un módulo (lo implementa Studio). */
export interface NetBackend {
  fetch(req: NetWireRequest): Promise<NetWireResponse>;
  authorize(opts: NetAuthorizeOptions): Promise<NetSecretStatus>;
  secret(host: string): Promise<NetSecretStatus>;
  forget(host: string): Promise<void>;
}

/** Lo que se necesita de un elemento de la cola para reclamar su red. */
export interface NetItem { id: string; net?: { claim(): NetBackend } }

const METHODS: readonly string[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'];
const CODES: readonly string[] = [
  'net-unavailable', 'forbidden', 'net-host', 'net-url', 'net-method', 'net-header', 'net-body',
  'net-too-large', 'net-timeout', 'net-redirect', 'net-failed', 'rate-limited', 'net-busy', 'net-cancelled', 'stale',
  'net-no-secret', 'net-auth-busy', 'net-auth-cancelled', 'net-auth-failed',
];
const MAX_URL = 2048;
const MAX_RESPONSE = 2 * 1024 * 1024;
const UNAVAILABLE_MSG = 'Studio no ha dado red a este módulo: recarga el juego';
const NO_STUDIO_MSG = 'no hay Studio: no hay sesiones guardadas';

const toNetError = (e: unknown): NetError => {
  if (e instanceof NetError) return e;
  const m = e instanceof Error ? e.message : String(e);
  const d = (e as { detail?: unknown } | null)?.detail;
  return new NetError(CODES.includes(m) ? (m as NetErrorCode) : 'net-failed', undefined, typeof d === 'string' ? d : undefined);
};

/** Valida y normaliza una petición. Pura: no toca la red. `network` son los hosts que declara el módulo. */
export function normalizeNetRequest(url: unknown, init: NetRequestInit | undefined, network: readonly string[] | undefined): NetWireRequest {
  if (typeof url !== 'string' || url.length > MAX_URL) throw new NetError('net-url', 'URL no válida');
  let u: URL;
  try { u = new URL(url); } catch { throw new NetError('net-url', 'URL no válida'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port !== '') throw new NetError('net-url', 'solo https, sin usuario y en el puerto por defecto');
  const host = u.hostname.toLowerCase();
  if (!isNetworkHost(host) || !network?.includes(host)) throw new NetError('net-host', `el módulo no declara «${host}» en network`);
  u.hash = '';

  const method = String(init?.method ?? 'GET').toUpperCase();
  if (!METHODS.includes(method)) throw new NetError('net-method', `método no permitido: ${method}`);

  let body: string | null = null;
  const b = init?.body;
  const hasBody = b !== undefined && b !== null;
  if (hasBody) {
    if (method === 'GET' || method === 'HEAD') throw new NetError('net-method', `${method} no admite cuerpo`);
    if (typeof b === 'string') body = b;
    else if (typeof b === 'object') { try { body = JSON.stringify(b); } catch { throw new NetError('net-body', 'el cuerpo no se puede pasar a JSON'); } }
    else throw new NetError('net-body', 'cuerpo no válido');
  }

  const headers: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const [k, v] of Object.entries(init?.headers ?? {})) {
    const name = k.toLowerCase();
    if (typeof v !== 'string' || seen.has(name)) throw new NetError('net-header', `cabecera no válida: ${k}`);
    seen.add(name);
    headers.push([name, v]);
  }
  if (hasBody && typeof b === 'object' && !seen.has('content-type')) headers.push(['content-type', 'application/json']);

  const t = init?.timeoutMs;
  const timeoutMs = typeof t === 'number' && Number.isFinite(t) ? Math.min(30000, Math.max(1000, t)) : 15000;
  return { url: u.href, method: method as NetMethod, headers, body, timeoutMs, auth: init?.auth === true };
}

function makeResponse(w: NetWireResponse): NetResponse {
  const entries: Array<[string, string]> = w.headers.map(([k, v]) => [k.toLowerCase(), v]);
  const text = w.body;
  return {
    status: w.status,
    ok: w.status >= 200 && w.status < 300,
    statusText: w.statusText,
    url: w.url,
    headers: {
      get: (name) => entries.find(([k]) => k === name.toLowerCase())?.[1] ?? null,
      entries: () => entries.map(([k, v]) => [k, v]),
    },
    text: () => Promise.resolve(text),
    json: () => { try { return Promise.resolve(JSON.parse(text)); } catch (e) { return Promise.reject(e); } },
  };
}

async function readCapped(r: Response): Promise<string> {
  const len = Number(r.headers.get('content-length'));
  if (Number.isFinite(len) && len > MAX_RESPONSE) throw new NetError('net-too-large');
  if (!r.body) {
    const t = await r.text();
    if (new TextEncoder().encode(t).length > MAX_RESPONSE) throw new NetError('net-too-large');
    return t;
  }
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_RESPONSE) { void reader.cancel().catch(() => {}); throw new NetError('net-too-large'); }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return new TextDecoder().decode(all);
}

/** Sin host: el `fetch` de la página, sin credenciales ni redirecciones. */
async function pageFetch(w: NetWireRequest): Promise<NetWireResponse> {
  const timedOut = (e: unknown) => (e as Error)?.name === 'TimeoutError';
  let r: Response;
  try {
    r = await globalThis.fetch(w.url, {
      method: w.method,
      headers: w.headers,
      body: w.body ?? undefined,
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(w.timeoutMs),
    });
  } catch (e) { throw new NetError(timedOut(e) ? 'net-timeout' : 'net-failed'); }
  if (r.type === 'opaqueredirect' || r.status === 0) throw new NetError('net-redirect');
  let body = '';
  try { if (w.method !== 'HEAD') body = await readCapped(r); }
  catch (e) { throw e instanceof NetError ? e : new NetError(timedOut(e) ? 'net-timeout' : 'net-failed'); }
  return { status: r.status, statusText: r.statusText, url: w.url, headers: [...r.headers.entries()], body };
}

const checkStatus = (s: unknown): NetSecretStatus => {
  const o = s as NetSecretStatus | undefined;
  if (!o || typeof o.present !== 'boolean') throw new NetError('net-failed');
  return { present: o.present, expiresAt: o.present && typeof o.expiresAt === 'number' ? o.expiresAt : null };
};

export class ModuleNet {
  #backends = new Map<string, NetBackend>();
  #claimErr = new Set<string>();

  /** Reclama la capacidad del elemento de la cola ENSEGUIDA (antes de esperar nada): solo se puede una vez. */
  claim(item: NetItem): void {
    const id = item.id;
    if (!item.net) return; // si ya hubo respaldo se conserva: un elemento sin él no puede degradar la red
    try {
      const b = item.net.claim();
      if (!b || typeof b.fetch !== 'function' || typeof b.authorize !== 'function' || typeof b.secret !== 'function' || typeof b.forget !== 'function') throw new Error('respaldo inválido');
      this.#backends.set(id, b);
      this.#claimErr.delete(id);
    } catch { this.#claimErr.add(id); }
  }

  /** Quita el respaldo de un elemento descartado de la cola. */
  discard(id: string): void { this.#backends.delete(id); this.#claimErr.delete(id); }

  /** Desinstalación. */
  drop(id: string): void { this.discard(id); }

  /** El `ctx.net` de un módulo. `onCleanup` registra la limpieza que cancela lo pendiente al desactivarlo. */
  api(id: string, def: { network?: string[] }, host: boolean, onCleanup: (fn: () => void) => void): NetApi {
    const pending = new Set<(e: NetError) => void>();
    onCleanup(() => { for (const cancel of [...pending]) cancel(new NetError('net-cancelled')); pending.clear(); });

    // Con host exige respaldo (nunca el `fetch` de la página); sin host devuelve null.
    const backend = (): NetBackend | null => {
      if (!host) return null;
      if (this.#claimErr.has(id)) throw new NetError('forbidden', 'red ya reclamada por otro código');
      const b = this.#backends.get(id);
      if (!b) throw new NetError('net-unavailable', UNAVAILABLE_MSG);
      return b;
    };
    const needBackend = (): NetBackend => {
      const b = backend();
      if (!b) throw new NetError('net-unavailable', NO_STUDIO_MSG);
      return b;
    };
    const guard = <T>(run: () => Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
      let done = false;
      const cancel = (e: NetError) => { if (!done) { done = true; reject(e); } };
      pending.add(cancel);
      let p: Promise<T>;
      try { p = run(); } catch (e) { p = Promise.reject(e); }
      p.then(
        (v) => { pending.delete(cancel); if (!done) { done = true; resolve(v); } },
        (e) => { pending.delete(cancel); if (!done) { done = true; reject(toNetError(e)); } },
      );
    });
    const declared = (h: unknown): string => {
      if (!isNetworkHost(h)) throw new NetError('net-url', 'host no válido');
      if (!def.network?.includes(h)) throw new NetError('net-host', `el módulo no declara «${h}» en network`);
      return h;
    };

    return {
      fetch: (url, init) => guard(async () => {
        const wire = normalizeNetRequest(url, init, def.network);
        const b = backend();
        if (!b) {
          if (wire.auth) throw new NetError('net-unavailable', NO_STUDIO_MSG);
          return makeResponse(await pageFetch(wire));
        }
        const res = await b.fetch(wire);
        if (!res || typeof res.status !== 'number' || typeof res.body !== 'string' || !Array.isArray(res.headers)) throw new NetError('net-failed');
        return makeResponse(res);
      }),
      authorize: (opts) => guard(async () => {
        const b = needBackend();
        const hostName = declared(opts?.host);
        let u: URL;
        try { u = new URL(opts.url); } catch { throw new NetError('net-url', 'URL no válida'); }
        if (opts.url.length > MAX_URL || u.protocol !== 'https:' || u.hostname.toLowerCase() !== hostName || u.port !== '' || u.username || u.password) throw new NetError('net-url', 'la URL tiene que ser https y estar en el host indicado');
        return checkStatus(await b.authorize({ host: hostName, url: opts.url }));
      }),
      secret: (h) => guard(async () => { const b = needBackend(); return checkStatus(await b.secret(declared(h))); }),
      forget: (h) => guard(async () => { const b = needBackend(); await b.forget(declared(h)); }),
    };
  }
}
