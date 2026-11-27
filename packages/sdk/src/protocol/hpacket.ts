/**
 * HPacket compatible con gnode-api (WiredSpast/G-Node), sin Buffer ni dependencias:
 * Uint8Array + DataView. Formato de Habbo: [int32 longitud][int16 header][datos], big-endian.
 * Las cadenas van con prefijo uint16 de longitud; por defecto latin1 como gnode, o 'utf8'.
 */
import { HDirection } from './hdirection';
import type { PacketInfoManager } from './packetinfo';

export type Charset = 'latin1' | 'utf8' | 'utf-8';
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8');

function encodeString(s: string, charset: Charset = 'latin1'): Uint8Array {
  if (charset !== 'latin1') return enc.encode(s);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}
function decodeString(b: Uint8Array, charset: Charset = 'latin1'): string {
  if (charset !== 'latin1') return dec.decode(b);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return s;
}
const isCharset = (x: unknown): x is Charset => x === 'latin1' || x === 'utf8' || x === 'utf-8';

type V = { b: number; i: number; s: number; u: number; l: bigint; d: number; f: number; B: boolean; S: string };
type Tuple<T extends string, U extends unknown[] = []> =
  T extends `${infer F}${infer R}` ? (F extends keyof V ? Tuple<R, [...U, V[F]]> : U) : U;

export class HPacket {
  #bytes: Uint8Array;
  #readIndex = 6;
  #isEdited = false;
  #identifier: string | null = null;
  #identifierDirection: HDirection | null = null;

  constructor(bytes: Uint8Array);
  constructor(packet: HPacket);
  constructor(expression: string);
  constructor(headerId: number, bytes?: Uint8Array);
  constructor(identifier: string, direction: HDirection);
  constructor(a: Uint8Array | HPacket | string | number, b?: Uint8Array | HDirection) {
    if (typeof a === 'number') {
      this.#bytes = new Uint8Array([0, 0, 0, 2, 0, 0]);
      this.#view().setInt16(4, a);
      if (b instanceof Uint8Array) this.appendBytes(b);
      this.#isEdited = false;
    } else if (typeof a === 'string') {
      if (b === HDirection.TOCLIENT || b === HDirection.TOSERVER) {
        this.#bytes = new Uint8Array([0, 0, 0, 2, 0xff, 0xff]);
        this.#identifier = a;
        this.#identifierDirection = b;
      } else {
        const p = fromExpression(a);
        this.#bytes = p.#bytes; this.#isEdited = p.#isEdited;
        this.#identifier = p.#identifier; this.#identifierDirection = p.#identifierDirection;
      }
    } else if (a instanceof HPacket) {
      this.#bytes = a.#bytes.slice(); this.#isEdited = a.#isEdited;
      this.#identifier = a.#identifier; this.#identifierDirection = a.#identifierDirection;
    } else if (a instanceof Uint8Array) {
      this.#bytes = a.slice();
    } else {
      throw new Error('HPacket.constructor: Invalid constructor arguments');
    }
  }

  #view() { return new DataView(this.#bytes.buffer, this.#bytes.byteOffset, this.#bytes.byteLength); }
  #idx(index: number | undefined, size: number): number {
    if (index === undefined) { const i = this.#readIndex; this.#readIndex += size; return i; }
    return index;
  }
  #check(i: number, size: number) {
    if (!Number.isInteger(i) || i < 0 || i + size > this.#bytes.length) throw new Error('Invalid argument(s) passed or read index out of bounds');
  }

  // ---------- estado ----------
  toString(): string { return bytesToString(this.#bytes); }
  isEOF(): number { const n = this.getBytesLength(); return this.#readIndex < n ? 0 : this.#readIndex > n ? 2 : 1; }
  get EOF(): number { return this.isEOF(); }
  get identifier(): string { return this.#identifier as string; }
  set identifier(v: string) { this.#identifier = v; }
  get identifierDirection(): HDirection { return this.#identifierDirection as HDirection; }
  set identifierDirection(v: HDirection) { this.#identifierDirection = v; }
  get readIndex(): number { return this.#readIndex; }
  set readIndex(v: number) { this.#readIndex = v; }
  resetReadIndex(): void { this.#readIndex = 6; }
  isCorrupted(): boolean { return this.#bytes.length < 6 || this.length() !== this.#bytes.length - 4; }
  headerId(): number { return this.#view().getInt16(4); }
  length(): number { return this.#view().getInt32(0); }
  getBytesLength(): number { return this.#bytes.length; }
  toBytes(): Uint8Array { return this.#bytes; }
  isReplaced(): boolean { return this.#isEdited; }
  overrideEditedField(edited: boolean): void { this.#isEdited = edited; }
  fixLength(): void { const e = this.#isEdited; this.#view().setInt32(0, this.#bytes.length - 4); this.#isEdited = e; }
  equals(p: HPacket): boolean {
    if (!(p instanceof HPacket) || p.#bytes.length !== this.#bytes.length || p.#isEdited !== this.#isEdited) return false;
    return this.#bytes.every((v, i) => v === p.#bytes[i]);
  }

  // ---------- nombres (packet info) ----------
  isPacketComplete(): boolean { return this.#identifier == null; }
  canSendToClient(): boolean { return this.#identifierDirection == null || this.#identifierDirection === HDirection.TOCLIENT; }
  canSendToServer(): boolean { return this.#identifierDirection == null || this.#identifierDirection === HDirection.TOSERVER; }
  canComplete(info: PacketInfoManager): boolean {
    if (this.isCorrupted() || this.#identifier == null) return false;
    return !!(info.getPacketInfoFromName(this.#identifierDirection!, this.#identifier) ?? info.getPacketInfoFromHash(this.#identifierDirection!, this.#identifier));
  }
  completePacket(info: PacketInfoManager): void {
    if (this.isCorrupted() || this.#identifier == null || !info) return;
    const pi = info.getPacketInfoFromName(this.#identifierDirection!, this.#identifier) ?? info.getPacketInfoFromHash(this.#identifierDirection!, this.#identifier);
    if (!pi) return;
    const e = this.#isEdited;
    this.#view().setInt16(4, pi.headerId);
    this.#identifier = null;
    this.#isEdited = e;
  }

  // ---------- lectura ----------
  readByte(index?: number): number { const i = this.#idx(index, 1); this.#check(i, 1); return this.#view().getUint8(i); }
  readShort(index?: number): number { const i = this.#idx(index, 2); this.#check(i, 2); return this.#view().getInt16(i); }
  readUShort(index?: number): number { const i = this.#idx(index, 2); this.#check(i, 2); return this.#view().getUint16(i); }
  readInteger(index?: number): number { const i = this.#idx(index, 4); this.#check(i, 4); return this.#view().getInt32(i); }
  readFloat(index?: number): number { const i = this.#idx(index, 4); this.#check(i, 4); return this.#view().getFloat32(i); }
  readDouble(index?: number): number { const i = this.#idx(index, 8); this.#check(i, 8); return this.#view().getFloat64(i); }
  readLong(index?: number): bigint { const i = this.#idx(index, 8); this.#check(i, 8); return this.#view().getBigInt64(i); }
  readBoolean(index?: number): boolean { return this.readByte(index) !== 0; }
  readBytes(length: number, index?: number): Uint8Array {
    const i = this.#idx(index, length); this.#check(i, length); return this.#bytes.slice(i, i + length);
  }
  readString(index?: number | Charset, charset?: Charset): string {
    if (isCharset(index)) { charset = index; index = undefined; }
    const at = index ?? this.#readIndex;
    this.#check(at, 2);
    const len = this.#view().getUint16(at);
    this.#check(at + 2, len);
    if (index === undefined) this.#readIndex += 2 + len;
    return decodeString(this.#bytes.subarray(at + 2, at + 2 + len), charset);
  }
  readLongString(index?: number | Charset, charset?: Charset): string {
    if (isCharset(index)) { charset = index; index = undefined; }
    const at = index ?? this.#readIndex;
    this.#check(at, 4);
    const len = this.#view().getInt32(at);
    this.#check(at + 4, len);
    if (index === undefined) this.#readIndex += 4 + len;
    return decodeString(this.#bytes.subarray(at + 4, at + 4 + len), charset);
  }
  canReadString(index: number = this.#readIndex): boolean {
    return index + 2 <= this.#bytes.length && index + 2 + this.#view().getUint16(index) <= this.#bytes.length;
  }
  /** Lee según estructura: b i s u l d f B S (como gnode). */
  read<T extends string>(structure: T): Tuple<T> {
    const out: unknown[] = [];
    for (const c of structure) {
      switch (c) {
        case 'b': out.push(this.readByte()); break;
        case 'i': out.push(this.readInteger()); break;
        case 's': out.push(this.readShort()); break;
        case 'u': out.push(this.readUShort()); break;
        case 'l': out.push(this.readLong()); break;
        case 'd': out.push(this.readDouble()); break;
        case 'f': out.push(this.readFloat()); break;
        case 'B': out.push(this.readBoolean()); break;
        case 'S': out.push(this.readString()); break;
        default: throw new Error(`Invalid structure string, '${c}' undefined`);
      }
    }
    return out as Tuple<T>;
  }

  // ---------- escritura ----------
  #splice(at: number, remove: number, insert: Uint8Array): this {
    if (!Number.isInteger(at) || at < 0 || at + remove > this.#bytes.length) throw new Error('Invalid argument(s) passed');
    const b = new Uint8Array(this.#bytes.length - remove + insert.length);
    b.set(this.#bytes.subarray(0, at)); b.set(insert, at); b.set(this.#bytes.subarray(at + remove), at + insert.length);
    this.#bytes = b; this.#isEdited = true;
    if (remove !== insert.length) this.fixLength();
    return this;
  }
  #num(size: number, write: (v: DataView) => void): Uint8Array {
    const b = new Uint8Array(size); write(new DataView(b.buffer)); return b;
  }
  #str(s: string, charset?: Charset, long = false): Uint8Array {
    const body = encodeString(String(s), charset);
    const head = long ? this.#num(4, (v) => v.setInt32(0, body.length)) : this.#num(2, (v) => v.setUint16(0, body.length));
    const out = new Uint8Array(head.length + body.length); out.set(head); out.set(body, head.length); return out;
  }
  #enc(c: string, v: any): Uint8Array {
    switch (c) {
      case 'b': return Uint8Array.of(v & 0xff);
      case 'i': return this.#num(4, (d) => d.setInt32(0, v));
      case 's': return this.#num(2, (d) => d.setInt16(0, v));
      case 'u': return this.#num(2, (d) => d.setUint16(0, v));
      case 'l': return this.#num(8, (d) => d.setBigInt64(0, BigInt(v)));
      case 'd': return this.#num(8, (d) => d.setFloat64(0, v));
      case 'f': return this.#num(4, (d) => d.setFloat32(0, v));
      case 'B': return Uint8Array.of(v ? 1 : 0);
      case 'S': return this.#str(v);
      default: throw new Error(`Invalid structure string, '${c}' undefined`);
    }
  }

  appendByte(b: number) { return this.#splice(this.#bytes.length, 0, this.#enc('b', b)); }
  appendBoolean(b: boolean) { return this.#splice(this.#bytes.length, 0, this.#enc('B', b)); }
  appendShort(s: number) { return this.#splice(this.#bytes.length, 0, this.#enc('s', s)); }
  appendUShort(u: number) { return this.#splice(this.#bytes.length, 0, this.#enc('u', u)); }
  appendInt(i: number) { return this.#splice(this.#bytes.length, 0, this.#enc('i', i)); }
  appendLong(l: number | bigint) { return this.#splice(this.#bytes.length, 0, this.#enc('l', l)); }
  appendFloat(f: number) { return this.#splice(this.#bytes.length, 0, this.#enc('f', f)); }
  appendDouble(d: number) { return this.#splice(this.#bytes.length, 0, this.#enc('d', d)); }
  appendBytes(b: Uint8Array) { return this.#splice(this.#bytes.length, 0, b); }
  appendString(s: string, charset?: Charset) { return this.#splice(this.#bytes.length, 0, this.#str(s, charset)); }
  appendLongString(s: string, charset?: Charset) { return this.#splice(this.#bytes.length, 0, this.#str(s, charset, true)); }
  append(structure: string, ...objects: any[]) {
    if (structure.length !== objects.length) throw new Error('Invalid argument(s) passed');
    [...structure].forEach((c, i) => this.#splice(this.#bytes.length, 0, this.#enc(c, objects[i])));
    return this;
  }

  insertByte(at: number, b: number) { return this.#splice(at, 0, this.#enc('b', b)); }
  insertBoolean(at: number, b: boolean) { return this.#splice(at, 0, this.#enc('B', b)); }
  insertShort(at: number, s: number) { return this.#splice(at, 0, this.#enc('s', s)); }
  insertUShort(at: number, u: number) { return this.#splice(at, 0, this.#enc('u', u)); }
  insertInt(at: number, i: number) { return this.#splice(at, 0, this.#enc('i', i)); }
  insertLong(at: number, l: number | bigint) { return this.#splice(at, 0, this.#enc('l', l)); }
  insertFloat(at: number, f: number) { return this.#splice(at, 0, this.#enc('f', f)); }
  insertDouble(at: number, d: number) { return this.#splice(at, 0, this.#enc('d', d)); }
  insertBytes(at: number, b: Uint8Array) { return this.#splice(at, 0, b); }
  insertString(at: number, s: string, charset?: Charset) { return this.#splice(at, 0, this.#str(s, charset)); }
  insert(at: number, structure: string, ...objects: any[]) {
    if (structure.length !== objects.length) throw new Error('Invalid argument(s) passed');
    for (let i = 0; i < structure.length; i++) { const b = this.#enc(structure[i], objects[i]); this.#splice(at, 0, b); at += b.length; }
    return this;
  }

  replaceByte(at: number, b: number) { return this.#splice(at, 1, this.#enc('b', b)); }
  replaceBoolean(at: number, b: boolean) { return this.#splice(at, 1, this.#enc('B', b)); }
  replaceShort(at: number, s: number) { return this.#splice(at, 2, this.#enc('s', s)); }
  replaceUShort(at: number, u: number) { return this.#splice(at, 2, this.#enc('u', u)); }
  replaceInt(at: number, i: number) { return this.#splice(at, 4, this.#enc('i', i)); }
  replaceLong(at: number, l: number | bigint) { return this.#splice(at, 8, this.#enc('l', l)); }
  replaceFloat(at: number, f: number) { return this.#splice(at, 4, this.#enc('f', f)); }
  replaceDouble(at: number, d: number) { return this.#splice(at, 8, this.#enc('d', d)); }
  replaceBytes(at: number, b: Uint8Array) { return this.#splice(at, b.length, b); }
  replaceString(at: number, s: string, charset?: Charset) {
    return this.#splice(at, 2 + this.readUShort(at), this.#str(s, charset));
  }

  /** Recorre las posiciones donde hay una cadena legible igual a `match` (como gnode). */
  #stringPositions(pred: (s: string) => boolean): number[] {
    const out: number[] = [];
    for (let i = 6; i < this.#bytes.length - 1; i++) {
      if (!this.canReadString(i)) continue;
      const s = this.readString(i);
      if (pred(s)) out.push(i);
    }
    return out;
  }
  replaceXStrings(oldS: string, newS: string, amount: number) {
    let n = 0;
    for (let i = 6; i < this.#bytes.length - 1 && (amount < 0 || n < amount);) {
      if (this.canReadString(i) && this.readUShort(i) === oldS.length && this.readString(i) === oldS) {
        this.replaceString(i, newS); i += 2 + encodeString(newS).length; n++;
      } else i++;
    }
    return this;
  }
  replaceFirstString(o: string, n: string) { return this.replaceXStrings(o, n, 1); }
  replaceAllStrings(o: string, n: string) { return this.replaceXStrings(o, n, -1); }
  replaceXSubstrings(oldS: string, newS: string, amount: number) {
    let n = 0;
    for (let i = 6; i < this.#bytes.length - 1 && (amount < 0 || n < amount);) {
      if (this.canReadString(i)) {
        const s = this.readString(i);
        if (s.length > 0 && s.includes(oldS)) {
          const r = s.replace(oldS, newS);
          this.replaceString(i, r); n++;
          continue;
        }
      }
      i++;
    }
    return this;
  }
  replaceFirstSubstring(o: string, n: string) { return this.replaceXSubstrings(o, n, 1); }
  replaceAllSubstrings(o: string, n: string) { return this.replaceXSubstrings(o, n, -1); }
  replaceAllIntegers(val: number, replacement: number) {
    for (let i = 6; i + 4 <= this.#bytes.length; i++) if (this.readInteger(i) === val) { this.replaceInt(i, replacement); i += 3; }
    return this;
  }
  /** Posiciones de cadenas que cumplen pred (extra, no está en gnode). */
  findStrings(pred: (s: string) => boolean): number[] { return this.#stringPositions(pred); }

  // ---------- texto ----------
  toExpression(structure: string): string {
    let exp = this.#identifier != null && this.#identifierDirection != null
      ? `{${this.#identifierDirection === HDirection.TOCLIENT ? 'in' : 'out'}:${this.#identifier}}`
      : `{h:${this.headerId()}}`;
    const ri = this.#readIndex; this.resetReadIndex();
    const vals = this.read(structure) as unknown[];
    this.#readIndex = ri;
    [...structure].forEach((c, i) => {
      const v = vals[i];
      exp += typeof v === 'string' ? `{${c.toLowerCase()}:"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"}` : `{${c.toLowerCase()}:${v}}`;
    });
    return exp;
  }
  stringify(): string { return (this.#isEdited ? '1' : '0') + decodeString(this.#bytes, 'latin1'); }
  constructFromString(str: string): void {
    this.#isEdited = str.charAt(0) === '1';
    this.#bytes = encodeString(str.substring(1), 'latin1');
  }
}

/** Mismo formato de texto que G-Earth: bytes no imprimibles como [n]. */
export function bytesToString(b: Uint8Array): string {
  let r = '';
  for (const x of b) r += x < 32 || x === 91 || x === 93 || x === 123 || x === 125 || x === 127 ? `[${x}]` : String.fromCharCode(x);
  return r;
}

/** Expresiones G-Earth: {h:123}{i:5}{s:"hola"}{b:true}{l:..}{d:..}{u:..}[12]texto, o {in:Nombre}/{out:Nombre}. */
function fromExpression(src: string): HPacket {
  let s = src.startsWith('{l}') ? src.substring(3) : src;
  let identifier: [string, HDirection] | null = null;
  let fixLater = s.startsWith('{h:');
  const idm = !fixLater && /^\{(in|out):([^:{}]*)\}/.exec(s);
  if (idm) { identifier = [idm[2], idm[1] === 'in' ? HDirection.TOCLIENT : HDirection.TOSERVER]; s = '{u:65535}' + s.slice(idm[0].length); fixLater = true; }

  const parts: number[] = [];
  const pushBytes = (b: Uint8Array) => { for (const x of b) parts.push(x); };
  const num = (size: number, w: (v: DataView) => void) => { const b = new Uint8Array(size); w(new DataView(b.buffer)); pushBytes(b); };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '[') {
      const end = s.indexOf(']', i);
      const n = Number(s.slice(i + 1, end));
      if (end < 0 || !Number.isInteger(n) || n < 0 || n > 255) throw new Error('HPacket: expresión inválida');
      parts.push(n); i = end + 1;
    } else if (c === '{') {
      const type = s[i + 1];
      if (s[i + 2] !== ':') throw new Error('HPacket: expresión inválida');
      if (type === 's') {
        if (s[i + 3] !== '"') throw new Error('HPacket: expresión inválida');
        let j = i + 4, out = '';
        for (; j < s.length; j++) {
          if (s[j] === '\\') { const n = s[++j]; out += n === 'r' ? '\r' : n === 'n' ? '\n' : n; }
          else if (s[j] === '"' && s[j + 1] === '}') break;
          else out += s[j];
        }
        const body = enc.encode(out);
        num(2, (v) => v.setUint16(0, body.length)); pushBytes(body);
        i = j + 2;
      } else {
        const end = s.indexOf('}', i);
        const raw = s.slice(i + 3, end);
        switch (type) {
          case 'i': num(4, (v) => v.setInt32(0, Number(raw))); break;
          case 'h': num(2, (v) => v.setInt16(0, Number(raw))); break;
          case 'u': num(2, (v) => v.setUint16(0, Number(raw))); break;
          case 'l': num(8, (v) => v.setBigInt64(0, BigInt(raw))); break;
          case 'd': num(8, (v) => v.setFloat64(0, Number(raw))); break;
          case 'f': num(4, (v) => v.setFloat32(0, Number(raw))); break;
          case 'b': parts.push(/^true$/i.test(raw) ? 1 : /^false$/i.test(raw) ? 0 : Number(raw) & 0xff); break;
          default: throw new Error(`HPacket: tipo '{${type}:' desconocido`);
        }
        i = end + 1;
      }
    } else {
      parts.push(s.charCodeAt(i) & 0xff); i++;
    }
  }
  let bytes = Uint8Array.from(parts);
  if (fixLater) { const b = new Uint8Array(bytes.length + 4); b.set(bytes, 4); bytes = b; }
  const p = new HPacket(bytes);
  if (fixLater) p.fixLength();
  if (identifier) { p.identifier = identifier[0]; p.identifierDirection = identifier[1]; }
  return p;
}
