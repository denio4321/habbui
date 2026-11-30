// Claves públicas FIJADAS del Market de Habbui para el build de Studio.
//
//   registry-keys.json      producción (va al repo). Lo rellena el mantenedor con id y publicKey de
//                           https://habbui.deniolabs.dev/registry/keys.json. Varias claves mientras dura una rotación.
//   registry-keys.dev.json  solo para `npm run dev` (NO va al repo: está en .gitignore) con el Market local.
//
// El build de la tienda solo lee el primero y comprueba que el segundo no se ha colado en dist/.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PROD_ORIGIN = 'https://habbui.deniolabs.dev';
const DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/;
const PACKAGE_DIR = fileURLToPath(new URL('..', import.meta.url));

export const EMPTY_KEYS_MESSAGE = 'packages/studio/registry-keys.json no tiene claves: añade la clave pública de producción (id y publicKey de https://habbui.deniolabs.dev/registry/keys.json).';

/** Valida el texto de un archivo de claves y devuelve `{ origin, keys }`. `dev` dice de qué archivo se trata. */
export function parseKeysFile(text, { dev }) {
  let data;
  try { data = JSON.parse(text); } catch (e) { throw new Error(`archivo de claves no válido: ${e.message}`); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('archivo de claves no válido: se esperaba un objeto { origin, keys }');
  const { origin, keys } = data;
  if (typeof origin !== 'string') throw new Error('archivo de claves: falta "origin"');
  if (dev ? !DEV_ORIGIN.test(origin) : origin !== PROD_ORIGIN) {
    throw new Error(`archivo de claves: origin "${origin}" no válido (${dev ? 'en desarrollo: http://localhost:<puerto> o http://127.0.0.1:<puerto>' : `en producción: ${PROD_ORIGIN}`})`);
  }
  if (!Array.isArray(keys)) throw new Error('archivo de claves: "keys" tiene que ser una lista');
  const seen = new Set();
  for (const k of keys) {
    if (!k || typeof k.id !== 'string' || !/^[\w.-]{1,64}$/.test(k.id)) throw new Error(`archivo de claves: id de clave no válido (${JSON.stringify(k?.id)})`);
    if (seen.has(k.id)) throw new Error(`archivo de claves: id repetido "${k.id}"`);
    seen.add(k.id);
    if (typeof k.publicKey !== 'string' || !/^[A-Za-z0-9_-]+$/.test(k.publicKey) || Buffer.from(k.publicKey, 'base64url').length !== 32) {
      throw new Error(`archivo de claves: la clave "${k.id}" tiene que ser una clave pública Ed25519 de 32 bytes en base64url`);
    }
  }
  return { origin, keys: keys.map((k) => ({ id: k.id, publicKey: k.publicKey })) };
}

/**
 * Lo que se inyecta en el build como `__HABBUI_REGISTRY__`. Sin claves de producción: con `release` (HABBUI_RELEASE=1)
 * el build falla; sin él, avisa y sigue con la lista vacía (las URL del Market se tratan como URL normales, sin firma).
 * `dir` y `warn` existen para las pruebas.
 */
export function loadRegistryConfig({ dev, release, dir = PACKAGE_DIR, warn = console.warn }) {
  const out = [];
  const prod = parseKeysFile(readFileSync(`${dir}/registry-keys.json`, 'utf8'), { dev: false });
  if (prod.keys.length) out.push(prod);
  else if (release) throw new Error(EMPTY_KEYS_MESSAGE);
  else warn(`habbui-studio: AVISO: ${EMPTY_KEYS_MESSAGE} Sin ellas, Studio no verifica las firmas del Market (solo vale para desarrollo, no para publicar).`);
  if (dev && existsSync(`${dir}/registry-keys.dev.json`)) {
    const local = parseKeysFile(readFileSync(`${dir}/registry-keys.dev.json`, 'utf8'), { dev: true });
    if (local.keys.length) out.push(local);
  }
  return out;
}

/** Restos de desarrollo que no pueden estar en un dist/ de la tienda. */
export const findDevLeaks = (text) => [/localhost/, /127\.0\.0\.1/, /registry-keys\.dev/].filter((r) => r.test(text)).map(String);
