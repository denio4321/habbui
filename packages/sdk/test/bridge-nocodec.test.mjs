// Cliente sin codec reconocible: el puente se engancha igual, solo con entrantes (cada archivo es su propio proceso).
import { test } from 'node:test';
import assert from 'node:assert/strict';

class FakeWS extends EventTarget {
  protocol = 'habbo-classic'; url = 'wss://h.example:1/ws'; sent = [];
  send(d) { this.sent.push(d); }
}
globalThis.WebSocket = FakeWS;
const { installEarlyCapture } = await import('habbui/early');
installEarlyCapture();
const { HabboClientBridge } = await import('habbui/client');
const { HDirection } = await import('habbui/protocol');

const rne = Object.defineProperty;
class Otra { static { rne(this, 'name', { value: '_iOtra', configurable: true }); } hola() { return 1; } }
void Otra;

test('sin codec: attach funciona con entrantes y el diagnóstico dice qué falta', async () => {
  const ws = new FakeWS();
  const got = [];
  ws.addEventListener('message', (e) => got.push(new Uint8Array(e.data)));
  const frame = (id) => Uint8Array.of(0, 0, 0, 2, id >> 8, id & 255);
  ws.dispatchEvent(new MessageEvent('message', { data: frame(7).buffer }));
  const b = await HabboClientBridge.attach(globalThis, 2000);
  assert.ok(b.diagnostics.some((d) => /codec/.test(d)));
  b.addHandler((m) => { if (m.getDestination() === HDirection.TOCLIENT && m.getPacket().headerId() === 8) m.blocked = true; });
  ws.dispatchEvent(new MessageEvent('message', { data: frame(8).buffer }));
  ws.dispatchEvent(new MessageEvent('message', { data: frame(9).buffer }));
  assert.deepEqual(got.map((u) => u[5]), [7, 9]);
  assert.equal(b.sendRaw(frame(1)), false);
  b.dispose();
});
