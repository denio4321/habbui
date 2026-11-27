# Escribir módulos

Un módulo es una unidad que el usuario activa y desactiva en Habbui Studio. Todo lo que crea a través de su contexto
(interceptores, paneles, overlays, bucles por fotograma) **se deshace solo al desactivarlo**: no hay que escribir la
limpieza a mano.

Si solo quieres una extensión propia, no necesitas módulos: usa el SDK directamente (ver
`examples/extension-template`).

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
| `ctx.storage` | `get(clave, porDefecto)` / `set(clave, valor)`, guardado por módulo. |
| `ctx.log(...)` | Consola con el nombre del módulo. |
| `ctx.onCleanup(fn)` | Se llama al desactivar. |

Si `setup` lanza un error, el módulo queda desactivado y el error aparece en el panel de Studio.

## Registrar

En Studio, añade el módulo a la lista de `packages/studio/src/content.ts`. Fuera de Studio:

```ts
import { modules } from 'habbui/modules';
modules.register(latencia);
await modules.start({ title: 'Mis módulos' });   // abre el gestor y arranca los activos
```
