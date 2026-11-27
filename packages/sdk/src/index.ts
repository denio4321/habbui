/**
 * Habbui — SDK para el cliente HTML5 de Habbo.
 *
 *   overlay/   interfaz encima de cualquier app Pixi v8 (paneles, etiquetas, capa Pixi)
 *   protocol/  paquetes con la API de G-Node: HPacket, HMessage, HDirection, parsers…
 *   client/    conexión con el cliente (interceptar, inyectar, registro), Extension y sala (overlays)
 *
 * El sistema de módulos (activar/desactivar, lo que usa Habbui Studio) es opcional y va aparte:
 *   import { modules } from 'habbui/modules'
 */
export * from './overlay';
export * from './protocol';
export * from './client';
