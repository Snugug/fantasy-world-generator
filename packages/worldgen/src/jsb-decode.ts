/**
 * Fast lossless JSB binary decoder (paired with `./jsb.ts`), featuring an open-addressed ASCII
 * object-key cache, fast-path `[lon, lat]` pair decoding, and native `Uint8Array.prototype.slice`.
 */

const MAGIC = [0x4a, 0x53, 0x42, 0x31]; // "JSB1"

const T = {
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  number: 4,
  string: 5,
  array: 6,
  object: 7,
  typed: 8,
  map: 9,
  set: 10,
} as const;

type TypedArray =
  | Int8Array
  | Uint8Array
  | Uint8ClampedArray
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array
  | Float32Array
  | Float64Array;

const KINDS: Array<[number, new (b: ArrayBuffer) => TypedArray, number]> = [
  [1, Int8Array, 1],
  [2, Uint8Array, 1],
  [3, Uint8ClampedArray, 1],
  [4, Int16Array, 2],
  [5, Uint16Array, 2],
  [6, Int32Array, 4],
  [7, Uint32Array, 4],
  [8, Float32Array, 4],
  [9, Float64Array, 8],
];

const CTOR_BY_KIND: Array<(new (b: ArrayBuffer) => TypedArray) | undefined> = [];
const SIZE_BY_KIND = new Uint8Array(16);
for (const [k, ctor, size] of KINDS) {
  CTOR_BY_KIND[k] = ctor;
  SIZE_BY_KIND[k] = size;
}

const td = new TextDecoder();
const u8Slice = Uint8Array.prototype.slice;

const KEY_SLOTS = 1024;
const KEY_MASK = KEY_SLOTS - 1;

class JsbReader {
  readonly dv: DataView;
  pos = 4;
  private readonly keyStrs = new Array<string | undefined>(KEY_SLOTS);
  private readonly keyHashes = new Uint32Array(KEY_SLOTS);
  private readonly keyLens = new Uint16Array(KEY_SLOTS);

  constructor(readonly bytes: Uint8Array) {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  varint(): number {
    const b0 = this.bytes[this.pos++]!;
    if ((b0 & 0x80) === 0) return b0;
    let n = b0 & 0x7f;
    let mul = 128;
    for (;;) {
      const b = this.bytes[this.pos++]!;
      n += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return n;
      mul *= 128;
    }
  }

  str(): string {
    const n = this.varint();
    if (n === 0) return '';
    const { bytes, pos } = this;
    if (n <= 48) {
      let ascii = true;
      for (let i = 0; i < n; i++) {
        if (bytes[pos + i]! >= 0x80) {
          ascii = false;
          break;
        }
      }
      if (ascii) {
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[pos + i]!);
        this.pos = pos + n;
        return s;
      }
    }
    const s = td.decode(bytes.subarray(pos, pos + n));
    this.pos = pos + n;
    return s;
  }

  keyStr(): string {
    const n = this.varint();
    if (n === 0) return '';
    const { bytes, pos } = this;
    if (n <= 48) {
      let h = 2166136261 >>> 0;
      let ascii = true;
      for (let i = 0; i < n; i++) {
        const b = bytes[pos + i]!;
        if (b >= 0x80) {
          ascii = false;
          break;
        }
        h = Math.imul(h ^ b, 16777619) >>> 0;
      }
      if (ascii) {
        const slot = h & KEY_MASK;
        const cached = this.keyStrs[slot];
        if (cached !== undefined && this.keyHashes[slot] === h && this.keyLens[slot] === n) {
          let eq = true;
          for (let i = 0; i < n; i++) {
            if (cached.charCodeAt(i) !== bytes[pos + i]) {
              eq = false;
              break;
            }
          }
          if (eq) {
            this.pos = pos + n;
            return cached;
          }
        }
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[pos + i]!);
        this.pos = pos + n;
        this.keyStrs[slot] = s;
        this.keyHashes[slot] = h;
        this.keyLens[slot] = n;
        return s;
      }
    }
    const s = td.decode(bytes.subarray(pos, pos + n));
    this.pos = pos + n;
    return s;
  }

  private readArray(): unknown[] {
    const n = this.varint();
    // Fast path for `[lon, lat]` 2-number tuples (tens of thousands in landmass/lake rings).
    if (n === 2 && this.bytes[this.pos] === T.number && this.bytes[this.pos + 9] === T.number) {
      const x = this.dv.getFloat64(this.pos + 1, true);
      const y = this.dv.getFloat64(this.pos + 10, true);
      this.pos += 18;
      return [x, y];
    }
    const a = new Array(n);
    for (let i = 0; i < n; i++) a[i] = this.read();
    return a;
  }

  private readObject(): Record<string, unknown> {
    const n = this.varint();
    const o: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const k = this.keyStr();
      o[k] = this.read();
    }
    return o;
  }

  private readTypedArray(): TypedArray {
    const kind = this.bytes[this.pos++]!;
    const n = this.varint();
    const Ctor = CTOR_BY_KIND[kind]!;
    const byteLen = n * SIZE_BY_KIND[kind]!;
    // Fresh aligned buffer via native Uint8Array.prototype.slice (safe even when `bytes` is a Node Buffer).
    const copy: Uint8Array = u8Slice.call(this.bytes, this.pos, this.pos + byteLen);
    this.pos += byteLen;
    return new Ctor(copy.buffer as ArrayBuffer);
  }

  private readMap(): Map<unknown, unknown> {
    const n = this.varint();
    const m = new Map();
    for (let i = 0; i < n; i++) {
      const k = this.read();
      m.set(k, this.read());
    }
    return m;
  }

  private readSet(): Set<unknown> {
    const n = this.varint();
    const s = new Set();
    for (let i = 0; i < n; i++) s.add(this.read());
    return s;
  }

  read(): unknown {
    const t = this.bytes[this.pos++];
    switch (t) {
      case T.undefined:
        return undefined;
      case T.null:
        return null;
      case T.false:
        return false;
      case T.true:
        return true;
      case T.number: {
        const x = this.dv.getFloat64(this.pos, true);
        this.pos += 8;
        return x;
      }
      case T.string:
        return this.str();
      case T.array:
        return this.readArray();
      case T.object:
        return this.readObject();
      case T.typed:
        return this.readTypedArray();
      case T.map:
        return this.readMap();
      case T.set:
        return this.readSet();
      default:
        throw new Error(`decodeJsb: bad tag ${t} at ${this.pos - 1}`);
    }
  }
}

/** Decodes a JSB file into fresh JS values (plain objects, arrays, typed arrays, Maps, Sets). */
export function decodeJsb(bytes: Uint8Array): unknown {
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('decodeJsb: not a JSB file');
  const reader = new JsbReader(bytes);
  const v = reader.read();
  if (reader.pos !== bytes.length) throw new Error(`decodeJsb: trailing bytes at ${reader.pos}`);
  return v;
}
