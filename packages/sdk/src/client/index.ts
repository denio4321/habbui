/** Integración con el cliente HTML5 de Habbo: conexión, extensiones y sala. */
import { attachClientCapture } from './capture';

// Captura de HabboAir (build 126+) si early.js ya puso el toque; para instalarlo uno mismo, habbui/early.
attachClientCapture();

export { installClientCapture, clientRootOf, flashStageOf, pixiAppOf } from './capture';
export { HabboClientBridge, findClientWindow } from './bridge';
export type { ClientInfo, PacketHandler, PacketLogEntry, PacketLogListener } from './bridge';
export { Extension } from './extension';
export type { ExtensionInfo, ExtensionOptions } from './extension';
export { loadSulekPacketInfo, parseSulek, SULEK_API_URL } from './remote-names';
export type { TextFetch, RemoteNamesOptions } from './remote-names';
export { HabboRoom } from './room';
/** @internal Para pruebas: usa `HabboRoom.avatars()`. */
export { AvatarLocator } from './avatars';
/** @internal Para pruebas. */
export { OverlayImpl } from './room';
export type { RoomAvatar, AvatarsStatus, AvatarState } from './avatars';
export type {
  RoomSprite, RoomObjectView, OverlayTarget, OverlayContent, LabelContent, OverlayOptions, Placement, Overlay, DrawContext, Box,
} from './room';
export { tilesToPx, offsetPx, mergeTransform, scaleAround, globalToLocalDelta, isIdentity, FrameUndo } from './transform';
export type { ObjectTransform, ObjectTransformHandle, TileDelta } from './transform';
