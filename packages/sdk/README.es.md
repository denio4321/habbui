# habbui

[English](README.md) · Español · [Português](README.pt.md)

SDK para el **cliente HTML5 de Habbo** y para cualquier app **Pixi v8**. Sin dependencias.

```bash
npm install habbui
```

```js
import { Extension, HDirection, HPacket, HabboRoom, inject } from 'habbui';
```

O como script suelto (userscripts, extensiones sin bundler), con el global `Habbui`:

```html
<script src="https://cdn.jsdelivr.net/npm/habbui@0.1/dist/habbui.iife.min.js"></script>
```

| Import | Contenido | Necesita |
| --- | --- | --- |
| `habbui` | Todo lo de abajo excepto los módulos | navegador |
| `habbui/overlay` | Interfaz sobre cualquier app Pixi v8 | navegador |
| `habbui/protocol` | `HPacket`, `HMessage`, `HDirection`, parsers, expresiones G-Earth | nada (también Node) |
| `habbui/client` | Conexión con el cliente de Habbo, `Extension`, sala y overlays | cliente HTML5 de Habbo |
| `habbui/modules` | Módulos que se activan y desactivan (lo que usa Habbui Studio) | cliente HTML5 de Habbo |

> **Dónde se ejecuta.** El cliente de Habbo vive dentro de un iframe `/client/...` en la web del hotel. Tu código
> tiene que correr en el mundo `MAIN` de la página (no en el mundo aislado de una extensión), y lo más cómodo es
> dentro de ese iframe: en una extensión, `"world": "MAIN"` y `"all_frames": true`. Ver `examples/extension-template`.

¿Quieres crear y publicar tu propia extensión? Ver [Crear extensiones](../../docs/extensions.es.md).

---

## Paquetes (`habbui/protocol` + `habbui/client`)

La misma API que [G-Node](https://github.com/WiredSpast/G-Node) (`gnode-api`), pero dentro del cliente.

```js
import { Extension, HDirection, HPacket } from 'habbui';

const ext = new Extension({ name: 'demo', description: '', version: '1.0.0', author: 'yo' });

ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (msg) => {
  const p = msg.getPacket();
  console.log(p.readInteger());
  // msg.blocked = true;          // bloquear
  // p.replaceInt(6, 0);           // modificar
});
ext.interceptAll(HDirection.TOSERVER, (msg) => console.log(msg.getPacket().toString()));

await ext.run();
ext.sendToServer(new HPacket('{h:2103}{i:1}'));
ext.sendToClient(new HPacket(1234).appendString('hola', 'utf8'));
```

- **Entrantes**: llegan en claro y pasan por tus interceptores antes de que el cliente los procese.
- **Salientes**: los ves antes del cifrado RC4 del cliente. `sendToServer` cifra con el propio cliente.
- **Nombres**: el cliente solo trae headers numéricos. Para `interceptByNameOrHash('Users', …)` pasa una tabla:
  `new Extension(info, { packetNames: [{ direction: 'in', id: 1234, name: 'Users' }] })`.
- **Sulek, como G-Earth**: al conectar, la extensión también pide a [Sulek](https://api.sulek.dev) los nombres de la
  versión del cliente y los guarda en caché (`remotePacketInfo`, activado por defecto; una vez cargados, sus nombres de la
  build en marcha mandan sobre una entrada de `packetNames` que Sulek conoce con otro id; tus alias se mantienen, y
  antes de cargar (o si falla) manda `packetNames`; `packetStructures: [{ direction, name, structure }]` añade
  estructuras por nombre, sin ids). Sulek no manda
  cabeceras CORS: Habbui Studio lo pide desde su service worker, y fuera de Studio pasas tu propio
  `remotePacketInfo: (url) => …` que devuelva el texto.
- **Portar de G-Node**: cambia `import … from 'gnode-api'` por `import … from 'habbui'` y añade `packetNames`.
- `ext.dispose()` desengancha la extensión (G-Node no lo tiene).

### Registro de paquetes (formato G-Earth)

```js
import { formatLogLine } from 'habbui';

ext.onPacketLog((e) => {
  console.log(formatLogLine(e));   // Outgoing[2103] -> [0][0][0][6][8]7[0][0][0][1]
  console.log(e.expression);       // {h:2103}{i:1}
});
```

La estructura es **exacta**: para los salientes sale de los valores que codifica el cliente, y para los entrantes de
las lecturas que hace su parser. Cuando el cliente no procesa un paquete se adivina como G-Earth (`e.exact === false`).

### HPacket

| | |
| --- | --- |
| Crear | `new HPacket(header)`, `new HPacket(bytes)`, `new HPacket('{h:1}{i:5}{s:"x"}')`, `new HPacket('Users', HDirection.TOCLIENT)` |
| Leer | `readInteger/Short/UShort/Byte/Boolean/Long/Float/Double/String/LongString/Bytes`, `read('iSB…')` |
| Escribir | `append*`, `insert*`, `replace*`, `append('iSB', 1, 'a', true)`, `replaceAllStrings`, `replaceAllIntegers`… |
| Texto | `toString()` (bytes G-Earth), `toExpression('iS')`, `stringify()` / `constructFromString()` |
| Cadenas | latin1 por defecto, como gnode. Para tildes y emojis: `appendString(s, 'utf8')`, `readString('utf8')` |

Estructuras: `b` byte · `i` int · `s` short · `u` ushort · `l` long · `d` double · `f` float · `B` boolean · `S` string.

---

## Sala y overlays (`habbui/client`)

```js
import { HabboRoom } from 'habbui';

const room = await HabboRoom.attach();
room.objects();   // [{ id, kind: 'avatar' | 'object' | 'room', tags, sprites, bounds }]
room.sprites();   // cada pieza pintada: { flash, pixi, identifier, tag, bounds }
```

Pega cualquier contenido a un objeto o a una pieza:

```js
// Dibujo de Pixi, con (0,0) en la esquina superior izquierda del objeto
room.renderOnObject(id, ({ container, width, height, classes }) => {
  container.addChild(new classes.graphics().rect(0, 0, width, height).stroke(0x00ff88));
});

// Imagen, HTML o panel, con colocación
room.overlay(id, { image: 'https://…/icono.png', width: 24 }, { anchor: [0.5, 0], pivot: [0.5, 1] });
room.overlay(id, { label: 'Silla', dot: 0x94aaff }, { anchor: [0.5, 0], pivot: [0.5, 1] });   // etiqueta de texto, pintada en la sala
const tag = room.overlay(id, { html: '<b>hola</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1], offset: { x: 0, y: -4 } });
room.overlay(id, { panel: { title: 'Furni' }, body: 'info' }, { anchor: [1, 0] });

tag.set({ offset: { x: 0, y: -30 } });   // mover en caliente
tag.follow(otroId);                      // cambiar de objetivo
tag.destroy();

room.onFrame((objects) => { /* antes de cada fotograma */ });
```

| Opción | |
| --- | --- |
| `anchor` | Punto de la caja del objetivo, `[0..1, 0..1]`. Por defecto `[0, 0]`. |
| `pivot` | Punto del contenido que cae en `anchor`. Por defecto `[0, 0]`. |
| `offset` | Desplazamiento en píxeles. |
| `zoom` | HTML: escalar con el zoom de la sala. |
| `layer` | `'room'` (por defecto en etiquetas, imágenes y dibujos): con Pixi dentro de la sala, por debajo de las ventanas de Habbo y de los paneles de Habbui. `'dom'` (por defecto y única opción para HTML y paneles): capa HTML encima del canvas, por debajo de los paneles de Habbui pero por encima de las ventanas de Habbo. |
| `redraw` | Dibujo: `'once'` (por defecto: la primera vez y al cambiar el tamaño del objetivo), `'frame'` (cada fotograma) o `'manual'` (la primera vez y con `overlay.redraw()`; para dibujos que no usan `width`/`height`, como una etiqueta sobre un avatar). |
| `interactive` | `false` (por defecto, salvo paneles): solo visual, los clics pasan al juego y el texto no se selecciona. `true`: recibe ratón (en la capa de sala, con eventos de Pixi: `overlay.container.on('pointertap', …)`). |

Los dibujos e imágenes de Pixi van **dentro de la sala** (encima de los furnis, debajo de las ventanas del juego). El
HTML y los paneles van en una capa DOM encima de todo.

`identifier` es el id del objeto en el motor de sala del cliente. Todavía no está resuelto qué furni o qué habbo es
cada uno (tipo, id del servidor, nombre).

### Mover objetos

Mueve, aclara, oculta o escala un objeto de sala **solo en tu pantalla** (no se envía nada al servidor):

```js
const h = room.transformObject(id, { tiles: { x: 1 }, alpha: 0.5 });  // dx/dy en px con zoom 1, tiles: delta isométrico
h.set({ dy: -10, scale: 1.2, hidden: false });   // mezcla
h.get(); h.clear();                              // clear: el objeto vuelve a su sitio en el fotograma siguiente
room.transformedObjects(); room.clearTransforms();
```

`dx = (x − y)·32`, `dy = (x + y)·16 − z·32` con zoom 1; el desplazamiento se multiplica por el zoom actual de la sala. Se
aplica en cada fotograma a las piezas que tenga el objeto en ese momento (el cliente reutiliza los nodos de Pixi), al
principio del fotograma y antes de que los overlays midan su objetivo, así que los overlays siguen al objeto movido. En
módulos, `ctx.room.transformObject` se limpia al desactivar. El módulo "Mover objetos" (Alt + arrastrar) lo usa.

### Arrastrar objetos dibujados

Hace arrastrable con el ratón, el lápiz o el tacto cualquier objeto Pixi dibujado. `room.drag(node, opts)` acepta cualquier
cosa que hayas dibujado o creado (un Graphics, un Sprite, un Container) una vez que la has añadido a una capa:

```js
import { PixiLayer } from 'habbui';

const { graphics: Graphics } = room.target.classes();          // las clases de la app, no tu propio pixi.js
const g = new Graphics().circle(0, 0, 10).fill(0xff2bd6);      // cualquier cosa que dibujes: un Graphics, un Sprite, un Container
new PixiLayer(room.target).container.addChild(g);              // vale cualquier capa de la escena
let start;

const handle = room.drag(g, {
  onStart: () => { start = { x: g.x, y: g.y }; },
  onMove: (d) => g.position.set(start.x + d.local.dx, start.y + d.local.dy),   // d.dx/d.dy: px de pantalla; d.local: el espacio del padre
  onEnd: (d) => { if (d.cancelled) g.position.set(start.x, start.y); },         // Escape o perder el foco cancela
  onKey: (e) => e.key === 'ArrowLeft' ? (g.x -= 1, true) : false,               // teclas mientras es el control activo
  cursor: 'pointer',
  onHover: (p) => { g.alpha = p ? 1 : 0.7; }, // el puntero está encima (punto) o se va (null)
  onWheel: (e) => { g.scale.set(g.scale.x * (e.deltaY < 0 ? 1.1 : 0.9)); }, // la rueda encima; devuelve false para dejarla pasar al juego
});
handle.destroy();
```

La pulsación que empieza sobre el objeto no llega al juego; cualquier otra pulsación queda intacta. Tras pulsar el objeto,
este es el control activo y recibe las teclas a través de `onKey` hasta que pulses en otro sitio o pulses Escape. En los
módulos, `ctx.room.drag` se elimina automáticamente al desactivar el módulo. `handle.hits(clientX, clientY)` indica a otra
herramienta si una pulsación pertenece al asa, para que ninguna de las dos se quede con la misma pulsación. `onDeactivate(reason)` avisa de cuándo deja de ser el control activo, para que un menú dibujado pueda cerrarse solo. `cursor` también admite una palabra de cursor CSS de `DRAG_CURSORS` (como `'pointer'` o `'text'`) o una función `(punto, pressed) => palabra`; `cursor: false` no toca el cursor. Con `onWheel`, la rueda sobre el objeto va a tu módulo y no al juego. Dentro de un módulo, usa `ctx.ui.layer().container` en lugar de `new PixiLayer(...)`: se quita con el módulo.

---

## Interfaz sobre cualquier app Pixi v8 (`habbui/overlay`)

Funciona con cualquier web hecha con Pixi v8, no solo Habbo. Se engancha a los ganchos de arranque de Pixi
(`__PIXI_APP_INIT__`), así que debe cargarse **antes** que la app (`document_start`), o la app debe publicarse en
`window.__PIXI_APP__` / `__PIXI_DEVTOOLS__`, o puedes pasársela con `register(app)`.

```js
import { inject } from 'habbui/overlay';

const ui = await inject();
const panel = ui.panel({ title: 'Mi panel', persist: 'mi-panel' });      // arrastrable, plegable, recuerda posición
panel.body.append(ui.h('button', { class: 'pi-btn', onclick: () => ui.toast('hola') }, 'Probar'));

const player = ui.target.findByLabel('player');
ui.tag(player, 'Yo');                                                    // etiqueta que sigue al objeto
ui.anchor(miElemento, player, { bounds: [0.5, 1], align: [0.5, 0] });
ui.onFrame((t) => { /* después de cada render */ });

const { graphics: Graphics } = ui.target.classes();                      // clases DE LA APP, no un pixi.js propio
ui.pixi.add(new Graphics().circle(0, 0, 8).fill(0xffd23f));
```

- La capa DOM vive en un Shadow DOM, sigue al canvas (scroll, resize, pantalla completa) y no deja escapar a la
  página los eventos de tu interfaz (teclas, rueda, clics).
- La capa Pixi es un `Container` de la propia app, siempre encima. Úsala si el canvas está a pantalla completa por sí mismo.

---

## Módulos (`habbui/modules`)

Tres puntos de entrada: `habbui/modules` (el gestor completo, con instalación desde texto evaluado con `new Function`,
como siempre), `habbui/modules/core` (el mismo gestor **sin** evaluar texto, para donde no se permite código remoto,
como la versión de la Chrome Web Store de Studio: los módulos de terceros llegan por la cola
`globalThis.__habbuiQueue` y el almacenamiento y las actualizaciones se delegan en un `ModuleHost` que se pasa con
`modules.start({ host })`) y `habbui/modules/eval` (el único sitio con `new Function`; `habbui/modules` ya lo activa).

Opcional. Es lo que usa Habbui Studio: unidades que se activan y desactivan y que lo limpian todo al desactivarse.
Ver [docs/modules.es.md](../../docs/modules.es.md).

Módulos en varios archivos o TypeScript: `habbui build` los compila en el único `.js` legible que instala Studio y revisa el Market, y `habbui check` lo comprueba antes de subirlo (`npm i -D habbui esbuild`). Ver [Varios archivos o TypeScript](../../docs/modules.es.md#varios-archivos-o-typescript-habbui-build).

## Apoyar el proyecto

Gratuito y de código abierto. Si te resulta útil: [ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## Licencia

MIT
