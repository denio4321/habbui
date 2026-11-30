// Verificación de firmas del Market: sin red, con claves generadas aquí y firmas hechas con node:crypto.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { loadTs } from './load.mjs';

const ORIGIN = 'https://registry.test';
const pair = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { privateKey, publicKey: publicKey.export({ format: 'jwk' }).x };
};
const K1 = pair(), K2 = pair(), OTHER = pair();
globalThis.__HABBUI_REGISTRY__ = [
  { origin: ORIGIN, keys: [{ id: 'k1', publicKey: K1.publicKey }, { id: 'k2', publicKey: K2.publicKey }] },
  { origin: 'https://otro-registro.test', keys: [{ id: 'k3', publicKey: OTHER.publicKey }] },
];
const R = await loadTs('lib/registry.ts');

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const SLUG = 'mi-mod';
const SRC = `Habbui.modules.register({ id: '${SLUG}', name: 'Mi módulo', version: '1.2.3', setup() {} })\n`;
const enc = (s) => new TextEncoder().encode(s);

/** Una descarga del Market bien firmada; `over` cambia cabeceras para provocar fallos. */
function download({ bytes = enc(SRC), slug = SLUG, version = '1.2.3', key = K1, keyId = 'k1', over = {} } = {}) {
  const hex = sha(bytes);
  const headers = new Headers({
    'x-habbui-sha256': hex,
    'x-habbui-signature': b64u(sign(null, Buffer.from(R.moduleSignatureMessage(slug, version, hex), 'utf8'), key.privateKey)),
    'x-habbui-key-id': keyId, 'x-habbui-module': slug, 'x-habbui-version': version,
  });
  for (const [k, v] of Object.entries(over)) { if (v === null) headers.delete(k); else headers.set(k, v); }
  return { bytes, headers, hex };
}
const T = { origin: ORIGIN, kind: 'module', slug: SLUG };
const URL_OK = `${ORIGIN}/registry/modules/${SLUG}.js`;
const verify = (d, t = T, finalUrl = URL_OK) => R.verifyModuleDownload(t, d.bytes, d.headers, finalUrl);

test('el mensaje firmado es exactamente el de la API', () => {
  assert.equal(R.moduleSignatureMessage('mi-mod', '1.2.3', 'a'.repeat(64)), `habbui-module-v1\nmi-mod\n1.2.3\n${'a'.repeat(64)}\n`);
});

test('registryTarget: módulo, blob, otros hosts y rutas que no encajan', () => {
  assert.deepEqual(R.registryTarget(URL_OK), { origin: ORIGIN, kind: 'module', slug: SLUG });
  const h = 'ab'.repeat(32);
  assert.deepEqual(R.registryTarget(`${ORIGIN}/registry/blobs/${h}.js`), { origin: ORIGIN, kind: 'blob', sha256: h });
  assert.equal(R.registryTarget('https://x.test/registry/modules/mi-mod.js'), undefined, 'otro host');
  assert.equal(R.registryTarget('http://registry.test/registry/modules/mi-mod.js'), undefined, 'http en producción: ni siquiera es el origin');
  assert.equal(R.registryTarget(`${ORIGIN}/modules/mi-mod.js`), undefined, 'fuera de /registry/');
  assert.equal(R.registryTarget('no es una url'), undefined);
  assert.throws(() => R.registryTarget(`${ORIGIN}/registry/modules/mi-mod.js?x=1`), /Dirección del Market no válida/);
  assert.throws(() => R.registryTarget(`${ORIGIN}/registry/otra`), /Dirección del Market no válida/);
  assert.throws(() => R.registryTarget(`${ORIGIN}/registry/modules/%2e%2e/x.js`), /Dirección del Market no válida/, 'se resuelve a /registry/x.js');
  assert.throws(() => R.registryTarget(`${ORIGIN}/registry/modules/a%2Fb.js`), /Dirección del Market no válida/);
  assert.throws(() => R.registryTarget(`${ORIGIN}/registry/modules/MI-MOD.js`), /Dirección del Market no válida/);
  // Con %2e%2e que sale de /registry/ ya no es del Market: es una URL normal (sin verificar y con casilla de consentimiento).
  assert.equal(R.registryTarget(`${ORIGIN}/registry/%2e%2e/modules/x.js`), undefined);
});

test('una descarga bien firmada se acepta', async () => {
  const ok = await verify(download());
  assert.deepEqual(ok, { source: SRC, sha256: sha(enc(SRC)), id: SLUG, version: '1.2.3', keyId: 'k1', origin: ORIGIN });
});

test('un blob se acepta si la huella del path es la firmada', async () => {
  const d = download();
  const t = { origin: ORIGIN, kind: 'blob', sha256: d.hex };
  assert.equal((await verify(d, t, `${ORIGIN}/registry/blobs/${d.hex}.js`)).id, SLUG);
  await assert.rejects(verify(d, { ...t, sha256: 'f'.repeat(64) }), /acabó en otra dirección/);
});

test('falta alguna cabecera o tiene mal la forma', async () => {
  for (const h of ['x-habbui-sha256', 'x-habbui-signature', 'x-habbui-key-id', 'x-habbui-module', 'x-habbui-version']) {
    await assert.rejects(verify(download({ over: { [h]: null } })), /no ha enviado la firma completa/, h);
  }
  await assert.rejects(verify(download({ over: { 'x-habbui-version': '1.2' } })), /no ha enviado la firma completa/);
  await assert.rejects(verify(download({ over: { 'x-habbui-sha256': 'XYZ' } })), /no ha enviado la firma completa/);
});

test('huella, bytes y firma manipulados', async () => {
  const d = download();
  // La cabecera de huella cambia: la firma ya no cubre ese mensaje.
  await assert.rejects(verify({ ...d, headers: download({ over: { 'x-habbui-sha256': 'a'.repeat(64) } }).headers }), /huella SHA-256 del módulo no coincide/);
  // Un byte distinto con las mismas cabeceras.
  const tampered = enc(SRC.replace('1.2.3', '1.2.4'));
  await assert.rejects(verify({ ...d, bytes: tampered }), /huella SHA-256 del módulo no coincide/);
  // La huella cabe con los bytes pero la firma es de otro mensaje (otra versión).
  const wrongVersion = download({ over: { 'x-habbui-version': '9.9.9' } });
  await assert.rejects(verify(wrongVersion), /firma del módulo no es válida/);
  await assert.rejects(verify(download({ over: { 'x-habbui-signature': 'AAAA' } })), /firma del módulo no es válida/);
  await assert.rejects(verify(download({ over: { 'x-habbui-signature': '***' } })), /firma del módulo no es válida/);
});

test('claves: id desconocido, clave de otro origin y segunda clave de rotación', async () => {
  await assert.rejects(verify(download({ keyId: 'k9' })), /clave que esta versión de Studio no conoce \(k9\)/);
  // Firmado con la clave de otro registro y declarando su id: no está fijada para ESTE origin.
  await assert.rejects(verify(download({ key: OTHER, keyId: 'k3' })), /no conoce \(k3\)/);
  // La clave k2 sí es de este origin; firmar con k1 y declarar k2 falla la firma.
  assert.equal((await verify(download({ key: K2, keyId: 'k2' }))).keyId, 'k2');
  await assert.rejects(verify(download({ key: K1, keyId: 'k2' })), /firma del módulo no es válida/);
});

test('el slug y el id del código tienen que coincidir con lo pedido y lo firmado', async () => {
  await assert.rejects(verify(download({ slug: 'otro-mod' })), /acabó en otra dirección/, 'cabecera ≠ path');
  const bytes = enc(SRC.replace(`'${SLUG}'`, "'distinto'"));
  await assert.rejects(verify(download({ bytes })), /El Market dice que es «mi-mod», pero el código registra «distinto»/);
});

test('una redirección a otro origin se rechaza', async () => {
  await assert.rejects(verify(download(), T, 'https://evil.test/registry/modules/mi-mod.js'), /acabó en otra dirección/);
  await assert.rejects(verify(download(), T, 'basura'), /acabó en otra dirección/);
});

test('un archivo con BOM y CRLF se verifica por sus bytes y el texto los conserva', async () => {
  const src = `\uFEFFHabbui.modules.register({ id: '${SLUG}', version: '1.2.3',\r\n setup() {} })\r\n`;
  const bytes = new Uint8Array([...new Uint8Array([0xef, 0xbb, 0xbf]), ...enc(src.slice(1))]);
  const ok = await verify(download({ bytes }));
  assert.equal(ok.source, src, 'ignoreBOM: el BOM se conserva');
  assert.equal(await R.sha256Hex(enc(ok.source)), ok.sha256, 'la huella del texto es la de los bytes');
});

test('UTF-8 inválido', async () => {
  const bytes = new Uint8Array([...enc(`Habbui.modules.register({ id: '${SLUG}' }) // `), 0xff, 0xfe]);
  await assert.rejects(verify(download({ bytes })), /no es texto UTF-8 válido/);
});

test('b64urlToBytes y sha256Hex', async () => {
  assert.deepEqual([...R.b64urlToBytes('AQID')], [1, 2, 3]);
  assert.deepEqual([...R.b64urlToBytes('-_8')], [251, 255]);
  assert.throws(() => R.b64urlToBytes('a+b'));
  assert.equal(await R.sha256Hex(enc('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

// ---------- revocaciones ----------

const NOW = Date.parse('2026-06-01T12:00:00Z');
const SHA_BAD = 'c'.repeat(64);
function revocations({ serial = 5, keyId = 'k1', key = K1, body = {}, hdr = {}, expiresAt } = {}) {
  const doc = { schema: 1, serial, generatedAt: '2026-06-01T11:00:00Z', ...(expiresAt ? { expiresAt } : {}), keyId, revoked: [{ id: SLUG, version: '1.2.3', sha256: SHA_BAD, revokedAt: '2026-05-30T00:00:00Z' }], ...body };
  const bytes = enc(JSON.stringify(doc));
  const headers = new Headers({ 'x-habbui-signature': b64u(sign(null, Buffer.from(bytes), key.privateKey)), 'x-habbui-key-id': keyId, 'x-habbui-serial': String(serial) });
  for (const [k, v] of Object.entries(hdr)) { if (v === null) headers.delete(k); else headers.set(k, v); }
  return { bytes, headers };
}
const rev = (r, prev) => R.verifyRevocations(ORIGIN, r.bytes, r.headers, prev, NOW);

test('revocaciones: lista correcta', async () => {
  const { state, stale } = await rev(revocations());
  assert.equal(stale, false);
  assert.deepEqual([state.origin, state.serial, state.keyId, state.fetchedAt], [ORIGIN, 5, 'k1', NOW]);
  assert.deepEqual(state.revoked.map((r) => r.sha256), [SHA_BAD]);
});

test('revocaciones: el serial no puede retroceder, igual o mayor sí', async () => {
  const prev = (await rev(revocations({ serial: 5 }))).state;
  await assert.rejects(rev(revocations({ serial: 4 }), prev), /más antigua/);
  assert.equal((await rev(revocations({ serial: 5 }), prev)).state.serial, 5);
  assert.equal((await rev(revocations({ serial: 6 }), prev)).state.serial, 6);
});

test('revocaciones: cabeceras incoherentes, firma mala y clave desconocida', async () => {
  await assert.rejects(rev(revocations({ hdr: { 'x-habbui-serial': '6' } })), /formato esperado/, 'serial de cabecera ≠ cuerpo');
  await assert.rejects(rev(revocations({ body: { keyId: 'k2' } })), /formato esperado/, 'keyId del cuerpo ≠ cabecera');
  await assert.rejects(rev(revocations({ hdr: { 'x-habbui-serial': null } })), /firma completa/);
  const r = revocations();
  r.bytes[10] ^= 1;
  await assert.rejects(rev(r), /firma de la lista de módulos retirados no es válida/);
  await assert.rejects(rev(revocations({ key: OTHER, keyId: 'k3' })), /no conoce \(k3\)/);
  await assert.rejects(rev(revocations({ key: K2 })), /no es válida/, 'firmada con k2 pero declara k1');
  await assert.rejects(rev(revocations({ body: { schema: 2 } })), /formato esperado/);
  await assert.rejects(rev(revocations({ body: { revoked: [{ id: 'x' }] } })), /formato esperado/);
  await assert.rejects(rev(revocations({ body: { revoked: 'no' } })), /formato esperado/);
});

test('revocaciones: caducada hace más de una hora es "stale" pero se acepta', async () => {
  assert.equal((await rev(revocations({ expiresAt: '2026-06-01T10:00:01Z' }))).stale, true);
  assert.equal((await rev(revocations({ expiresAt: '2026-06-01T11:30:00Z' }))).stale, false, 'dentro de la hora de gracia');
  assert.equal((await rev(revocations({ expiresAt: '2026-07-01T00:00:00Z' }))).stale, false);
  assert.equal((await rev(revocations())).stale, false, 'sin expiresAt no se comprueba');
});
