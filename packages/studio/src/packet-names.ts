import type { PacketStructureJSON } from 'habbui';

/**
 * Estructuras de paquetes por nombre (los de G-Earth para Flash), sin ids: los headers cambian con cada build del
 * cliente y los nombres los trae Sulek para la build en marcha. Se aplican a lo que Sulek resuelva con ese nombre.
 * Cada estructura está comprobada en vivo (acción en el cliente → paquete observado).
 */
export const packetStructures: PacketStructureJSON[] = [
  // Conexión
  { direction: 'out', name: 'LatencyPingRequest', structure: 'i' },
  { direction: 'in', name: 'LatencyPingResponse', structure: 'i' },
  { direction: 'in', name: 'Ping', structure: '' },
  { direction: 'out', name: 'Pong', structure: '' },

  // Chat y gestos
  { direction: 'out', name: 'Chat', structure: 'Sii' },               // mensaje, estilo, id de seguimiento
  { direction: 'in', name: 'Chat', structure: 'iSiiiiii' },          // índice, mensaje, gesto, estilo, …
  { direction: 'in', name: 'UserTyping', structure: 'ii' },          // índice, 1 = escribiendo / 0 = deja de escribir
  { direction: 'out', name: 'AvatarExpression', structure: 'i' },    // 1 = saludar
  { direction: 'in', name: 'Expression', structure: 'ii' },          // índice, expresión

  // Sala
  { direction: 'in', name: 'ObjectDataUpdate', structure: 'SiS' },   // id, tipo de datos, estado

  // Navegador y registro de eventos
  { direction: 'out', name: 'NewNavigatorSearch', structure: 'SS' },
  { direction: 'out', name: 'EventLog', structure: 'SSSSi' },
];
