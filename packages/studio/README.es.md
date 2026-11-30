# Habbui Studio

[English](README.md) · Español · [Português](README.pt.md)

Extensión de Chrome al estilo G-Earth para el cliente HTML5 de Habbo, construida con el SDK [`habbui`](../sdk).
No necesita G-Earth ni proxy: trabaja dentro del propio cliente.

## Instalar

**Desde la Chrome Web Store** (recomendado): instala *Habbui Studio* y entra en el hotel con **Play in browser**. La
ficha de la tienda aún no está publicada; hasta entonces usa el ZIP de GitHub.

**Los módulos de terceros necesitan un interruptor.** Los módulos que instalas tú (archivo, URL, código pegado o
catálogo) se ejecutan como *scripts de usuario* de Chrome, y Chrome pide permiso: `chrome://extensions` → Habbui Studio →
**Detalles** → activa **Permitir secuencias de comandos del usuario** (así lo llama Chrome en español). Al instalar
Studio por primera vez se abre una guía ilustrada breve (`welcome.html`) que te lleva a esa página y detecta sola que
lo has activado. Después, si intentas instalar un módulo de terceros con el interruptor apagado, el menú de Studio
muestra un aviso con un botón **Activar** que abre la misma página, espera y termina la instalación por ti
(**¿No lo encuentras?** vuelve a abrir la guía). Si Chrome no lo detecta, la guía ofrece **Recargar Studio**, que
reinicia solo la extensión. Los módulos integrados (packet logger e inyector)
funcionan con el interruptor apagado. Requiere Chrome 138 o superior.

Al instalar un módulo, Studio abre una ventana de revisión con el código completo, su origen y el aviso, y no registra
nada hasta que aceptas allí.

**Desde GitHub (canal para desarrolladores):** descarga `habbui-studio-X.Y.Z.zip` de las
[releases](https://github.com/denio4321/habbui/releases) (etiquetas `studio-vX.Y.Z`), descomprímelo y cárgalo en
`chrome://extensions` → **Modo de desarrollador** → **Cargar descomprimida**. Tiene un id de extensión distinto al de la
tienda y no se actualiza solo. O compílalo desde el código:

```bash
npm install
npm run build
```

y carga `packages/studio/dist`. Tras cambiar el código: `npm run build`, ↻ en la tarjeta de la extensión y recarga el
juego. El build falla si algún archivo de `dist` contiene `new Function`, `eval(` o el código de recarga en caliente.

### Vienes de la versión anterior (módulos en la página del juego)

Las versiones antiguas guardaban el código de los módulos instalados en el almacenamiento de la página del juego. Si
Studio los encuentra ahí, el menú muestra **«Tienes N módulos de la versión anterior»** con un botón **Migrar**: abre la
ventana de revisión en modo lote y, al terminar, borra la copia antigua. Para pasar de la copia descomprimida a la de la
tienda: quita la descomprimida, instala la de la tienda y pulsa **Migrar**.

## Módulos integrados

El **botón con el icono** del borde izquierdo (o **Alt+H**) abre el menú de Studio: un interruptor por módulo, otro
para mostrar u ocultar todos los paneles y la sección **Instalar módulo** (archivo `.js`, código pegado o URL). Cada
panel de módulo tiene **chincheta** (sigue visible aunque ocultes el resto) y **✕** (apaga el módulo). El estado se
guarda entre sesiones; los overlays de la sala siguen visibles al ocultar los paneles.

| Módulo | |
| --- | --- |
| **Packet logger** | Paquetes descifrados en los dos sentidos, con bytes y expresión G-Earth exacta. Filtro, pausa, copiar. |
| **Packet injector** | Envía expresiones G-Earth (`{h:2103}{i:1}`, `{out:Nombre}{s:"x"}` o bytes) al servidor o al cliente. Con historial. |

Estos dos son los únicos módulos integrados. Todo lo demás son demos que se instalan desde el catálogo (marcadas **Demo**), por ejemplo **Fluidos** y **Room inspector** (id sobre cada objeto pintado en la sala y recuadro en los avatares). Si usabas el inspector integrado antiguo, el menú te ofrece una vez instalarlo desde el catálogo.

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
