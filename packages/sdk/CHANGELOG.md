# Changelog

## 0.1.1

- `HEntityUpdate` lee el entero que el cliente HTML5 envía entre la orientación y el estado (comprobado con un
  `UserUpdate` real de la build 114). En 0.1.0 fallaba al parsear.

## 0.1.0

Primera versión.

- habbui/overlay: interfaz sobre cualquier app Pixi v8 (capa DOM en Shadow DOM, capa Pixi, paneles, etiquetas ancladas).
- habbui/protocol: HPacket, HMessage, HDirection, PacketInfoManager, HEntity, HEntityUpdate con la API de
  G-Node; expresiones y formato de texto de G-Earth.
- habbui/client: conexión con el cliente HTML5 de Habbo (interceptar, bloquear, modificar, inyectar), Extension
  compatible con G-Node, registro de paquetes con estructura exacta, HabboRoom con overlays sobre objetos de sala.
- habbui/modules: módulos que se activan y desactivan con limpieza automática.
- Corregido respecto a gnode-api: HEntity.appendToPacket perdía el último entero de los habbos.
