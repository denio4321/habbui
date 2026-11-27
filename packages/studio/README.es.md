# Habbui Studio

[English](README.md) · Español · [Português](README.pt.md)

Extensión de Chrome al estilo G-Earth para el cliente HTML5 de Habbo, construida con el SDK [`habbui`](../sdk).
No necesita G-Earth ni proxy: trabaja dentro del propio cliente.

## Instalar

```bash
npm install
npm run build
```

En Chrome: `chrome://extensions` → **Modo de desarrollador** → **Cargar descomprimida** → `packages/studio/dist`.
Entra en el hotel con **Play in browser**. Tras cambiar el código: `npm run build`, ↻ en la tarjeta de la extensión y
recarga el juego.

## Módulos integrados

El **botón con el icono** del borde izquierdo (o **Alt+H**) abre el menú de Studio: un interruptor por módulo, otro
para mostrar u ocultar todos los paneles y la sección **Instalar módulo** (archivo `.js`, código pegado o URL). Cada
panel de módulo tiene **chincheta** (sigue visible aunque ocultes el resto) y **✕** (apaga el módulo). El estado se
guarda entre sesiones; los overlays de la sala siguen visibles al ocultar los paneles.

| Módulo | |
| --- | --- |
| **Packet logger** | Paquetes descifrados en los dos sentidos, con bytes y expresión G-Earth exacta. Filtro, pausa, copiar. |
| **Packet injector** | Envía expresiones G-Earth (`{h:2103}{i:1}`, `{out:Nombre}{s:"x"}` o bytes) al servidor o al cliente. Con historial. |
| **Room inspector** | Id sobre cada objeto pintado en la sala y recuadro en los avatares. |

El SDK queda disponible en la consola del frame del cliente como `window.Habbui`.

## Desarrollar con recarga automática

```bash
npm run dev
```

Carga **una sola vez** la extensión de desarrollo: `chrome://extensions` → Cargar descomprimida →
`packages/studio/dist-dev` (quita la versión normal mientras la uses). A partir de ahí, al guardar:

- **Un módulo de Studio** (`src/`): se sustituye en caliente. No se recarga el juego; sigues en la sala.
- **El SDK** (`packages/sdk/src/`): se recargan solas la extensión y la pestaña del juego.

La extensión de desarrollo tiene además un service worker que escucha a `localhost:5199`. La versión normal no
incluye nada de esto.

## Añadir un módulo

Crea `src/modules/mi-modulo.ts` (ver [docs/modules.es.md](../../docs/modules.es.md)), regístralo en `src/content.ts` y
vuelve a compilar.

## Nombres de paquetes

`src/packet-names.ts` tiene los headers identificados de la build actual. Cambian con cada versión del cliente.
