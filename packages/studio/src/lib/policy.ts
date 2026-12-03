/**
 * Reglas de confianza del service worker, sin tocar `chrome.*` para poder probarlas:
 * quién puede hablarle, qué URL descarga y qué instalaciones piden consentimiento.
 */
import { isNetworkHost, peekModule, peekNetwork } from 'habbui/modules/peek';
import { REGISTRY } from './registry';

export const HABBO_HOSTS = [
  'www.habbo.com', 'www.habbo.com.br', 'www.habbo.com.tr', 'www.habbo.de', 'www.habbo.es',
  'www.habbo.fi', 'www.habbo.fr', 'www.habbo.it', 'www.habbo.nl',
] as const;
export const HABBO_MATCHES = HABBO_HOSTS.map((h) => `https://${h}/*`);

/** Operaciones del RPC página → service worker. */
export const RPC_OPS = ['fetch', 'install', 'uninstall', 'list', 'checkUpdates', 'applyUpdate', 'status', 'openSettings', 'openWelcome'] as const;
export type RpcOp = (typeof RPC_OPS)[number];
export const isRpcOp = (op: unknown): op is RpcOp => typeof op === 'string' && (RPC_OPS as readonly string[]).includes(op);

/** Módulos integrados: un módulo de terceros no puede ocupar su id. */
export const RESERVED_IDS = ['packet-logger', 'packet-injector'];

export const MAX_SOURCE = 2 * 1024 * 1024;
export const MAX_BATCH = 50;
export const MAX_BATCH_TOTAL = 3 * 1024 * 1024; // el aviso de revisión se guarda en storage.session (10 MB)

export interface SenderLike { id?: string; url?: string; tab?: { id?: number }; frameId?: number; documentId?: string }

/** ¿Viene el mensaje de un content script de esta extensión, en una página de Habbo? */
export function isHabboSender(sender: SenderLike | undefined, runtimeId: string): boolean {
  if (!sender || !runtimeId || sender.id !== runtimeId || typeof sender.url !== 'string') return false;
  try {
    const u = new URL(sender.url);
    return u.protocol === 'https:' && (HABBO_HOSTS as readonly string[]).includes(u.hostname);
  } catch { return false; }
}

/** ¿Viene el mensaje de `install.html` (una página de esta extensión)? `installUrl` es `chrome.runtime.getURL('install.html')`. */
export function isInstallPageSender(sender: SenderLike | undefined, runtimeId: string, installUrl: string): boolean {
  if (!sender || !runtimeId || sender.id !== runtimeId || typeof sender.url !== 'string') return false;
  const u = sender.url;
  return u === installUrl || (u.startsWith(installUrl) && ['#', '?'].includes(u[installUrl.length]));
}

/** `habbui:fetch` solo admite la tabla de nombres de Sulek. */
export function isAllowedFetchUrl(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === 'api.sulek.dev' && !u.username && !u.password && u.pathname.startsWith('/releases/');
  } catch { return false; }
}

export type Kind = 'url' | 'file' | 'paste' | 'catalog';
export interface ParsedItem { source?: string; origin: string; kind: Kind; url?: string }
export interface ParsedRequest { batch: boolean; items: ParsedItem[] }

/** Orígenes `http:` que esta build admite: solo los registros de desarrollo (vacío en la build de la tienda). */
const DEV_HTTP_ORIGINS = REGISTRY.map((c) => c.origin).filter((o) => o.startsWith('http:'));

/**
 * URL https normalizada (sin credenciales ni fragmento), o undefined. Lo que se guarda y se compara es siempre esto.
 * `http:` solo vale para los orígenes de `httpOrigins` (el Market local de `npm run dev`).
 */
export function normalizeUrl(u: unknown, httpOrigins: readonly string[] = DEV_HTTP_ORIGINS): string | undefined {
  try {
    if (typeof u !== 'string') return undefined;
    const x = new URL(u);
    if (x.username || x.password) return undefined;
    if (x.protocol !== 'https:' && !(x.protocol === 'http:' && httpOrigins.includes(x.origin))) return undefined;
    x.hash = '';
    return x.href;
  } catch { return undefined; }
}

/** Texto de la página para mostrar: sin caracteres de control ni de dirección, recortado. */
export function sanitizeText(raw: unknown, max = 60): string {
  const s = (typeof raw === 'string' ? raw : '').replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim();
  return s.length > max ? `${s.slice(0, max - 3)}…` : s;
}

/** Etiqueta fija y limpia de un nombre de archivo que dice la página (solo texto, sin controles, truncado). */
export function sanitizeFileName(raw: unknown): string {
  const s = (typeof raw === 'string' ? raw : '').replace(/^archivo\s+/i, '').replace(/[«»]/g, '').replace(/[\\]+/g, '/').split('/').pop()!;
  return sanitizeText(s, 60);
}

/** Cuánto pesa lo que se guarda por módulo; quién mande el código no decide el texto del origen. */
export const LABEL_PASTE = 'Código pegado';
export const LABEL_MIGRATED = 'Migrado de la versión anterior';
export const fileLabel = (name: string) => (name ? `Archivo «${name}»` : 'Archivo');

const KINDS: Kind[] = ['url', 'file', 'paste', 'catalog'];

/**
 * Valida lo que manda la página. Nada de esto es de fiar: solo fija la forma. El código que llega de la página
 * (pegado, archivo, migración) NUNCA conserva una URL ni un origen propio: así no hay nada que `checkUpdates` o
 * `applyUpdate` puedan descargar luego sin que el usuario lo haya visto, y la etiqueta que se enseña es fija.
 */
export function parseInstallRequest(req: any): ParsedRequest {
  const one = (r: any, inBatch: boolean): ParsedItem => {
    if (!r || typeof r !== 'object') throw new Error('petición de instalación inválida');
    const wantsUrl = r.kind === 'url' || r.kind === 'catalog';
    if (!inBatch && wantsUrl) {
      const url = normalizeUrl(r.url);
      if (!url) throw new Error('la URL tiene que empezar por https://');
      return { origin: url, kind: KINDS.includes(r.kind) ? r.kind : 'url', url };
    }
    if (typeof r.source !== 'string' || !r.source.trim()) throw new Error('falta el código del módulo');
    if (r.source.length > MAX_SOURCE) throw new Error('el módulo es demasiado grande (máximo 2 MB)');
    const isFile = r.kind === 'file' || (typeof r.origin === 'string' && r.origin.startsWith('archivo '));
    const kind: Kind = isFile ? 'file' : 'paste';
    const origin = inBatch ? LABEL_MIGRATED : isFile ? fileLabel(sanitizeFileName(r.origin)) : LABEL_PASTE;
    return { source: r.source, origin, kind };
  };
  if (Array.isArray(req?.batch)) {
    if (!req.batch.length) throw new Error('no hay módulos que migrar');
    if (req.batch.length > MAX_BATCH) throw new Error(`demasiados módulos a la vez (máximo ${MAX_BATCH})`);
    const items = req.batch.map((r: any) => one(r, true));
    if (items.reduce((n: number, i: ParsedItem) => n + (i.source?.length ?? 0), 0) > MAX_BATCH_TOTAL) throw new Error('los módulos suman demasiado código');
    return { batch: true, items };
  }
  return { batch: false, items: [one(req, false)] };
}

/** `a < b` para versiones `x.y.z`. */
export function versionLt(a: unknown, b: string): boolean {
  const pa = String(a ?? '').split('.').map((n) => parseInt(n, 10) || 0), pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) { if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0); }
  return false;
}

export interface ExistingRecord { origin?: string; url?: string; version?: string; size?: number; hash?: string; network?: string[] }
export interface ReviewItem {
  id: string; name: string; version?: string;
  origin: string; kind: Kind; url?: string;
  source: string; size: number; lines: number;
  updating: boolean; prevVersion?: string; prevSize?: number;
  /** Si ya había un módulo con este id de OTRA fuente: de dónde venía. Entonces no es una actualización, es una sustitución. */
  replacesOrigin?: string;
  /** ¿Hay que marcar la casilla de consentimiento? Lo decide el service worker, no la página. */
  needsConsent: boolean;
  /** Hosts que declara el código (`network` de register), ya validados, ordenados y sin repetir. */
  network: string[];
  /** Hosts de la versión instalada (`[]` si es de antes de `ctx.net`); ausente si no hay versión instalada. */
  prevNetwork?: string[];
  networkAdded: string[];
  networkRemoved: string[];
  /** ¿Hay que marcar la casilla de conexiones a otras webs? Solo si se añade algún host. Lo decide el service worker. */
  needsNetConsent: boolean;
  /** Huella SHA-256 (hex) del código que se instalaría y de la versión instalada, si la hay. */
  sha256: string;
  prevSha256?: string;
  /** Firmado por el Market (verificado por el service worker). `version` es la firmada. */
  signed?: { keyId: string; version: string; origin: string };
  /** Si no se pudo refrescar la lista de retirados: la fecha (`generatedAt`) de la última que se tiene. */
  revocationsStale?: string;
}

/**
 * Datos que ve el usuario en `install.html`. `downloaded` es verdadero solo si el service worker bajó el código él
 * mismo desde `url`: solo entonces cuenta la misma URL que la versión instalada. Nada es «oficial»: todo lo que no va
 * empaquetado en la extensión pasa por la misma revisión y la misma casilla. Código que
 * llega de la página (archivo, pegado, migración) siempre pide consentimiento.
 */
export function buildReviewItem(item: ParsedItem, source: string, downloaded: boolean, existing?: ExistingRecord, extra?: { sha256: string; signed?: ReviewItem['signed'] }): ReviewItem {
  const info = peekModule(source);
  if (!info.id) throw new Error('no se encontró el id del módulo: declara id: «…» como texto literal en Habbui.modules.register({ … })');
  if (!/^[\w.-]{1,64}$/.test(info.id)) throw new Error(`id no válido «${info.id.slice(0, 40)}»: usa letras, números, punto, guion y guion bajo (máximo 64)`);
  if (RESERVED_IDS.includes(info.id)) throw new Error(`el id «${info.id}» pertenece a un módulo integrado de Studio`);
  // Solo hay URL si el service worker bajó el código él mismo; si no, no se guarda ninguna.
  const url = downloaded ? normalizeUrl(item.url) : undefined;
  const net = peekNetwork(source);
  if ('error' in net) throw new Error(net.error);
  const updating = !!existing;
  const sameUrl = !!existing && !!url && normalizeUrl(existing.url) === url;
  // Una sustitución desde otra fuente no hereda lo concedido a la anterior: todos sus hosts cuentan como nuevos.
  const replacing = updating && !sameUrl;
  const prevNetwork = existing ? (existing.network ?? []) : undefined;
  const base = replacing ? [] : prevNetwork ?? [];
  const networkAdded = net.hosts.filter((h) => !base.includes(h));
  const networkRemoved = base.filter((h) => !net.hosts.includes(h));
  return {
    id: info.id, name: sanitizeText(info.name) || info.id, version: extra?.signed?.version ?? info.version,
    origin: item.origin, kind: downloaded ? item.kind : item.kind === 'file' ? 'file' : 'paste', url,
    source, size: source.length, lines: source.split('\n').length,
    updating, prevVersion: existing?.version, prevSize: existing?.size,
    replacesOrigin: updating && !sameUrl ? sanitizeText(existing!.url ?? existing!.origin, 120) || 'otra fuente' : undefined,
    needsConsent: !sameUrl,
    network: net.hosts, prevNetwork, networkAdded, networkRemoved, needsNetConsent: networkAdded.length > 0,
    sha256: extra?.sha256 ?? '', prevSha256: existing?.hash, signed: extra?.signed,
  };
}

// ---------- almacenamiento por módulo (`ctx.storage` bajo Studio) ----------

export const STORE_MAX_KEY = 128;
export const STORE_MAX_VALUE = 64 * 1024;
export const STORE_MAX_KEYS = 512;
export const STORE_MAX_MODULE = 1024 * 1024;
export const STORE_WRITE_WINDOW = 10_000;
export const STORE_WRITE_MAX = 50;
export const STORE_LOAD_WINDOW = 60_000;
export const STORE_LOAD_MAX = 20;

export interface ExternalSenderLike { id?: string; origin?: string; url?: string; tab?: { id?: number } }

/** ¿Viene el mensaje externo de una página de Habbo (no de otra extensión) con pestaña? */
export function isHabboPageSender(sender: ExternalSenderLike | undefined): boolean {
  if (!sender || sender.id !== undefined || typeof sender.origin !== 'string' || typeof sender.url !== 'string' || sender.tab?.id == null) return false;
  try {
    const ok = (s: string) => { const u = new URL(s); return u.protocol === 'https:' && (HABBO_HOSTS as readonly string[]).includes(u.hostname); };
    return ok(sender.origin) && ok(sender.url);
  } catch { return false; }
}

export interface StoreMessage {
  op: 'load' | 'write'; id: string; cap: string;
  /** `write`: clave → JSON o `null` para borrar. */
  entries?: Record<string, string | null>;
  /** `load`: claves antiguas de localStorage a migrar. */
  legacy?: Record<string, string>;
}

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** Fija la forma del mensaje. Lanza `forbidden` si no es de almacenamiento o no cuadra. */
export function parseStoreMessage(msg: any): StoreMessage {
  if (!msg || msg.type !== 'habbui:store' || (msg.op !== 'load' && msg.op !== 'write') || typeof msg.id !== 'string' || !msg.id
    || typeof msg.cap !== 'string' || !Array.isArray(msg.args)) throw new Error('forbidden');
  const a = msg.args[0];
  if (msg.op === 'write') {
    if (!isPlain(a) || !Object.values(a).every((v) => v === null || typeof v === 'string')) throw new Error('forbidden');
    return { op: 'write', id: msg.id, cap: msg.cap, entries: a as Record<string, string | null> };
  }
  const legacy = a === undefined || a === null ? undefined : (a as any).legacy;
  if (legacy !== undefined && (!isPlain(legacy) || !Object.values(legacy).every((v) => typeof v === 'string'))) throw new Error('forbidden');
  return { op: 'load', id: msg.id, cap: msg.cap, legacy: legacy as Record<string, string> | undefined };
}

// ---------- habbui:net (proxy de red del módulo) ----------

export const NET_MAX_REQUEST = 256 * 1024;
export const NET_MAX_RESPONSE = 2 * 1024 * 1024;
export const NET_TIMEOUT_MIN = 1000;
export const NET_TIMEOUT_MAX = 30_000;
export const NET_TIMEOUT_DEFAULT = 15_000;
export const NET_WINDOW = 10_000;
export const NET_MAX = 30;
export const NET_CONCURRENCY = 4;
export const NET_CONCURRENCY_MODULE = 8;
export const NET_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;
export type NetMethodName = (typeof NET_METHODS)[number];
export const NET_OPS = ['fetch', 'authorize', 'secret', 'forget'] as const;
export type NetOp = (typeof NET_OPS)[number];

const NET_HEADER_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const NET_HEADERS_OK = new Set(['accept', 'accept-language', 'authorization', 'content-type', 'if-match', 'if-none-match', 'if-modified-since', 'cache-control']);
/** ¿Puede el módulo mandar esta cabecera (nombre ya en minúsculas)? */
export function isAllowedRequestHeader(name: string): boolean {
  if (NET_HEADERS_OK.has(name)) return true;
  return /^x-[a-z0-9-]+$/.test(name) && !name.startsWith('x-forwarded-') && name !== 'x-real-ip' && !name.startsWith('x-habbui-');
}
const NET_RESPONSE_HEADERS = new Set(['content-type', 'content-length', 'content-language', 'cache-control', 'expires', 'last-modified', 'etag', 'retry-after', 'date', 'x-request-id']);
/** ¿Se le devuelve esta cabecera de respuesta al módulo? */
export function isExposedResponseHeader(name: string): boolean {
  const n = name.toLowerCase();
  return NET_RESPONSE_HEADERS.has(n) || n.startsWith('ratelimit-') || n.startsWith('x-ratelimit-');
}

export interface NetFetchRequest {
  url: string; method: NetMethodName; headers: Array<[string, string]>; body: string | null; timeoutMs: number; auth: boolean;
}
export type NetMessage =
  | { op: 'fetch'; id: string; cap: string; req: NetFetchRequest }
  | { op: 'authorize'; id: string; cap: string; arg: { host: string; url: string } }
  | { op: 'secret' | 'forget'; id: string; cap: string; host: string };

/** Valida la petición de red de un módulo (solo forma y reglas; la concesión de host se mira en el SW). */
export function parseNetRequest(a: Record<string, unknown>): NetFetchRequest {
  if (typeof a.url !== 'string' || a.url.length > 2048) throw new Error('net-url');
  let u: URL;
  try { u = new URL(a.url); } catch { throw new Error('net-url'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port !== '' || !isNetworkHost(u.hostname)) throw new Error('net-url');
  u.hash = '';
  const method = a.method;
  if (typeof method !== 'string' || !(NET_METHODS as readonly string[]).includes(method)) throw new Error('net-method');
  const body = a.body === undefined ? null : a.body;
  if (body !== null && typeof body !== 'string') throw new Error('net-body');
  if (body !== null && (method === 'GET' || method === 'HEAD')) throw new Error('net-body');
  if (body !== null && new TextEncoder().encode(body).byteLength > NET_MAX_REQUEST) throw new Error('net-body');
  if (!Array.isArray(a.headers) || a.headers.length > 32) throw new Error('net-header');
  const seen = new Set<string>(), headers: Array<[string, string]> = [];
  let total = 0;
  for (const h of a.headers) {
    if (!Array.isArray(h) || h.length !== 2 || typeof h[0] !== 'string' || typeof h[1] !== 'string') throw new Error('net-header');
    const name = h[0].toLowerCase(), value = h[1];
    if (!NET_HEADER_NAME.test(name) || value.length > 4096 || /[\r\n\0]/.test(value) || seen.has(name) || !isAllowedRequestHeader(name)) throw new Error('net-header');
    total += name.length + value.length;
    if (total > 16 * 1024) throw new Error('net-header');
    seen.add(name);
    headers.push([name, value]);
  }
  const t = a.timeoutMs;
  const timeoutMs = typeof t === 'number' && Number.isFinite(t) ? Math.min(NET_TIMEOUT_MAX, Math.max(NET_TIMEOUT_MIN, Math.round(t))) : NET_TIMEOUT_DEFAULT;
  return { url: u.href, method: method as NetMethodName, headers, body: body as string | null, timeoutMs, auth: a.auth === true };
}

/** Fija la forma del mensaje `habbui:net`. Lanza `forbidden` si no cuadra y el código de la regla si la petición no vale. */
export function parseNetMessage(msg: any): NetMessage {
  if (!msg || msg.type !== 'habbui:net' || typeof msg.op !== 'string' || !(NET_OPS as readonly string[]).includes(msg.op)
    || typeof msg.id !== 'string' || !/^[\w.-]{1,64}$/.test(msg.id) || typeof msg.cap !== 'string' || !Array.isArray(msg.args)) throw new Error('forbidden');
  const op = msg.op as NetOp, a = msg.args[0];
  if (op === 'secret' || op === 'forget') {
    if (typeof a !== 'string' || !isNetworkHost(a)) throw new Error('net-url');
    return { op, id: msg.id, cap: msg.cap, host: a };
  }
  if (!isPlain(a)) throw new Error('forbidden');
  if (op === 'authorize') {
    if (typeof a.host !== 'string' || typeof a.url !== 'string') throw new Error('net-url');
    return { op, id: msg.id, cap: msg.cap, arg: { host: a.host, url: a.url } };
  }
  return { op: 'fetch', id: msg.id, cap: msg.cap, req: parseNetRequest(a) };
}

// ---------- inicio de sesión (authorize) ----------

export const AUTH_STATE_TTL = 10 * 60_000;

/**
 * URL del inicio de sesión: la del módulo sin `redirect_uri`/`state`/`response_type`, más los parámetros que pone Studio.
 * Lanza `net-url` si no es https exactamente en `host` (sin puerto ni credenciales, ≤ 2048).
 */
export function buildAuthUrl(url: string, host: string, redirect: string, state: string, moduleId: string): string {
  if (typeof url !== 'string' || url.length > 2048) throw new Error('net-url');
  let u: URL;
  try { u = new URL(url); } catch { throw new Error('net-url'); }
  if (u.protocol !== 'https:' || u.username || u.password || u.port !== '' || u.hostname !== host) throw new Error('net-url');
  u.hash = '';
  for (const k of ['redirect_uri', 'state', 'response_type', 'client', 'module']) u.searchParams.delete(k);
  u.searchParams.set('redirect_uri', redirect);
  u.searchParams.set('state', state);
  u.searchParams.set('response_type', 'token');
  u.searchParams.set('client', 'habbui-studio');
  u.searchParams.set('module', moduleId);
  return u.href;
}

/**
 * Lee la URL a la que vuelve el flujo: prefijo exacto (origen + ruta), `state` igual al nuestro y todo en el fragmento.
 * Lanza `net-auth-cancelled` (access_denied) o `net-auth-failed`. Nunca incluye el token en el mensaje.
 */
export function parseAuthResult(returned: unknown, redirect: string, state: string): { token: string; expiresIn?: number } {
  if (typeof returned !== 'string' || !returned.startsWith(redirect)) throw authError('net-auth-failed', 'bad-redirect');
  let u: URL;
  try { u = new URL(returned); } catch { throw authError('net-auth-failed', 'bad-redirect'); }
  const base = new URL(redirect);
  if (u.origin !== base.origin || u.pathname !== base.pathname || u.search !== '') throw authError('net-auth-failed', 'bad-redirect');
  const f = new URLSearchParams(u.hash.replace(/^#/, ''));
  if (!capEquals(f.get('state') ?? '', state)) throw authError('net-auth-failed', 'state-mismatch');
  const err = f.get('error');
  if (err !== null) throw err === 'access_denied' ? new Error('net-auth-cancelled') : authError('net-auth-failed', 'provider-error');
  const tt = f.get('token_type');
  if (tt !== null && tt.toLowerCase() !== 'bearer') throw authError('net-auth-failed', 'bad-token-type');
  const token = f.get('token');
  if (token === null || !/^[!-~]{1,4096}$/.test(token)) throw authError('net-auth-failed', 'no-token');
  const ei = f.get('expires_in');
  const expiresIn = ei !== null && /^\d{1,10}$/.test(ei) ? Number(ei) : undefined;
  return { token, expiresIn };
}

/** Error con un `detail` diagnóstico corto (cadena fija o saneada; nunca URL, fragmento, token ni state). */
export function authError(code: string, detail: string): Error & { detail: string } {
  return Object.assign(new Error(code), { detail });
}

/** Sanea el mensaje de Chrome para `detail`: ASCII imprimible, sin URLs ni tiras largas tipo token, máx. 160. */
export function sanitizeChromeMessage(msg: unknown): string {
  const s = String(msg ?? '')
    .replace(/[^ -~]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\S*:\/\/\S*/g, '[…]')
    .replace(/[A-Za-z0-9_\-+/=.%]{20,}/g, '[…]')
    .trim()
    .slice(0, 160)
    .trim();
  return s || 'unknown';
}

/** Comparación en tiempo constante (la longitud sí se nota). */
export function capEquals(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const storeSize = (m: Record<string, string>) => Object.entries(m).reduce((n, [k, v]) => n + k.length + v.length, 0);
const fits = (k: string, v: string) => k.length <= STORE_MAX_KEY && v.length <= STORE_MAX_VALUE;

/** Aplica un lote de escritura de forma atómica: si algo excede un límite lanza `quota` y no cambia nada. */
export function applyStoreWrite(current: Record<string, string>, entries: Record<string, string | null>): { next: Record<string, string> } {
  const next: Record<string, string> = { ...current };
  for (const [k, v] of Object.entries(entries)) {
    if (k.length > STORE_MAX_KEY) throw new Error('quota');
    if (v === null) { delete next[k]; continue; }
    if (!fits(k, v)) throw new Error('quota');
    next[k] = v;
  }
  if (Object.keys(next).length > STORE_MAX_KEYS || storeSize(next) > STORE_MAX_MODULE) throw new Error('quota');
  return { next };
}

/** Migra claves antiguas: solo añade las que faltan y caben. `accepted` = añadidas + ya presentes (gana lo guardado). */
export function mergeLegacy(current: Record<string, string>, legacy: Record<string, string>): { next: Record<string, string>; accepted: string[] } {
  const next: Record<string, string> = { ...current };
  const accepted: string[] = [];
  let size = storeSize(next), count = Object.keys(next).length;
  for (const [k, v] of Object.entries(legacy)) {
    if (Object.prototype.hasOwnProperty.call(current, k)) { accepted.push(k); continue; }
    if (!fits(k, v) || count + 1 > STORE_MAX_KEYS || size + k.length + v.length > STORE_MAX_MODULE) continue;
    next[k] = v; size += k.length + v.length; count++; accepted.push(k);
  }
  return { next, accepted };
}
