# Crear extensiones

[English](extensions.md) · Español · [Português](extensions.pt.md)

Hay tres formas de publicar algo hecho con Habbui. Elige según quién lo ejecuta y cuánto quieres mantener:

| | Qué publicas | Útil para |
| --- | --- | --- |
| [Módulo de Studio](#1-un-módulo-de-studio) | Un único archivo `.js` | La mayoría de herramientas. El usuario lo instala desde el menú de Studio; activar, desactivar y limpiar viene incluido. |
| [Tu propia extensión de Chrome](#2-tu-propia-extensión-de-chrome) | Una carpeta con `manifest.json` | Un producto independiente, con nombre, icono y ajustes propios, sin Studio. |
| [Script inyectado](#3-userscripts-y-el-cliente-de-escritorio) | Un script | Gestores de userscripts, la consola del navegador o el cliente de escritorio (Electron). |

Las tres usan el mismo SDK, así que el código pasa de una a otra con pocos cambios.

## Dónde se ejecuta tu código

La página del hotel carga el juego dentro de un iframe en `/client/...`. Los objetos del juego viven en el **mundo
principal** de ese marco, así que tu código tiene que correr allí también:

- En una extensión de Chrome: `"world": "MAIN"` y `"all_frames": true` en el content script.
- Descarta todos los demás marcos: `if (!location.pathname.startsWith('/client/')) return;`
- Carga en `document_start`: desde la build 126 el cliente ya no publica `__habboAirLauncher`, y Habbui encuentra la
  `Application` de Pixi y `HabboAir` con un toque temprano a `Object.defineProperty` (`habbui/early`, `installEarlyCapture()`).
  Vale igual para otras apps Pixi v8, para que el overlay pueda atrapar la app mientras arranca.

Cosas que cambian con cada build del cliente:

- **Headers de paquetes.** Interceptar por id de header siempre funciona; interceptar por nombre necesita una tabla de
  nombres (ver [Nombres de paquetes](#nombres-de-paquetes)).
- **Nombres internos** del cliente (`_r1a2b…`). Habbui no depende de ellos y tu extensión tampoco debería: usa el SDK
  en vez de meter mano en el cliente.

## 1. Un módulo de Studio

> [!WARNING]
> **El código de un módulo es peligroso si no sabes de dónde viene.** Se ejecuta dentro del juego con tu sesión
> abierta: puede leer tus mensajes privados, hablar, comerciar o gastar créditos en tu nombre y mandar tus datos a otra
> web. Nadie revisa los módulos. Instala solo código que hayas leído o de alguien de confianza, y nunca pegues código
> porque alguien te lo pida en el juego. Studio enseña este aviso y pide confirmación antes de instalar.

Un módulo es un script normal que llama a `Habbui.modules.register()`. Todo lo que crea a través de `ctx`
(interceptores, paneles, overlays, bucles por fotograma) se deshace cuando el usuario lo apaga.

```js
// latency.js
Habbui.modules.register({
  id: 'latency',              // estable: se usa para recordar si está activo
  name: 'Latency',
  description: 'Round-trip time to the server.',
  version: '1.0.0',
  author: 'you',

  setup(ctx) {
    const label = ctx.ui.h('div', { class: 'pi-mono' }, '…');
    ctx.ui.panel({ title: 'Latency', width: 160 }).body.append(label);

    const sent = new Map();
    ctx.ext.interceptByHeaderId(Habbui.HDirection.TOSERVER, 2103, (m) => {
      sent.set(m.getPacket().readInteger(), performance.now());
    });
    ctx.ext.interceptByHeaderId(Habbui.HDirection.TOCLIENT, 636, (m) => {
      const t = sent.get(m.getPacket().readInteger());
      if (t) label.textContent = `${Math.round(performance.now() - t)} ms`;
    });

    const timer = setInterval(() => sent.clear(), 60_000);
    return () => clearInterval(timer);   // o ctx.onCleanup(...)
  },
});
```

Para probarlo: abre el menú de Studio (el botón del borde izquierdo o **Alt+H**) → **Instalar módulo** → elige el
archivo, pega el código o da una URL `https://`. Studio enseña de dónde viene y sus primeras líneas antes de
ejecutarlo.

Lo que te da `ctx`:

| | |
| --- | --- |
| `ctx.ext` | Una `Extension` conectada (API de G-Node) con los nombres de paquetes de Studio. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`. |
| `ctx.ui` | `panel()`, `toast()`, `h()`, `layer()`. Los paneles recuerdan posición y tamaño, se pueden fijar, y su ✕ apaga el módulo. |
| `ctx.storage` | `get(key, fallback)` / `set(key, value)`, por módulo; con Studio en la extensión, sin Studio en el `localStorage` de la página y no es privado ([ver](modules.es.md#aislamiento-y-secretos)). |
| `ctx.log(...)` | Salida de consola con el nombre del módulo como prefijo. |
| `ctx.onCleanup(fn)` | Se ejecuta cuando el módulo se apaga. |

Si `setup` lanza un error, el módulo queda apagado y el error aparece en el menú. Más detalle, incluidos los módulos
TypeScript integrados en Studio: [modules.es.md](modules.es.md).

## 2. Tu propia extensión de Chrome

Parte de [`examples/extension-template`](../examples/extension-template). Son tres archivos:

```
manifest.json
habbui.iife.js      copiado de node_modules/habbui/dist/ (o packages/sdk/dist/ en este repo)
content.js          tu código
```

```json
{
  "manifest_version": 3,
  "name": "My Habbo extension",
  "version": "0.1.0",
  "content_scripts": [{
    "matches": ["https://www.habbo.fi/*"],
    "js": ["habbui.iife.js", "content.js"],
    "run_at": "document_idle",
    "world": "MAIN",
    "all_frames": true
  }]
}
```

```js
// content.js
(async () => {
  if (!location.pathname.startsWith('/client/')) return;
  const { Extension, HDirection, HPacket, HabboRoom, inject, h } = Habbui;

  // Paquetes
  const ext = new Extension({ name: 'my-extension', description: '', version: '0.1.0', author: 'you' });
  ext.interceptByHeaderId(HDirection.TOCLIENT, 2899, (msg) => {   // Chat (build 114)
    const p = msg.getPacket();
    const index = p.readInteger();
    const text = p.readString('utf8');
    if (text.includes('spoiler')) msg.blocked = true;
  });
  await ext.run();

  // Interfaz sobre el juego
  const ui = await inject();
  const panel = ui.panel({ title: 'My extension', persist: 'my-extension', closable: true });
  panel.body.append(h('button', { class: 'pi-btn', onclick: () => ext.sendToServer(new HPacket('{h:2777}{i:1}')) }, 'Wave'));

  // Overlays sobre objetos de la sala
  const room = await HabboRoom.attach();
  room.onFrame((objects) => { /* se ejecuta antes de cada fotograma */ });
})();
```

Cárgala en `chrome://extensions` → **Modo de desarrollador** → **Cargar descomprimida** → tu carpeta, y entra al hotel
con **Play in browser**. Tras un cambio: ↻ en la tarjeta de la extensión y recarga el juego.

### Con un bundler

Si prefieres TypeScript y `import`s, instala el paquete y empaqueta en un único archivo IIFE:

```bash
npm install habbui
npx esbuild src/content.ts --bundle --format=iife --outfile=dist/content.js
```

```ts
import { Extension, HDirection, HabboRoom, inject } from 'habbui';
```

Importa solo lo que uses (`habbui/protocol`, `habbui/client`, `habbui/overlay`) para que el bundle sea pequeño.
`habbui/protocol` también funciona en Node, lo que viene bien para tests unitarios del parseo de paquetes.

### Convertir una extensión de G-Node

Cambia `import … from 'gnode-api'` por `import … from 'habbui'`, pasa una tabla `packetNames` si interceptas por
nombre y quita el código de conexión con G-Earth: `ext.run()` se engancha directamente al cliente. `ext.dispose()` lo
desengancha.

## 3. Userscripts y el cliente de escritorio

El mismo código que `content.js`, cargado después de la build IIFE:

- **Gestores de userscripts**: `@match https://www.habbo.fi/client/*`, `@run-at document-idle`, `@grant none` (para
  que corra en la página) y `@require https://cdn.jsdelivr.net/npm/habbui@0.1/dist/habbui.iife.min.js`.
- **Consola**: abre DevTools, elige el marco `/client/...` en el selector de contexto, pega el IIFE y luego tu código.
- **Cliente de escritorio**: es una app Electron que ejecuta el mismo cliente. Añade los dos scripts a la página que
  carga. Guarda una copia de los archivos originales: una actualización los reemplaza.

## Nombres de paquetes

El cliente solo conoce headers numéricos. Para interceptar por nombre, dale una tabla a la `Extension`:

```js
const ext = new Extension(info, {
  packetNames: [
    { direction: 'in', id: 2899, name: 'Chat' },
    { direction: 'out', id: 2385, name: 'Chat' },
  ],
});
ext.interceptByNameOrHash(HDirection.TOCLIENT, 'Chat', (msg) => { /* … */ });
```

Los módulos de Studio ya reciben la tabla de Studio. Para encontrar un header por tu cuenta, activa el **registro de
paquetes**, haz lo que quieras en el juego y mira qué pasa. Los headers cambian con cada build del cliente, así que
guárdalos en un solo lugar.

## Ser buen vecino

- Los overlays son visuales por defecto (`interactive: false`): los clics pasan al juego. Hazlos interactivos solo
  cuando necesiten el ratón.
- Trabaja una vez por fotograma como máximo. `room.onFrame` te da los objetos ya calculados; no recorras la escena
  tú mismo.
- Limpia: `ext.dispose()`, `overlay.destroy()`, `panel.destroy()`. Los módulos de Studio lo hacen por ti.
- Pregunta antes de enviar paquetes en nombre del usuario. Los paquetes inyectados no se distinguen de los suyos.

## Publicar

- **Módulo de Studio**: aloja el `.js` donde quieras por `https://` (una release de GitHub, la URL raw de un gist) y
  comparte el enlace.
- **Extensión de Chrome**: comprime la carpeta en un zip para la Chrome Web Store, o compártela para **Cargar
  descomprimida**.
- Di con claridad qué envía y qué lee tu extensión. Los términos de Habbo no permiten herramientas que modifiquen el
  cliente; los usuarios las ejecutan bajo su propia responsabilidad.
