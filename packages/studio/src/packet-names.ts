import type { PacketInfoJSON } from 'habbui';

/**
 * Nombres de paquetes de la build 114_classic-js, con los nombres que usa G-Earth para Flash.
 * Los headers cambian con cada versión del cliente. Interceptar por header funciona siempre.
 * Cada entrada está comprobada en vivo (acción en el cliente → paquete observado).
 */
export const packetNames: PacketInfoJSON[] = [
  // Conexión
  { direction: 'out', id: 2103, name: 'LatencyPingRequest', structure: 'i' },
  { direction: 'in', id: 636, name: 'LatencyPingResponse', structure: 'i' },
  { direction: 'in', id: 2660, name: 'Ping', structure: '' },
  { direction: 'out', id: 819, name: 'Pong', structure: '' },

  // Chat y gestos
  { direction: 'out', id: 2385, name: 'Chat', structure: 'Sii' },               // mensaje, estilo, id de seguimiento
  { direction: 'in', id: 2899, name: 'Chat', structure: 'iSiiiiii' },          // índice, mensaje, gesto, estilo, …
  { direction: 'in', id: 1733, name: 'UserTyping', structure: 'ii' },          // índice, 1 = escribiendo / 0 = deja de escribir
  { direction: 'out', id: 2777, name: 'AvatarExpression', structure: 'i' },    // 1 = saludar
  { direction: 'in', id: 3604, name: 'Expression', structure: 'ii' },          // índice, expresión

  // Sala
  { direction: 'in', id: 515, name: 'UserUpdate' },                            // n × (índice, x, y, z, cabeza, cuerpo, estado)
  { direction: 'in', id: 2804, name: 'ObjectUpdate' },                         // un furni de suelo actualizado
  { direction: 'in', id: 3998, name: 'ObjectDataUpdate', structure: 'SiS' },   // id, tipo de datos, estado

  // Navegador y registro de eventos
  { direction: 'out', id: 548, name: 'NewNavigatorSearch', structure: 'SS' },
  { direction: 'in', id: 2678, name: 'NavigatorSearchResultBlocks' },
  { direction: 'out', id: 1221, name: 'EventLog', structure: 'SSSSi' },
];
