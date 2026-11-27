// Plantilla: una extensión propia con el SDK de Habbui (sin módulos ni Studio).
// Copia aquí dist/habbui.iife.js del paquete `habbui` (ver README de esta carpeta).
(async () => {
  // La web de Habbo carga el cliente en un iframe /client/...: solo actuamos ahí.
  if (!location.pathname.startsWith('/client/')) return;
  const { Extension, HDirection, HabboRoom, inject, h } = Habbui;

  // 1) Paquetes, con la API de G-Node.
  const ext = new Extension({ name: 'mi-extension', description: 'Plantilla', version: '0.1.0', author: 'yo' });
  ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (msg) => {
    console.log('latencia: respuesta', msg.getPacket().readInteger());
  });
  await ext.run();

  // 2) Interfaz encima del juego.
  const ui = await inject();
  const panel = ui.panel({ title: 'Mi extensión', x: 16, y: 16, width: 240 });
  const info = h('div', null, 'Conectado');
  panel.body.append(info);

  // 3) Overlays sobre los objetos de la sala.
  const room = await HabboRoom.attach();
  const tagged = new Map();
  room.onFrame((objects) => {
    info.textContent = `${objects.filter((o) => o.kind === 'avatar').length} avatares en la sala`;
    for (const o of objects) {
      if (o.kind !== 'avatar' || tagged.has(o.id)) continue;
      tagged.set(o.id, room.overlay(o.id, { html: '<b style="color:#fff;text-shadow:0 1px 2px #000">★</b>' },
        { anchor: [0.5, 0], pivot: [0.5, 1], offset: { x: 0, y: -2 } }));
    }
  });
})();
