// Reglas puras del proxy de red de los módulos (`habbui:net`): forma del mensaje, cabeceras, cuerpo y URL.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadTs } from './load.mjs';

const P = await loadTs('lib/policy.ts');
const req = (o = {}) => ({ url: 'https://famhabbo.army/api/x', method: 'GET', headers: [], body: null, timeoutMs: 15000, auth: false, ...o });
const msg = (o = {}, op = 'fetch') => ({ type: 'habbui:net', op, id: 'mi-mod', cap: 'c', args: [req(o)] });
const code = (m) => { try { P.parseNetMessage(m); return 'ok'; } catch (e) { return e.message; } };

test('parseNetMessage: la forma incorrecta es forbidden', () => {
  assert.equal(code(msg()), 'ok');
  for (const m of [null, {}, { ...msg(), type: 'habbui:store' }, { ...msg(), op: 'x' }, { ...msg(), id: '' }, { ...msg(), id: 'a/b' }, { ...msg(), cap: 5 }, { ...msg(), args: 'x' }, { ...msg(), args: [] }, { ...msg(), args: [[]] }]) {
    assert.equal(code(m), 'forbidden');
  }
});

test('parseNetMessage: url, método, cuerpo y tiempo', () => {
  for (const url of ['http://famhabbo.army/', 'https://u:p@famhabbo.army/', 'https://famhabbo.army:8443/', 'https://127.0.0.1/', 'https://localhost/', 'nope', 5, 'https://famhabbo.army/' + 'a'.repeat(2048)]) assert.equal(code(msg({ url })), 'net-url', String(url));
  assert.equal(P.parseNetMessage(msg({ url: 'https://famhabbo.army:443/p?q=1#h' })).req.url, 'https://famhabbo.army/p?q=1');
  for (const method of ['get', 'TRACE', 'CONNECT', undefined]) assert.equal(code(msg({ method })), 'net-method');
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']) assert.equal(code(msg({ method })), 'ok');
  assert.equal(code(msg({ method: 'GET', body: 'x' })), 'net-body');
  assert.equal(code(msg({ method: 'HEAD', body: '' })), 'net-body');
  assert.equal(code(msg({ method: 'POST', body: 5 })), 'net-body');
  assert.equal(code(msg({ method: 'POST', body: 'a'.repeat(256 * 1024) })), 'ok');
  assert.equal(code(msg({ method: 'POST', body: 'a'.repeat(256 * 1024 + 1) })), 'net-body');
  assert.equal(code(msg({ method: 'POST', body: 'é'.repeat(128 * 1024 + 1) })), 'net-body', 'se cuentan bytes, no letras');
  const t = (timeoutMs) => P.parseNetMessage(msg({ timeoutMs })).req.timeoutMs;
  assert.deepEqual([t(5), t(99999), t(5000), t(undefined), t(NaN), t('9')], [1000, 30000, 5000, 15000, 15000, 15000]);
});

test('parseNetMessage: lista de cabeceras permitidas', () => {
  const h = (...pairs) => msg({ headers: pairs });
  assert.equal(code(h(['Accept', 'a'], ['authorization', 'Bearer x'], ['x-fam-client', '1'], ['Content-Type', 'application/json'], ['if-none-match', '"e"'])), 'ok');
  assert.deepEqual(P.parseNetMessage(h(['Accept', 'a'])).req.headers, [['accept', 'a']]);
  for (const bad of [['cookie', 'a=b'], ['Cookie', 'a=b'], ['origin', 'x'], ['host', 'x'], ['referer', 'x'], ['user-agent', 'x'], ['x-forwarded-for', '1'], ['x-real-ip', '1'], ['x-habbui-a', '1'], ['sec-fetch-mode', 'x'], ['proxy-authorization', 'x'], ['content-length', '1'], ['accept', 'a\r\nx: y'], ['accept', 'a\0'], ['bad name', 'x'], ['', 'x']]) {
    assert.equal(code(h(bad)), 'net-header', bad[0]);
  }
  assert.equal(code(h(['accept', 'a'], ['Accept', 'b'])), 'net-header', 'duplicadas');
  assert.equal(code(msg({ headers: 'x' })), 'net-header');
  assert.equal(code(msg({ headers: [['accept']] })), 'net-header');
  assert.equal(code(msg({ headers: Array.from({ length: 33 }, (_, i) => [`x-a${i}`, '1']) })), 'net-header');
  assert.equal(code(h(['accept', 'a'.repeat(4097)])), 'net-header');
  assert.equal(code(msg({ headers: Array.from({ length: 5 }, (_, i) => [`x-a${i}`, 'a'.repeat(4000)]) })), 'net-header', 'total > 16 KiB');
});

test('parseNetMessage: secret y forget piden un host válido; authorize, una forma de objeto', () => {
  const s = (op, a) => ({ type: 'habbui:net', op, id: 'mi-mod', cap: 'c', args: [a] });
  assert.equal(code(s('secret', 'famhabbo.army')), 'ok');
  assert.equal(code(s('forget', 'localhost')), 'net-url');
  assert.equal(code(s('secret', 5)), 'net-url');
  assert.equal(code(s('authorize', { host: 'famhabbo.army', url: 'https://famhabbo.army/x' })), 'ok');
  assert.equal(code(s('authorize', 'x')), 'forbidden');
});

test('cabeceras de respuesta: solo la lista permitida', () => {
  for (const n of ['Content-Type', 'etag', 'retry-after', 'RateLimit-Remaining', 'x-ratelimit-reset', 'x-request-id']) assert.equal(P.isExposedResponseHeader(n), true, n);
  for (const n of ['set-cookie', 'x-other', 'server', 'access-control-allow-origin']) assert.equal(P.isExposedResponseHeader(n), false, n);
});

// ---- detail de net-auth-failed ----
const RD = 'https://abc.chromiumapp.org/net/m';
const ST = 'STATE-DISTINCTIVE-123', TK = 'TOKEN-DISTINCTIVE-456';
const authFail = (ret) => { try { P.parseAuthResult(ret, RD, ST); } catch (e) { return e; } assert.fail('no lanzó'); };

test('parseAuthResult: cada rechazo lleva su detail fijo y nada secreto', () => {
  const cases = [
    [`https://otro.example/x#token=${TK}&state=${ST}`, 'bad-redirect'],
    [`${RD}?q=1#token=${TK}&state=${ST}`, 'bad-redirect'],
    [`${RD}#token=${TK}&state=otro`, 'state-mismatch'],
    [`${RD}#error=SECRET-SITE-TEXT&state=${ST}`, 'provider-error'],
    [`${RD}#token=${TK}&token_type=mac&state=${ST}`, 'bad-token-type'],
    [`${RD}#state=${ST}`, 'no-token'],
    [`${RD}#token=a%20b&state=${ST}`, 'no-token'],
  ];
  for (const [ret, detail] of cases) {
    const e = authFail(ret);
    assert.equal(e.message, 'net-auth-failed');
    assert.equal(e.detail, detail);
    for (const bad of [TK, ST, 'SECRET-SITE-TEXT', 'otro.example', '#']) assert.ok(!e.message.includes(bad) && !e.detail.includes(bad), bad);
  }
  const c = authFail(`${RD}#error=access_denied&state=${ST}`);
  assert.equal(c.message, 'net-auth-cancelled');
  assert.equal(c.detail, undefined);
});

test('sanitizeChromeMessage: URL y tiras largas fuera, tope de 160, vacío = unknown', () => {
  const f = P.sanitizeChromeMessage;
  assert.equal(f('Authorization page could not be loaded.'), 'Authorization page could not be loaded.');
  const r = f('Failed https://x.example/cb#token=abc and AAAAAAAAAAAAAAAAAAAAAAAA ok');
  assert.equal(r, 'Failed […] and [described] ok'.replace('[described]', '[…]'));
  assert.ok(!r.includes('x.example') && !r.includes('AAAA'));
  assert.equal(f('a b '.repeat(100)).length <= 160, true);
  assert.equal(f('\u00e9\u0001\n  '), 'unknown');
  assert.equal(f(undefined), 'unknown');
});
