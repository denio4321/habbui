// Template: your own extension using the Habbui SDK (no modules, no Studio).
// Copy dist/habbui.iife.js from the `habbui` package here (see the README in this folder).
(async () => {
  // The Habbo site loads the client in a /client/... iframe: only act there.
  if (!location.pathname.startsWith('/client/')) return;
  const { Extension, HDirection, HabboRoom, inject, h } = Habbui;

  // 1) Packets, with the G-Node API.
  const ext = new Extension({ name: 'my-extension', description: 'Template', version: '0.1.0', author: 'you' });
  ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (msg) => {
    console.log('latency: response', msg.getPacket().readInteger());
  });
  await ext.run();

  // 2) UI on top of the game.
  const ui = await inject();
  const panel = ui.panel({ title: 'My extension', x: 16, y: 16, width: 240 });
  const info = h('div', null, 'Connected');
  panel.body.append(info);

  // 3) Overlays on room objects.
  const room = await HabboRoom.attach();
  const tagged = new Map();
  room.onFrame((objects) => {
    info.textContent = `${objects.filter((o) => o.kind === 'avatar').length} avatars in the room`;
    for (const o of objects) {
      if (o.kind !== 'avatar' || tagged.has(o.id)) continue;
      tagged.set(o.id, room.overlay(o.id, { label: '★', color: 0xffd23f },
        { anchor: [0.5, 0], pivot: [0.5, 1], offset: { x: 0, y: -2 } }));
    }
  });
})();
