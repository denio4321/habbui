# Escribir módulos

[English](modules.md) · Español · [Português](modules.pt.md)

Un módulo es una unidad que el usuario activa y desactiva en Habbui Studio. Todo lo que crea a través de su contexto
(interceptores, paneles, overlays, bucles por fotograma) **se deshace solo al desactivarlo**: no hay que escribir la
limpieza a mano.

Si solo quieres una extensión propia, no necesitas módulos: usa el SDK directamente (ver
`examples/extension-template` y [Crear extensiones](extensions.es.md)).

```ts
import { HDirection } from 'habbui';
import type { ModuleDefinition } from 'habbui/modules';

export const latencia: ModuleDefinition = {
  id: 'latencia',                 // estable: se usa para guardar si está activo
  name: 'Latencia',
  description: 'Muestra el ping con el servidor.',
  version: '1.0.0',
  author: 'yo',
  enabledByDefault: false,

  setup(ctx) {
    const label = ctx.ui.h('div', null, '…');
    ctx.ui.panel({ title: 'Latencia', width: 160 }).body.append(label);

    const sent = new Map<number, number>();
    ctx.ext.interceptByHeaderId(HDirection.TOSERVER, 2103, (m) => { sent.set(m.getPacket().readInteger(), performance.now()); });
    ctx.ext.interceptByHeaderId(HDirection.TOCLIENT, 636, (m) => {
      const t = sent.get(m.getPacket().readInteger());
      if (t) label.textContent = `${Math.round(performance.now() - t)} ms`;
    });

    // Si necesitas limpiar algo propio:
    const timer = setInterval(() => {}, 1000);
    ctx.onCleanup(() => clearInterval(timer));   // o `return () => clearInterval(timer)`
  },
};
```

## El contexto

| | |
| --- | --- |
| `ctx.ext` | Una `Extension` ya conectada (API de G-Node), con la tabla de nombres de Studio. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`. `ctx.room.raw` es el `HabboRoom` completo. |
| `ctx.ui` | `panel()` (recuerda su posición por módulo), `toast()`, `h()`. `ctx.ui.raw` es la inyección completa. |
| `ctx.storage` | `get(clave, porDefecto)` / `set(clave, valor)`, separado por módulo; con Studio vive en la extensión y sin Studio no es privado (ver abajo). |
| `ctx.log(...)` | Consola con el nombre del módulo. |
| `ctx.onCleanup(fn)` | Se llama al desactivar. |

Si `setup` lanza un error, el módulo queda desactivado y el error aparece en el panel de Studio.

## Aislamiento y secretos

Los módulos **no están aislados** entre sí. Studio los ejecuta en el mismo contexto JavaScript que la página de Habbo,
porque necesitan acceso directo al cliente.

- `ctx.storage` con Studio vive en el almacenamiento de la extensión, separado por módulo y con una capacidad que solo
  lleva el script de ese módulo: leer el `localStorage` de la página ya no lo revela a la página, a un XSS, a otras
  extensiones ni a otros módulos, y se borra al desinstalar el módulo. Sin Studio (SDK en un userscript u otra
  extensión) los datos siguen en el `localStorage` de la página con el prefijo `habbui:<id>:`, que no protege nada.
- Un módulo puede sustituir funciones globales o del SDK e interceptar lo que hacen los demás.
- No guardes en `ctx.storage` contraseñas, tokens de APIs ni nada que no quieras que lea otro módulo instalado.

Qué sigue sin protegerse, incluso bajo Studio: el código del mismo contexto de la página (un módulo malicioso, un XSS o
una extensión en el mundo MAIN) que enganche activamente el SDK, `chrome.runtime.sendMessage` o el propio módulo puede
interceptar los datos cuando el módulo los usa. Los ajustes de los módulos integrados (packet-logger, packet-injector)
y la posición de los paneles siguen en `localStorage`. La protección real es instalar solo módulos revisados o de
confianza.

## Instalar un módulo en Studio sin compilar nada

> [!WARNING]
> **El código de un módulo es peligroso si no sabes de dónde viene.** Se ejecuta dentro del juego con tu sesión
> abierta: puede leer tus mensajes privados, hablar, comerciar o gastar créditos en tu nombre y mandar tus datos a otra
> web. Nadie revisa los módulos. Instala solo código que hayas leído o de alguien de confianza, y nunca pegues código
> porque alguien te lo pida en el juego. Studio enseña este aviso y pide confirmación antes de instalar.

Un módulo puede ser un único fichero `.js` que llame a `Habbui.modules.register(...)`:

```js
// latencia.js
Habbui.modules.register({
  id: 'latencia',
  name: 'Latencia',
  description: 'Muestra el ping con el servidor.',
  version: '1.0.0',
  setup(ctx) {
    const label = ctx.ui.h('div', null, '…');
    ctx.ui.panel({ title: 'Latencia', width: 160 }).body.append(label);
    // …
  },
});
```

**Versión de la Chrome Web Store.** Allí los módulos de terceros se ejecutan como scripts de usuario de Chrome: activa
**Permitir secuencias de comandos del usuario** en los detalles de la extensión (el menú muestra un botón **Activar** que abre esa
página). La revisión es una ventana aparte de la extensión con el código **completo**, el origen, el aviso y la casilla,
y no se registra nada hasta que aceptas allí; el módulo debe declarar un `id: '…'` literal, que Studio lee antes de
ejecutar nada. En el ZIP de GitHub (descomprimida) y en el playground la revisión sigue dentro del juego y el código se
evalúa, como antes. Los módulos de la versión anterior (guardados en la página del juego) se ofrecen para migrar
(«Tienes N módulos de la versión anterior»).

En el menú de Studio (botón del borde izquierdo o Alt+H) → **Instalar módulo**: desde un archivo `.js`, pegando el
código o desde una URL `https://`. Antes de ejecutarlo, Studio enseña de dónde viene, el tamaño y las primeras
líneas, y pide confirmación: el código corre dentro del juego con acceso a la cuenta. Los módulos instalados se
guardan y se cargan solos; cada uno tiene su interruptor y un botón **Quitar**.

Entradas más rápidas: suelta un `.js` en cualquier parte del menú para ir directo a la revisión, o usa los tres botones
(archivo, URL, pegar). Actualizar un módulo ya instalado desde el mismo origen es un clic, sin casilla. Los módulos
instalados por URL se comprueban al abrir el menú (como mucho cada 10 minutos) y muestran una píldora **Actualizar**.
En uno instalado desde archivo, **Vigilar archivo** (Chromium, File System Access API) lo recarga cada vez que guardas:
el bucle de desarrollo. Tras recargar la página, pulsa **Reanudar vigilancia** para volver a dar acceso. La lista
**Catálogo**, al final, instala las demos del catálogo de Habbui con un solo botón.

`module.exports = { id, name, setup }` también vale.

## Paneles de módulo

Los paneles creados con `ctx.ui.panel()` traen:

- **Chincheta**: un panel fijado se sigue viendo aunque se oculten los demás desde el menú.
- **✕**: apaga el módulo entero (lo mismo que su interruptor en el menú).
- El último panel que tocas pasa por encima de los demás. Se arrastran, se pliegan y se redimensionan, y recuerdan
  posición, tamaño, plegado y si están fijados.

## Registrar

En Studio, añade el módulo a la lista de `packages/studio/src/content.ts`. Fuera de Studio:

```ts
import { modules } from 'habbui/modules';
modules.register(latencia);
await modules.start({ title: 'Mis módulos' });   // abre el gestor y arranca los activos
```
