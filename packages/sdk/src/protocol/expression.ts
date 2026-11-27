/**
 * Expresiones al estilo G-Earth ({h:123}{i:5}{s:"hola"}{b:true}…) a partir de un HPacket y su estructura.
 * La estructura usa las letras de HPacket.read: S i l B s b d f.
 * Si no hay estructura (paquete que el cliente no leyó), se adivina como hace G-Earth.
 */
import { HDirection } from './hdirection';
import { HPacket, bytesToString } from './hpacket';

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r');

/** Expresión G-Earth. `name` sustituye a {h:N} por {in:Nombre}/{out:Nombre}. */
export function toGEarthExpression(packet: HPacket, structure: string | null, direction?: HDirection, name?: string | null): string {
  const head = name && direction !== undefined ? `{${direction === HDirection.TOCLIENT ? 'in' : 'out'}:${name}}` : `{h:${packet.headerId()}}`;
  const p = new HPacket(packet);
  p.resetReadIndex();
  let body = '';
  const st = structure ?? guessStructure(p);
  try {
    for (const c of st) {
      switch (c) {
        case 'S': body += `{s:"${esc(p.readString('utf8'))}"}`; break;
        case 'i': body += `{i:${p.readInteger()}}`; break;
        case 'l': body += `{l:${p.readLong()}}`; break;
        case 'B': body += `{b:${p.readBoolean()}}`; break;
        case 's': body += `{u:${p.readUShort()}}`; break;
        case 'u': body += `{u:${p.readUShort()}}`; break;
        case 'b': body += `{b:${p.readByte()}}`; break;
        case 'd': body += `{d:${p.readDouble()}}`; break;
        case 'f': body += bytesToString(p.readBytes(4)); break;
      }
    }
  } catch {
    // La estructura no cuadra con los bytes (p.ej. una extensión modificó el paquete): adivinar.
    if (structure !== null) return toGEarthExpression(packet, null, direction, name);
  }
  if (p.readIndex < p.getBytesLength()) body += bytesToString(p.readBytes(p.getBytesLength() - p.readIndex));
  return head + body;
}

/** Línea como la del logger de G-Earth: "Outgoing[2103] -> [0][0][0][6][8]7[0][0][0]*". */
export function formatLogLine(e: { direction: HDirection; headerId: number; string: string; blocked?: boolean; injected?: boolean; edited?: boolean }): string {
  const dir = e.direction === HDirection.TOSERVER ? `Outgoing[${e.headerId}] ->` : `Incoming[${e.headerId}] <-`;
  const flags = [e.blocked && '[Blocked]', e.injected && '[Injected]', e.edited && '[Edited]'].filter(Boolean).join(' ');
  return `${dir} ${flags ? flags + ' ' : ''}${e.string}`;
}

/** Suposición de estructura al estilo G-Earth: cadenas legibles, enteros y bytes sueltos. */
export function guessStructure(packet: HPacket): string {
  const p = new HPacket(packet);
  const n = p.getBytesLength();
  let i = 6, out = '';
  while (i < n) {
    if (p.canReadString(i)) {
      const len = p.readUShort(i);
      const bytes = p.readBytes(len, i + 2);
      if (len > 0 && bytes.every((b) => b >= 32 || b === 9 || b === 10 || b === 13)) { out += 'S'; i += 2 + len; continue; }
    }
    if (n - i >= 4) { out += 'i'; i += 4; continue; }
    const v = p.readByte(i);
    out += v === 0 || v === 1 ? 'B' : 'b';
    i += 1;
  }
  return out;
}
