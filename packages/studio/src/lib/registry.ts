/**
 * Verificación de lo que descarga Studio del Market de Habbui: firmas Ed25519 con claves FIJADAS en el código
 * (`registry-keys.json`, inyectado en el build como `__HABBUI_REGISTRY__`). Puro, sin `chrome.*`, para poder probarlo.
 *
 * Lo que firma la API (habbui-api):
 *  - Módulo: los bytes UTF-8 de `habbui-module-v1\n<slug>\n<version>\n<sha256>\n`. La huella es la de los bytes
 *    subidos (con su BOM y sus CRLF), por eso los archivos firmados se decodifican con `ignoreBOM: true`.
 *  - Documentos (`revocations.json`): los bytes exactos del cuerpo servido.
 * Clave pública: 32 bytes en crudo; clave y firma, en base64url.
 */
import { peekModule } from 'habbui/modules/peek';

declare const __HABBUI_REGISTRY__: RegistryConfig[] | undefined;

export interface PinnedKey { id: string; publicKey: string }
export interface RegistryConfig { origin: string; keys: PinnedKey[] }

/** Registros de confianza de esta build. Vacío (sin claves en el build): ninguna URL se trata como del Market. */
export const REGISTRY: RegistryConfig[] = typeof __HABBUI_REGISTRY__ !== 'undefined' ? __HABBUI_REGISTRY__ : [];

export class RegistryError extends Error {
  constructor(message: string) { super(message); this.name = 'RegistryError'; }
}

const E_INCOMPLETE = 'El Market no ha enviado la firma completa de este módulo: no se instala.';
const E_SHA = 'La huella SHA-256 del módulo no coincide con la que firma el Market: la descarga está alterada. No se instala.';
const E_SIGNATURE = 'La firma del módulo no es válida: no lo ha firmado el Market de Habbui. No se instala.';
const E_UNKNOWN_KEY = (keyId: string) => `El módulo está firmado con una clave que esta versión de Studio no conoce (${keyId}). Actualiza Habbui Studio.`;
const E_ID = (a: string, b: string | undefined) => `El Market dice que es «${a}», pero el código registra «${b ?? '?'}»: no se instala.`;
const E_REDIRECT = 'La descarga del Market acabó en otra dirección: no se instala.';
const E_ADDRESS = 'Dirección del Market no válida.';
const E_UTF8 = 'El código del módulo no es texto UTF-8 válido.';
const E_ED25519 = 'Este Chrome no puede comprobar firmas Ed25519: actualízalo (versión 138 o posterior).';
const E_REV_INCOMPLETE = 'El Market no ha enviado la firma completa de la lista de módulos retirados.';
const E_REV_SIGNATURE = 'La firma de la lista de módulos retirados no es válida.';
const E_REV_FORMAT = 'La lista de módulos retirados del Market no tiene el formato esperado.';
const E_REV_OLD = 'La lista de módulos retirados es más antigua que la que ya tenía Studio.';

const SLUG = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA = /^[a-f0-9]{64}$/;
const STALE_GRACE_MS = 3_600_000;

export type RegistryTarget =
  | { origin: string; kind: 'module'; slug: string }
  | { origin: string; kind: 'blob'; sha256: string };

/**
 * `undefined` si la URL no es del Market. Lanza si es del origin del Market, cuelga de `/registry/` y no encaja con
 * una ruta de descarga conocida (o lleva query): así nada del Market se instala sin firma por un despiste de ruta.
 */
export function registryTarget(url: string, cfg: RegistryConfig[] = REGISTRY): RegistryTarget | undefined {
  let u: URL;
  try { u = new URL(url); } catch { return undefined; }
  if (!cfg.some((c) => c.origin === u.origin)) return undefined;
  if (!u.pathname.startsWith('/registry/')) return undefined;
  if (u.search) throw new RegistryError(E_ADDRESS);
  const mod = /^\/registry\/modules\/([a-z0-9][a-z0-9-]{1,39})\.js$/.exec(u.pathname);
  if (mod) return { origin: u.origin, kind: 'module', slug: mod[1] };
  const blob = /^\/registry\/blobs\/([a-f0-9]{64})\.js$/.exec(u.pathname);
  if (blob) return { origin: u.origin, kind: 'blob', sha256: blob[1] };
  throw new RegistryError(E_ADDRESS);
}

/** Copia exacta del mensaje que firma la API (`contracts/market.ts`). */
export function moduleSignatureMessage(id: string, version: string, sha256: string): string {
  return `habbui-module-v1\n${id}\n${version}\n${sha256}\n`;
}

export function b64urlToBytes(s: string): Uint8Array {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('base64url no válido');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Ed25519 con WebCrypto (Chrome 137+). Una firma mal formada es `false`; un Chrome sin Ed25519 lanza `RegistryError`. */
export async function verifyEd25519(publicKeyB64url: string, message: Uint8Array, sigB64url: string): Promise<boolean> {
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('raw', b64urlToBytes(publicKeyB64url) as BufferSource, { name: 'Ed25519' }, false, ['verify']);
  } catch (e) {
    if ((e as { name?: string })?.name === 'NotSupportedError') throw new RegistryError(E_ED25519);
    throw e;
  }
  let sig: Uint8Array;
  try { sig = b64urlToBytes(sigB64url); } catch { return false; }
  if (sig.length !== 64) return false;
  try { return await crypto.subtle.verify({ name: 'Ed25519' }, key, sig as BufferSource, message as BufferSource); }
  catch (e) {
    if ((e as { name?: string })?.name === 'NotSupportedError') throw new RegistryError(E_ED25519);
    return false;
  }
}

/** UTF-8 estricto y conservando el BOM: la huella firmada es la de los bytes, no la del texto sin BOM. */
export function decodeUtf8Strict(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new RegistryError(E_UTF8); }
}

const utf8 = (s: string) => new TextEncoder().encode(s);
const pinned = (cfg: RegistryConfig[], origin: string, keyId: string) => cfg.find((c) => c.origin === origin)?.keys.find((k) => k.id === keyId);

export interface SignedModule { source: string; sha256: string; id: string; version: string; keyId: string; origin: string }

/** Comprueba una descarga del Market. Falla en la primera comprobación que no se cumpla (ver el orden en el cuerpo). */
export async function verifyModuleDownload(t: RegistryTarget, bytes: Uint8Array, h: Headers, finalUrl: string, cfg: RegistryConfig[] = REGISTRY): Promise<SignedModule> {
  // 1) Tras las redirecciones, sigue siendo el origin del Market.
  let finalOrigin: string | undefined;
  try { finalOrigin = new URL(finalUrl).origin; } catch { /* abajo */ }
  if (finalOrigin !== t.origin) throw new RegistryError(E_REDIRECT);
  // 2) Cabeceras presentes y con la forma esperada.
  const sha = h.get('x-habbui-sha256'), sig = h.get('x-habbui-signature'), keyId = h.get('x-habbui-key-id');
  const slug = h.get('x-habbui-module'), version = h.get('x-habbui-version');
  if (!sha || !sig || !keyId || !slug || !version || !SHA.test(sha) || !SEMVER.test(version) || !SLUG.test(slug)) throw new RegistryError(E_INCOMPLETE);
  // 3) Lo que se pidió es lo que llegó.
  if (t.kind === 'blob' ? t.sha256 !== sha : t.slug !== slug) throw new RegistryError(E_REDIRECT);
  // 4) La huella de los bytes recibidos es la declarada.
  if ((await sha256Hex(bytes)) !== sha) throw new RegistryError(E_SHA);
  // 5) La clave es una de las fijadas para ESTE origin.
  const key = pinned(cfg, t.origin, keyId);
  if (!key) throw new RegistryError(E_UNKNOWN_KEY(keyId));
  // 6) La firma cubre slug, versión y huella.
  if (!(await verifyEd25519(key.publicKey, utf8(moduleSignatureMessage(slug, version, sha)), sig))) throw new RegistryError(E_SIGNATURE);
  // 7) Texto exacto de los bytes firmados.
  const source = decodeUtf8Strict(bytes);
  // 8) El código registra el id que el Market firmó.
  const id = peekModule(source).id;
  if (id !== slug) throw new RegistryError(E_ID(slug, id));
  return { source, sha256: sha, id: slug, version, keyId, origin: t.origin };
}

export interface RevokedEntry { id: string; version: string; sha256: string; revokedAt: string }
export interface RevocationState { origin: string; serial: number; keyId: string; generatedAt: string; expiresAt?: string; fetchedAt: number; revoked: RevokedEntry[] }

/** Comprueba `revocations.json`: firma sobre los bytes crudos, coherencia con las cabeceras y que no retroceda. */
export async function verifyRevocations(origin: string, bytes: Uint8Array, h: Headers, prev: RevocationState | undefined, now: number, cfg: RegistryConfig[] = REGISTRY): Promise<{ state: RevocationState; stale: boolean }> {
  const sig = h.get('x-habbui-signature'), keyId = h.get('x-habbui-key-id'), serialHeader = h.get('x-habbui-serial');
  if (!sig || !keyId || !serialHeader) throw new RegistryError(E_REV_INCOMPLETE);
  const key = pinned(cfg, origin, keyId);
  if (!key) throw new RegistryError(E_UNKNOWN_KEY(keyId));
  if (!(await verifyEd25519(key.publicKey, bytes, sig))) throw new RegistryError(E_REV_SIGNATURE);
  let body: any;
  try { body = JSON.parse(decodeUtf8Strict(bytes)); } catch { throw new RegistryError(E_REV_FORMAT); }
  const serial = Number(serialHeader);
  if (!body || typeof body !== 'object' || body.schema !== 1 || body.keyId !== keyId || !Number.isInteger(serial) || body.serial !== serial
    || typeof body.generatedAt !== 'string' || (body.expiresAt != null && typeof body.expiresAt !== 'string') || !Array.isArray(body.revoked)) throw new RegistryError(E_REV_FORMAT);
  const revoked: RevokedEntry[] = [];
  for (const r of body.revoked) {
    if (!r || typeof r.id !== 'string' || typeof r.version !== 'string' || typeof r.sha256 !== 'string' || !SHA.test(r.sha256) || typeof r.revokedAt !== 'string') throw new RegistryError(E_REV_FORMAT);
    revoked.push({ id: r.id, version: r.version, sha256: r.sha256, revokedAt: r.revokedAt });
  }
  if (prev && serial < prev.serial) throw new RegistryError(E_REV_OLD);
  const state: RevocationState = { origin, serial, keyId, generatedAt: body.generatedAt, fetchedAt: now, revoked };
  if (body.expiresAt != null) state.expiresAt = body.expiresAt;
  const stale = !!state.expiresAt && now > Date.parse(state.expiresAt) + STALE_GRACE_MS;
  return { state, stale };
}
