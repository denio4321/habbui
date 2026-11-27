// Tests del protocolo (node --test). Se importan desde el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HPacket, HMessage, HDirection, HEntity, HEntityUpdate, PacketInfoManager, toGEarthExpression, guessStructure, formatLogLine } from 'habbui/protocol';

const hex = (u) => Buffer.from(u).toString('hex');

test('construye paquetes con el formato de Habbo', () => {
  const p = new HPacket(4000).appendString('hola').appendInt(-7).appendBoolean(true).appendShort(300);
  assert.equal(hex(p.toBytes()), '0000000f0fa00004686f6c61fffffff901012c');
  assert.equal(p.headerId(), 4000);
  assert.equal(p.length(), p.getBytesLength() - 4);
  assert.equal(p.isCorrupted(), false);
});

test('lee estructuras con read()', () => {
  const p = new HPacket(1).append('iSBslbd', 5, 'ñandú', false, -2, 123456789012n, 200, 1.5);
  // Por defecto latin1, como gnode-api: un byte por carácter.
  assert.deepEqual(p.read('iSBslbd'), [5, 'ñandú', false, -2, 123456789012n, 200, 1.5]);
});

test('cadenas UTF-8 (lo que usa Habbo para tildes y emojis)', () => {
  const p = new HPacket(1).appendString('ñandú 🦆', 'utf8');
  assert.equal(p.readString('utf8'), 'ñandú 🦆');
  assert.equal(p.readUShort(6), Buffer.byteLength('ñandú 🦆'));
});

test('formato de texto de G-Earth', () => {
  const p = new HPacket(2103).appendInt(42);
  assert.equal(p.toString(), '[0][0][0][6][8]7[0][0][0]*');
});

test('expresiones G-Earth de ida y vuelta', () => {
  const p = new HPacket('{h:2103}{i:42}{s:"hola \\"mundo\\""}{b:true}{u:7}{l:9}');
  assert.equal(p.headerId(), 2103);
  assert.deepEqual(p.read('iSBul'), [42, 'hola "mundo"', true, 7, 9n]);
  assert.equal(toGEarthExpression(p, 'iSBul'), '{h:2103}{i:42}{s:"hola \\"mundo\\""}{b:true}{u:7}{l:9}');
});

test('expresión por nombre y completado con PacketInfoManager', () => {
  const info = PacketInfoManager.fromJSON([{ direction: 'out', id: 2103, name: 'LatencyPingRequest' }]);
  const p = new HPacket('{out:LatencyPingRequest}{i:1}');
  assert.equal(p.isPacketComplete(), false);
  p.completePacket(info);
  assert.equal(p.isPacketComplete(), true);
  assert.equal(p.headerId(), 2103);
  assert.equal(toGEarthExpression(p, 'i', HDirection.TOSERVER, 'LatencyPingRequest'), '{out:LatencyPingRequest}{i:1}');
});

test('replace/insert mantienen la longitud correcta', () => {
  const p = new HPacket(1).appendString('a').appendInt(1);
  p.replaceString(6, 'bastante más largo');
  p.insertInt(6, 99);
  assert.equal(p.length(), p.getBytesLength() - 4);
  assert.equal(p.isReplaced(), true);
  assert.deepEqual(p.read('iSi'), [99, 'bastante más largo', 1]);
});

test('suposición de estructura al estilo G-Earth', () => {
  const p = new HPacket(9).appendString('myworld_view').appendInt(4).appendBoolean(false);
  assert.equal(guessStructure(p), 'SiB');
});

test('HMessage y línea de log', () => {
  const m = new HMessage(new HPacket(636).appendInt(1), HDirection.TOCLIENT, 3);
  m.blocked = true;
  assert.equal(m.stringify().split('\t').slice(0, 3).join('|'), '1|3|TOCLIENT');
  assert.equal(formatLogLine({ direction: 0, headerId: 636, string: '[x]', blocked: true }), 'Incoming[636] <- [Blocked] [x]');
});

test('HEntityUpdate con un UserUpdate real (build 114)', () => {
  // {i:2}{i:28}{i:22}{i:25}{s:"3.1"}{i:2}{i:2}{i:0}{s:"//eyb"}{i:27}{i:25}{i:25}{s:"3.1"}{i:0}{i:0}{i:0}{s:"mv 25,24,3.1///"}
  const p = new HPacket('{h:515}{i:2}{i:28}{i:22}{i:25}{s:"3.1"}{i:2}{i:2}{i:0}{s:"//eyb"}{i:27}{i:25}{i:25}{s:"3.1"}{i:0}{i:0}{i:0}{s:"mv 25,24,3.1///"}');
  const ups = HEntityUpdate.parse(p);
  assert.equal(p.isEOF(), 1);
  assert.deepEqual(ups.map((u) => [u.index, u.tile.x, u.tile.y, u.tile.z, u.headFacing, u.bodyFacing]), [[28, 22, 25, 3.1, 2, 2], [27, 25, 25, 3.1, 0, 0]]);
  assert.deepEqual([ups[1].movingTo.x, ups[1].movingTo.y, ups[1].movingTo.z], [25, 24, 3.1]);
});

test('HEntity: ida y vuelta de un usuario', () => {
  const src = new HPacket(2000).append('iiSSSiiiSiiSiiSSiBi', 1, 77, 'Dani', 'motto', 'hd-180', 3, 5, 6, '0.0', 2, 1, 'm', 0, 0, '', '', 0, false, 0);
  const [e] = HEntity.parse(new HPacket(src));
  assert.equal(e.name, 'Dani');
  assert.equal(e.index, 3);
  assert.deepEqual([e.tile.x, e.tile.y, e.tile.z], [5, 6, 0]);
  assert.equal(e.gender, 'M');
  // Reconstruir y volver a leer da la misma entidad (la altura "0.0" se reescribe como "0", igual que gnode).
  const [again] = HEntity.parse(HEntity.constructPacket([e], 2000));
  assert.deepEqual({ ...again, tile: { ...again.tile } }, { ...e, tile: { ...e.tile } });
});
