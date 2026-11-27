# Habbui

[English](README.md) · Español · [Português](README.pt.md) · [habbui.deniolabs.dev](https://habbui.deniolabs.dev)

SDK y herramientas para crear extensiones del **cliente HTML5 de Habbo** (el cliente "classic-js", que se pinta con
Pixi v8). Corre dentro del propio cliente, así que no hace falta G-Earth ni un proxy. No tiene dependencias.

| Paquete | Qué es |
| --- | --- |
| [`habbui`](packages/sdk) | El SDK, publicable en npm. Interfaz sobre Pixi v8, paquetes con la API de G-Node, conexión con el cliente y overlays sobre la sala. Se usa tal cual, sin módulos. |
| [`habbui-studio`](packages/studio) | Extensión de Chrome al estilo G-Earth: gestor de módulos, packet logger, inyector de paquetes e inspector de sala. Construida con el SDK. |

## Qué hace

- Lee los paquetes descifrados en los dos sentidos y los muestra en formato G-Earth (`{h:2103}{i:42}`), con la
  estructura que lee el propio cliente.
- Intercepta, bloquea, modifica e inyecta paquetes con la API de G-Node (`Extension`, `HPacket`, `HMessage`…). Para
  portar una extensión de G-Node normalmente basta con cambiar el `import`.
- Lista los furnis y avatares que se están pintando en la sala y permite dibujar encima: gráficos de Pixi, imágenes,
  HTML o paneles que siguen al objeto y a la cámara.
- Pone interfaz encima de cualquier app Pixi v8, no solo de Habbo.

```js
import { Extension, HDirection, HabboRoom } from 'habbui';

const ext = new Extension({ name: 'hola', description: '', version: '1.0.0', author: 'yo' });
ext.interceptAll(HDirection.TOCLIENT, (msg) => console.log(msg.getPacket().toString()));
await ext.run();

const room = await HabboRoom.attach();
room.overlay(room.objects()[0].id, { html: '<b>¡Hola!</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1] });
```

Para empaquetar tu código como extensión de Chrome, mira [docs/extensions.es.md](docs/extensions.es.md) y la plantilla
en [`examples/extension-template`](examples/extension-template).

## Estructura

```
packages/
  sdk/          habbui — el SDK (src/overlay, src/protocol, src/client, src/modules.ts), tests y playground
  studio/       habbui-studio — la extensión de Chrome y sus módulos integrados
examples/
  extension-template/   extensión propia mínima usando el SDK sin módulos
docs/
  extensions.es.md      crear extensiones
  modules.es.md         cómo escribir módulos para Habbui Studio
  html5-client.es.md    cómo funciona el cliente por dentro y cómo se engancha Habbui
site/                   habbui.deniolabs.dev
```

## Desarrollo

```bash
npm install
npm run build        # SDK + Studio
npm test             # tests del protocolo
npm run playground   # app Pixi de prueba con overlays en http://localhost:5181/playground/
```

Para probar Studio: `chrome://extensions` → Modo de desarrollador → Cargar descomprimida → `packages/studio/dist`.

## Estado

Versión 0.1. Probado contra la build `114_classic-js` en Habbo.fi, donde se pilota el cliente HTML5.

- Los nombres internos del cliente están ofuscados y **cambian en cada versión**. Habbui no depende de ellos: localiza
  las piezas por nombres públicos y por la forma de su código. Ver [docs/html5-client.es.md](docs/html5-client.es.md).
- Los **headers** de los paquetes también cambian con cada versión, y el cliente no trae sus nombres. Interceptar por
  header funciona siempre; para interceptar por nombre (`'Users'`, `'Chat'`…) hay que darle una tabla de nombres.

## Apoyar el proyecto

Habbui es gratis. Si te sirve y quieres apoyarlo: [ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## Aviso

Proyecto independiente, sin relación con Sulake ni con Habbo. Los términos de uso de Habbo prohíben las herramientas
de terceros que modifican el cliente; usarlo es responsabilidad tuya.

## Licencia

[MIT](LICENSE)
