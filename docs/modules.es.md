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

> Studio instala **un único archivo `.js` de script clásico** (más abajo): un `import`/`export` de nivel superior es un
> error de sintaxis. La forma con `import`/`export` de arriba es la que escribes en un proyecto y la entrada de
> `habbui build`, o la que registras tú con `modules.register` (ver [Registrar](#registrar)).

## El contexto

| | |
| --- | --- |
| `ctx.ext` | Una `Extension` ya conectada (API de G-Node), con la tabla de nombres de Studio. |
| `ctx.room` | `objects()`, `object(id)`, `overlay()`, `renderOnObject()`, `renderOnSprite()`, `onFrame()`, `drag()`. `ctx.room.raw` es el `HabboRoom` completo. |
| `ctx.ui` | `panel()` (recuerda su posición por módulo), `toast()`, `h()`, `layer()` (una capa Pixi sobre el juego, se quita al desactivar; `raise()` la trae al frente). `ctx.ui.raw` es la inyección completa. |
| `ctx.storage` | `get(clave, porDefecto)` / `set(clave, valor)`, separado por módulo; con Studio vive en la extensión y sin Studio no es privado (ver abajo). |
| `ctx.net` | `fetch(url, init)` a los hosts que el módulo declara en `network`; `authorize`, `secret` y `forget` para sesiones por web (ver «Red»). |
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
- No guardes tokens en `ctx.storage`: usa `ctx.net.authorize` y `auth: true`; el token se queda en Studio.
- No guardes en `ctx.storage` contraseñas ni nada que no quieras que lea otro módulo instalado.

Qué sigue sin protegerse, incluso bajo Studio: el código del mismo contexto de la página (un módulo malicioso, un XSS o
una extensión en el mundo MAIN) que enganche activamente el SDK, `chrome.runtime.sendMessage` o el propio módulo puede
interceptar los datos cuando el módulo los usa. Los ajustes de los módulos integrados (packet-logger, packet-injector)
y la posición de los paneles siguen en `localStorage`. La protección real es instalar solo módulos revisados o de
confianza.

## Red (`ctx.net`)

Un módulo no puede hacer peticiones a cualquier web. Declara en `network` los hosts a los que se conecta; el usuario
los ve en la revisión y los acepta al instalarlo. Un host nuevo en una actualización pide otra casilla.

```ts
export const avisos: ModuleDefinition = {
  id: 'avisos-clan',
  name: 'Avisos del clan',
  version: '1.0.0',
  network: ['famhabbo.army'],           // literal: lo lee Studio sin ejecutar el código
  setup(ctx) {
    ctx.net.fetch('https://famhabbo.army/api/habbui/v1/avisos', { timeoutMs: 10000 })
      .then(async (r) => { if (r.ok) ctx.log(await r.json()); else ctx.log('HTTP', r.status); })
      .catch((e) => ctx.log('red:', e.code ?? e));
  },
};
```

- `network` es una lista literal de nombres de host en minúsculas: sin `https://`, sin puerto, sin `*`, sin
  `localhost` ni IPs, y como máximo 20. Si no es una lista literal, Studio no instala el módulo.
- Solo `https`, sin usuario ni puerto (el que toca por defecto), y la URL no pasa de 2048 caracteres. Un subdominio
  no declarado no vale: con `famhabbo.army` no se llega a `api.famhabbo.army`.
- Métodos: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE`. `GET` y `HEAD` no llevan cuerpo.
- Cuerpo: texto o objeto (se envía como JSON), como máximo 256 KiB.
- Cabeceras: `accept`, `accept-language`, `authorization`, `content-type`, `if-match`, `if-none-match`,
  `if-modified-since`, `cache-control` y `x-*` (sin `x-forwarded-*`, `x-real-ip` ni `x-habbui-*`). Nunca `cookie`,
  `origin` ni `host`. Cada cabecera va una sola vez.
- Tiempo máximo: entre 1 y 30 s (15 s por defecto).
- Respuesta: como máximo 2 MiB. Studio no sigue redirecciones (`net-redirect`). La petición sale sin cookies ni
  sesión del juego, con `Origin` de la extensión: el servidor tiene que dar permiso con CORS (ver abajo).
- Límites: 30 peticiones cada 10 s por pestaña y módulo; 4 en curso por pestaña y 8 por módulo.
- Un código HTTP de error (404, 500…) **no rechaza**: resuelve con `ok: false`. Solo los fallos de red o de política
  rechazan con `NetError`, que trae `e.code`.

### Cabeceras CORS que necesita el servidor

Como la petición sale de la extensión, el servidor tiene que aceptarla (Studio no salta el CORS con permisos de host):

- Preflight `OPTIONS` (lo hay por `authorization` y `content-type`): responde `204` sin pedir autenticación, con
  `Access-Control-Allow-Origin` (`*`, o el `Origin` reflejado si está en una lista de IDs de Studio, con `Vary: Origin`),
  `Access-Control-Allow-Methods`, `Access-Control-Allow-Headers: authorization, content-type` (explícito: `*` no cubre
  `Authorization`) y `Access-Control-Max-Age: 600`.
- Cada respuesta, también los errores 401, 403, 429 y 5xx: `Access-Control-Allow-Origin` y
  `Access-Control-Expose-Headers` con solo las cabeceras que el módulo lee. No envíes `Access-Control-Allow-Credentials`.
- Sin redirecciones en esas rutas (barra final, http→https, login): Studio las rechaza.
- Nunca repitas el token en una respuesta.

### Códigos de error

| `e.code` | Significado |
| --- | --- |
| `net-unavailable` | Studio no le ha dado red a este módulo. Nunca se usa el `fetch` de la página: recarga el juego. |
| `forbidden` | Studio no reconoce el módulo (desactivado, revocado o reclamado dos veces). |
| `net-host` | El host no está en `network` o no está aceptado en la instalación. |
| `net-url` | La URL no es `https` válida, lleva usuario o puerto, o es demasiado larga. |
| `net-method` | Método no permitido, o cuerpo en `GET`/`HEAD`. |
| `net-header` | Cabecera no permitida o repetida; con `auth: true`, un `authorization` propio. |
| `net-body` | Cuerpo no válido o mayor de 256 KiB. |
| `net-too-large` | La respuesta pasa de 2 MiB. |
| `net-timeout` | Se agotó el tiempo. |
| `net-redirect` | El servidor redirige y Studio no sigue redirecciones. |
| `net-failed` | Fallo de red o de CORS (el servidor no da permiso). |
| `rate-limited` | Demasiadas peticiones en 10 s, o demasiados inicios de sesión seguidos. |
| `net-busy` | Demasiadas peticiones en curso. |
| `net-cancelled` | El módulo se desactivó mientras la petición estaba en curso. |
| `stale` | La extensión se ha actualizado: recarga el juego. |
| `net-no-secret` | No hay sesión vigente para ese host (no la hay, caducó o se borró). |
| `net-auth-busy` | Ya hay un inicio de sesión en curso. |
| `net-auth-cancelled` | El usuario cerró la ventana o no aprobó el acceso. |
| `net-auth-failed` | La respuesta del sitio no es válida (estado, ruta o token mal formados). |

## Sesiones (`ctx.net.authorize`)

Si tu módulo habla con una web que tiene cuentas (por ejemplo, el sitio de tu clan), no guardes contraseñas ni tokens:
pide la sesión a Studio. Studio abre el inicio de sesión del sitio en una ventana de Chrome, recibe el token y lo guarda
en su caja fuerte, ligado a ese host y a ese módulo.

```ts
const estado = await ctx.net.authorize({
  host: 'famhabbo.army',
  url: 'https://famhabbo.army/conectar-habbui',   // https en exactamente ese host; la ruta y la query son tuyas
});                                              // → { present: true, expiresAt: 1798… }

const yo = await ctx.net.fetch('https://famhabbo.army/api/habbui/v1/yo', { auth: true });
```

- `authorize({ host, url })` abre la ventana. Studio añade `redirect_uri` y `state`; los que pongas tú se descartan.
  Resuelve con `{ present, expiresAt }`.
- `secret(host)` dice si hay una sesión vigente para ese host y hasta cuándo. Nunca devuelve el token.
- `forget(host)` borra la sesión de ese host (cerrar sesión).
- `fetch(url, { auth: true })` añade `Authorization: Bearer …` solo si la URL es de un host declarado con sesión
  vigente. Con un `authorization` propio → `net-header`. Nunca se usa la sesión de otro host.
- Duración: si el sitio no envía `expires_in`, 30 días; el máximo es 90 días y el mínimo 60 s.
- El sitio tiene que implementar el flujo: validar `redirect_uri` exacto (`https://<id de la extensión>.chromiumapp.org/net/<id del módulo>`);
  pedir `response_type=token` y devolver `state` sin cambios; pedir el login normal del usuario; mostrar una
  página de consentimiento que se aprueba con un POST protegido contra CSRF (nunca por GET); al aprobar, redirigir a
  `redirect_uri#token=…&token_type=bearer&expires_in=…&state=…` (en el fragmento, nunca en la query), y al rechazar a
  `redirect_uri#error=access_denied&state=…`; enviar `Referrer-Policy: no-referrer` y `Cache-Control: no-store`;
  y responder `401` cuando el token caduque o se revoque, para que el módulo llame a `forget` y luego a `authorize`.

Si el inicio de sesión falla, el `NetError` (`net-auth-failed`) lleva un `detail` corto con el motivo; sirve para diagnosticar, nunca para ramificar.
Para los dueños del sitio: algunos Chromium (Ungoogled Chromium) vuelven a `https://<id de la extensión>.ch40m1umapp.qjz9zk/…` en lugar de `https://<id de la extensión>.chromiumapp.org/…`, así que un sitio que valida `redirect_uri` debe aceptar ambos para los ids de extensión en los que confía.

Ciclo de vida de la sesión:

| Qué pasa | La sesión |
| --- | --- |
| `forget`, o el sitio la revoca (`401` y `forget`) | Se borra. |
| Se desinstala el módulo | Se borra. |
| Se instala de nuevo | Empieza vacía. |
| Actualización desde el mismo origen | Se conserva; los hosts que el módulo ya no declara se borran. |
| Reemplazo desde otro origen | Se borra. |
| Lo retira el Market | Se borra. |
| Caduca | Se borra al usarla: `fetch` con `auth: true` devuelve `net-no-secret`. |

### Qué protege y qué no

- La página del juego, otras extensiones y las webs nunca reciben el token. Otro módulo no puede leer la sesión de este.
- Un módulo malicioso que esté **en la misma página** sí puede, mientras dure, usar la sesión de otro módulo (por
  ejemplo, enganchando su `ctx.net`), pero no puede leer el token. Tampoco evita que otro código de la página haga
  peticiones en nombre de este módulo. Por eso, instala solo módulos revisados o de confianza.
- Studio guarda el token solo en su propio almacenamiento. Nunca lo escribe en `ctx.storage`, en la consola ni en el
  estado que ve la página.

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

## Varios archivos o TypeScript: `habbui build`

Si tu módulo ya no cabe en un archivo, o prefieres TypeScript, escríbelo como un proyecto normal y deja que `habbui build`
lo compile en **un único archivo `.js` legible**: el que instala Studio y revisa el Market de Habbui.

```sh
npm i -D habbui esbuild
```

```ts
// src/index.ts
import type { ModuleDefinition } from 'habbui/modules';
import { HDirection, HPacket } from 'habbui';
import { distancia } from './util';

export default {
  id: 'mi-modulo',
  name: 'Mi módulo',
  version: '1.0.0',
  network: ['api.example.com'],
  setup(ctx) { /* ctx is typed through `satisfies` */ },
} satisfies ModuleDefinition;
```

```sh
npx habbui build src/index.ts            # escribe dist/mi-modulo.js (o elígelo con -o archivo.js)
npx habbui check dist/mi-modulo.js       # comprueba cualquier módulo de un solo archivo (también los escritos a mano)
```

**Recomendamos compilar con `habbui build` (o al menos pasar `habbui check`) antes de subir al Market**, porque genera el
único archivo legible que necesita la revisión y detecta los problemas que bloquean una subida.

Se aceptan dos estilos de entrada: un **`export default`** con el objeto de la definición (preferido; la herramienta añade
`Habbui.modules.register(…)`), o ningún `export default` y que la entrada llame ella misma a `Habbui.modules.register({ … })`.
La definición tiene que ser un literal de objeto (sin envoltorios tipo `defineModule()`) y `id`, `name` y `version`
cadenas literales: Studio y el Market las leen sin ejecutar código.

La salida es JavaScript normal, sin minificar: una cabecera con `id`, `name` y `version` (así un ayudante con su propio
`id:` no se lee por error), cada archivo fuente bajo un marcador `// ruta/del/archivo.ts`, los imports de `habbui`
convertidos en `const { HPacket } = Habbui;` y `Habbui.modules.register(…)` al final. Los demás paquetes se empaquetan
dentro; `habbui build` se detiene con un error si alguno no se puede (y con `pixi.js` o módulos de Node). `habbui check`
informa de lo que el Market bloquea (líneas de más de 1000 caracteres, código minificado u ofuscado, `eval`/`new Function`,
un `import`/`export` sobrante, un segundo `network:`, más de 512 KiB…) y avisa de los caracteres invisibles; `habbui
build` ya lo ejecuta (`--no-check` lo omite). Los comentarios normales, también los JSDoc, no pasan al archivo compilado (esbuild solo conserva los `/*! … */`, `@license` y `@preserve`): escribe como `/*! … */` los que quieras que vea quien revise. La revisión del Market tiene la última palabra. esbuild es una dependencia
opcional (peer): el SDK no tiene dependencias en ejecución.

## Comprobar qué admite el SDK

Las funciones se detectan con `typeof` (`ctx.room.drag`, `ctx.ui.layer`). Las opciones nuevas de funciones que ya existían (palabras de `cursor` del arrastre, `onHover`, `onWheel`, `onDeactivate`, `gameHover`, `redraw: 'manual'` de los overlays) las ignoran las versiones antiguas, así que compara `Habbui.VERSION` (0.4.3 o posterior; las anteriores a 0.4.3 dan `'0.1.0'`). Compara numéricamente, no como texto (`'0.10.0' < '0.4.3'` como texto):

```js
const [maj, min, pat] = Habbui.VERSION.split('.').map(Number);
const hasHover = maj > 0 || min > 4 || (min === 4 && pat >= 3);
```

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
