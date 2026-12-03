// Localización de avatares (HabboRoom.avatars). Se importa el paquete compilado: `npm run build` antes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AvatarLocator, clientRootOf } from 'habbui/client';
import { avatarApi } from 'habbui/modules/core';
import { makeClient, settle, wait } from './fixtures/avatars-client.mjs';

const mk = (o) => {
  const c = makeClient(o);
  const loc = new AvatarLocator({ win: c.win, root: () => clientRootOf(c.win), scene: () => c.state.scene, objects: () => c.views() });
  return { c, loc };
};
const ready = (loc) => () => loc.avatarsStatus().renderer === 'ok';

test('motor directo y a través de roomEngine; el señuelo con roomEngine no vale', async () => {
  for (const stepping of [false, true]) {
    const { c, loc } = mk({ stepping });
    assert.deepEqual(loc.avatars(), []);
    await settle(loc, ready(loc));
    assert.equal(loc.avatarsStatus().engine, 'ok');
    assert.equal(loc.avatars().length, 3);
    assert.equal(c.state.engineSearches, 1);
  }
});

test('el dibujante primero: con el lienzo fuera de presupuesto se mapean igual', async () => {
  const { loc } = mk({ far: true });
  await settle(loc, ready(loc));
  assert.equal(loc.avatarsStatus().renderer, 'ok');
  assert.equal(loc.avatars().length, 3);
});

test('[] y pending antes de acabar; luego id, roomIndex, nombre y figura; sin mascotas ni vistas sin objeto', async () => {
  const { loc } = mk();
  assert.deepEqual(loc.avatars(), []);
  assert.equal(loc.avatarsStatus().renderer, 'pending');
  await settle(loc, ready(loc));
  const a = loc.avatars();
  assert.deepEqual(a, [
    { id: '1009', roomIndex: 3, name: 'Ana', figure: 'hr-1-1.hd-180-1' },
    { id: '1015', roomIndex: 5, name: 'Beto', figure: 'hr-2-2.hd-180-2' },
    { id: '1027', roomIndex: 9, name: 'Denio', figure: 'hr-3-3.hd-190-1' },
  ]);
  assert.deepEqual(loc.avatar('1015'), a[1]);
  assert.equal(loc.avatar('1021'), null); // la mascota
  assert.equal(loc.avatar('555'), null);
  const st = loc.avatarsStatus();
  assert.deepEqual([st.engine, st.renderer, st.session], ['ok', 'ok', 'ok']);
  assert.ok(st.nodes > 0 && st.ms >= 0);
});

test('sin datos de usuario: solo id e índice y session missing', async () => {
  const { loc } = mk({ noUsers: true });
  await settle(loc, ready(loc));
  assert.deepEqual(loc.avatars().map((a) => [a.id, a.roomIndex, 'name' in a]), [['1009', 3, false], ['1015', 5, false], ['1021', 7, false], ['1027', 9, false]]);
  assert.equal(loc.avatarsStatus().session, 'missing');
});

test('cambio de sala: se suelta el mapa y se localiza la nueva sin buscar otro motor', async () => {
  const { c, loc } = mk();
  await settle(loc, ready(loc));
  assert.equal(loc.avatars()[0].id, '1009');
  c.state.scene = c.scene2;
  assert.deepEqual(loc.avatars(), []);
  assert.equal(loc.avatarsStatus().renderer, 'pending');
  await settle(loc, ready(loc));
  assert.equal(loc.avatars()[0].id, '2009');
  assert.equal(c.state.engineSearches, 1);
});

test('una búsqueda para una sala que ya no es la principal se descarta', async () => {
  const { c, loc } = mk({ far: true });
  loc.avatars(); // empieza para scene1
  c.state.scene = c.scene2;
  await settle(loc, ready(loc));
  assert.equal(loc.avatars()[0].id, '2009');
});

test('sin raíz del cliente: [] y pending, sin lanzar', async () => {
  const { loc } = mk({ noRoot: true });
  assert.deepEqual(loc.avatars(), []);
  assert.equal(loc.avatar('1'), null);
  await wait(30);
  const st = loc.avatarsStatus();
  assert.deepEqual([st.engine, st.renderer], ['pending', 'pending']);
});

test('motor destruido: se vuelve a buscar el motor', async () => {
  const { c, loc } = mk();
  await settle(loc, ready(loc));
  c.engine.disposed = true;
  assert.deepEqual(loc.avatars(), []);
  c.engine.disposed = false; // el cliente publica de nuevo el mismo motor
  await settle(loc, ready(loc));
  assert.equal(c.state.engineSearches, 2);
  assert.equal(loc.avatars().length, 3);
});

test('dos llamadas seguidas lanzan una sola búsqueda', async () => {
  const { c, loc } = mk();
  loc.avatars(); loc.avatars();
  await settle(loc, ready(loc));
  assert.equal(c.state.engineSearches, 1);
});

test('ctx.room.avatars() devuelve lo mismo que la sala', async () => {
  const { loc } = mk();
  const room = { avatars: () => loc.avatars(), avatar: (id) => loc.avatar(id), avatarsStatus: () => loc.avatarsStatus() };
  const api = avatarApi(room);
  await settle(loc, ready(loc));
  assert.deepEqual(api.avatars(), room.avatars());
  assert.ok(api.avatars().length > 0);
  assert.deepEqual(api.avatar('1009'), room.avatar('1009'));
  assert.deepEqual(api.avatarsStatus().engine, 'ok');
});
