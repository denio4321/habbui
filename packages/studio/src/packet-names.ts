import type { PacketInfoJSON } from 'habbui';

/**
 * Nombres de paquetes conocidos. Los headers cambian con cada versión del cliente: esta tabla es de la
 * build 114_classic-js. Interceptar por header (interceptByHeaderId) funciona siempre.
 */
export const packetNames: PacketInfoJSON[] = [
  { direction: 'out', id: 2103, name: 'LatencyPingRequest', structure: 'i' },
  { direction: 'in', id: 636, name: 'LatencyPingResponse', structure: 'i' },
  { direction: 'in', id: 2660, name: 'Ping', structure: '' },
  { direction: 'out', id: 819, name: 'Pong', structure: '' },
  { direction: 'out', id: 548, name: 'NewNavigatorSearch', structure: 'SS' },
  { direction: 'in', id: 2678, name: 'NavigatorSearchResultBlocks' },
  { direction: 'out', id: 1221, name: 'EventLog', structure: 'SSSSi' },
];
