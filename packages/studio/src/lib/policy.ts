/**
 * Reglas de confianza del service worker, sin tocar `chrome.*` para poder probarlas:
 * quién puede hablarle, qué URL descarga y qué instalaciones piden consentimiento.
 */
import { peekModule } from 'habbui/modules/peek';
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

export interface ExistingRecord { origin?: string; url?: string; version?: string; size?: number; hash?: string }
export interface ReviewItem {
  id: string; name: string; version?: string;
  origin: string; kind: Kind; url?: string;
  source: string; size: number; lines: number;
  updating: boolean; prevVersion?: string; prevSize?: number;
  /** Si ya había un módulo con este id de OTRA fuente: de dónde venía. Entonces no es una actualización, es una sustitución. */
  replacesOrigin?: string;
  /** ¿Hay que marcar la casilla de consentimiento? Lo decide el service worker, no la página. */
  needsConsent: boolean;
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
  const updating = !!existing;
  const sameUrl = !!existing && !!url && normalizeUrl(existing.url) === url;
  return {
    id: info.id, name: sanitizeText(info.name) || info.id, version: extra?.signed?.version ?? info.version,
    origin: item.origin, kind: downloaded ? item.kind : item.kind === 'file' ? 'file' : 'paste', url,
    source, size: source.length, lines: source.split('\n').length,
    updating, prevVersion: existing?.version, prevSize: existing?.size,
    replacesOrigin: updating && !sameUrl ? sanitizeText(existing!.url ?? existing!.origin, 120) || 'otra fuente' : undefined,
    needsConsent: !sameUrl,
    sha256: extra?.sha256 ?? '', prevSha256: existing?.hash, signed: extra?.signed,
  };
}
