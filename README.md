# Habbui

SDK y herramientas para crear extensiones del **cliente HTML5 de Habbo** (el cliente "classic-js" que se pinta con
Pixi v8), directamente en el navegador. Sin G-Earth, sin proxys y sin dependencias.

| Paquete | Qué es |
| --- | --- |
| [`habbui`](packages/sdk) | El SDK, publicable en npm. Interfaz sobre Pixi v8, paquetes con la API de G-Node, conexión con el cliente y overlays sobre la sala. Se usa tal cual, sin módulos. |
| [`habbui-studio`](packages/studio) | Extensión de Chrome al estilo G-Earth: gestor de módulos, packet logger, inyector de paquetes e inspector de sala. Construida con el SDK. |

## Qué puedes hacer

- **Leer los paquetes descifrados** en los dos sentidos, en formato G-Earth (`{h:2103}{i:42}`), con la estructura
  exacta que lee el cliente.
- **Interceptar, bloquear, modificar e inyectar** paquetes con la misma API que G-Node (`Extension`, `HPacket`,
  `HMessage`…). Portar una extensión de G-Node es cambiar el `import`.
- **Detectar los objetos que se pintan en la sala** (furnis, avatares) y **dibujar encima**: gráficos de Pixi,
  imágenes, HTML o paneles, pegados al objeto y siguiendo la cámara.
- **Poner interfaz encima de cualquier app Pixi v8**, no solo Habbo.

```js
import { Extension, HDirection, HabboRoom } from 'habbui';

const ext = new Extension({ name: 'hola', description: '', version: '1.0.0', author: 'yo' });
ext.interceptAll(HDirection.TOCLIENT, (msg) => console.log(msg.getPacket().toString()));
await ext.run();

const room = await HabboRoom.attach();
room.overlay(room.objects()[0].id, { html: '<b>¡Hola!</b>' }, { anchor: [0.5, 0], pivot: [0.5, 1] });
```

## Estructura

```
packages/
  sdk/          habbui — el SDK (src/overlay, src/protocol, src/client, src/modules.ts), tests y playground
  studio/       habbui-studio — la extensión de Chrome y sus módulos integrados
examples/
  extension-template/   extensión propia mínima usando el SDK sin módulos
docs/
  cliente-html5.md      cómo funciona el cliente por dentro y cómo se engancha Habbui
  modulos.md            cómo escribir módulos para Habbui Studio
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
  las piezas por nombres públicos y por la forma de su código. Ver [docs/cliente-html5.md](docs/cliente-html5.md).
- Los **headers** de los paquetes también cambian con cada versión, y el cliente no trae sus nombres. Interceptar por
  header funciona siempre; para interceptar por nombre (`'Users'`, `'Chat'`…) hay que darle una tabla de nombres.

## Apoyar el proyecto

Habbui es gratuito y lo seguirá siendo. Si te resulta útil, puedes invitar a un café en
[ko-fi.com/denio4321](https://ko-fi.com/denio4321).

## Aviso

Proyecto independiente, sin relación con Sulake ni con Habbo. Los términos de uso de Habbo prohíben las herramientas
de terceros que modifican el cliente; usarlo es responsabilidad tuya.

## Licencia

[MIT](LICENSE)
