# El cliente HTML5 por dentro

[English](html5-client.md) · Español · [Português](html5-client.pt.md)

Notas sobre cómo está hecho el cliente "classic-js" de Habbo y cómo se engancha Habbui. Medido sobre las builds
`113_classic-js` (Electron) y `114_classic-js` (web), noviembre de 2026.

## Qué es

No es un cliente nuevo: es el **cliente AIR/Flash de siempre transpilado a JavaScript**. El manifiesto declara
`protocol: "FLASH32"` y los módulos son los clásicos (`habbo-room-ui-com`, `habbo-catalog-com`…, empaquetados como
`.hab`). Un runtime propio emula la lista de visualización de Flash y pinta con **Pixi v8** (WebGL o WebGPU).

- **Web**: habbo.fi → *Play in browser* → `/hotel`, que carga el cliente en un iframe del mismo origen
  `/client/v2/…` con `HabboAirLauncher.browser.js`.
- **Electron**: el launcher descarga `classic-electron/…/native-release.json`, un host `HabboClassicWin.zip` y el
  `app.asar` del cliente, y comprueba su SHA-256 al descargarlos.

## Puntos de entrada

- Hasta la build 122, `globalThis.__habboAirLauncher = { application, stage, habboAir }` dentro del iframe. Ya no existe desde la build 126 (y los ganchos de devtools de Pixi están vacíos). Habbui encuentra la `Application` de Pixi y la raíz `HabboAir` con un toque temprano a `Object.defineProperty` en `document_start` (`habbui/early`).
- Pixi v8 llama a `globalThis.__PIXI_APP_INIT__` / `__PIXI_RENDERER_INIT__` al arrancar.

## Ofuscación

Los miembros internos se renombran a `_r<hash>` y las clases a `_i<hash>`, y **los hashes cambian en cada build**
(el mismo campo era `_r2e493d27a755f3` en la 113 y `_rce0a6080df501d` en la 114). Habbui nunca usa esos nombres.
Se apoya en:

- **Nombres públicos que sobreviven**: `send`, `sendUnencrypted`, `processReceivedData`, `setEncryption`,
  `encode`, `getMessageArray`, `parse`, `flush`, `parserClass`, `connection`, `identifier`, `tag`, `children`,
  `name`, `writeBytes`, `flush`, `toUint8Array`, `_id`, `_data`…
- **La forma del código**: se lee el código fuente de un método público (`Function.prototype.toString`) y se
  extrae con expresiones regulares el nombre ofuscado del campo que usa. Por ejemplo, en `send()`:
  `this.<codec>.encode(id, msg.getMessageArray())` y `this.<cifrador>.<método>(t), this.<socket>.writeBytes(t)`.
- **Cadenas de error**: el registro de mensajes se encuentra buscando el método que lanza
  `"Unknown message event class"`.

## Red

- `WebSocket` a `wss://game-fi.habbo.com:30001/websocket`, subprotocolo `habbo-classic`, binario.
- Formato clásico: `[int32 longitud][int16 header][datos]`, big-endian. Cadenas con prefijo `uint16` en UTF-8.
- **Servidor → cliente en claro. Cliente → servidor cifrado con RC4** (implementado en JS, tras un intercambio
  Diffie-Hellman).
- El `ClientHello` envía `[releaseId, "FLASH32", plataforma, …]`, p.ej. `114_classic-js-a1a5852f502f`.

## Cómo engancha Habbui los paquetes

La conexión es un objeto del cliente; Habbui tapa dos métodos en esa instancia (no en el prototipo):

- **`processReceivedData()`**: al llamarse, el búfer de entrada de la conexión tiene los bytes descifrados desde la
  posición 0. Habbui los parte en paquetes, los pasa por los interceptores y reescribe el búfer si algo cambió.
- **`send(composer)`**: Habbui codifica igual que el cliente (`codec.encode(id, getMessageArray())`) para ver los
  bytes en claro. Si una extensión los modifica, los cifra con el cifrador del cliente y los escribe en su socket,
  así que el estado de RC4 sigue sincronizado.

Para el registro, Habbui también envuelve el método del codec que parte los entrantes en envoltorios (`_id`, `_data`)
e instrumenta los métodos de lectura de esos envoltorios: así sabe qué leyó el parser del cliente y obtiene la
estructura exacta de cada paquete.

## Registro de mensajes

Un objeto con tres `Map`: nombre de clase de composer → header, nombre de clase de evento → header, y header →
eventos con listener. Los nombres de clase están ofuscados (`_i…`), así que sirven como identificador dentro de una
build pero no como nombre legible. En la 114: 603 composers y 622 eventos.

Los headers **no** coinciden con los últimos datos públicos de Sulek (de 2023) y cambian entre versiones: hay que
mantener una tabla de nombres por build.

## Sala

- La sala se pinta en un DisplayObject Flash llamado `canvas_scene` (dentro de `canvas`); hay uno por cada vista de
  sala, incluidas las previsualizaciones.
- Sus `children` son `ExtendedSprite` con dos campos públicos:
  - `identifier`: id del objeto en el motor de sala, compartido por todas sus piezas.
  - `tag`: `avatar`, `plane.wall@N`, `plane.floor@N`… (vacío en la mayoría de furnis).
- Cada DisplayObject emulado guarda su nodo de Pixi en un campo cuya etiqueta coincide con su `name`; de ahí salen
  las cajas en pantalla.
- Las ventanas del juego son contenedores de Pixi con etiqueta `GC {nombre}`.

Pendiente: resolver `identifier` → objeto del motor (tipo de furni, id del servidor, nombre del habbo).
