# Changelog

## 0.1.1

- `HEntityUpdate` lee el entero que el cliente HTML5 envía entre la orientación y el estado (comprobado con un
  `UserUpdate` real de la build 114). En 0.1.0 fallaba al parsear.
- Rendimiento: `HabboRoom` calcula la escena una vez por fotograma, busca objetos por id sin recorrer la sala y solo
  calcula las cajas que se leen. En una sala de 348 objetos, localizarlos todos pasa de 190 ms a 1,4 ms por fotograma.
- Rendimiento: los overlays y anclajes solo escriben en el DOM o en Pixi cuando cambian; la escala y el zoom se
  calculan una vez por fotograma; el puente copia cada paquete entrante una sola vez.
- El registro de paquetes calcula `string`, `expression` y `structure` solo cuando se leen.
- Nueva opción `interactive` en los overlays de sala. Por defecto son solo visuales (los clics pasan al juego y su
  texto no se selecciona), salvo los paneles.
- `ModuleManager`: menú con botón en el borde izquierdo y Alt+H; `setMenuOpen()`, `setHidden()` (ocultar paneles;
  los fijados se quedan), `install()` / `uninstall()` / `installed()` / `evaluate()` para módulos en JS, `unregister()`.
  `register()` con un id existente sustituye el módulo (recarga en caliente).
- Paneles: chincheta (`pinnable`, `pin()`), el último tocado pasa al frente, plegado animado, iconos SVG, tokens de
  color y movimiento (respeta `prefers-reduced-motion`), sin `backdrop-filter`.
- `h()` asigna `innerHTML` y `textContent` como propiedades.

## 0.1.0

Primera versión.

- habbui/overlay: interfaz sobre cualquier app Pixi v8 (capa DOM en Shadow DOM, capa Pixi, paneles, etiquetas ancladas).
- habbui/protocol: HPacket, HMessage, HDirection, PacketInfoManager, HEntity, HEntityUpdate con la API de
  G-Node; expresiones y formato de texto de G-Earth.
- habbui/client: conexión con el cliente HTML5 de Habbo (interceptar, bloquear, modificar, inyectar), Extension
  compatible con G-Node, registro de paquetes con estructura exacta, HabboRoom con overlays sobre objetos de sala.
- habbui/modules: módulos que se activan y desactivan con limpieza automática.
- Corregido respecto a gnode-api: HEntity.appendToPacket perdía el último entero de los habbos.
