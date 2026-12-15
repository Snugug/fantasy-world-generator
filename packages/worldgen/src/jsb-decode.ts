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

/** Decodes a JSB file into fresh JS values (plain objects, arrays, typed arrays, Maps, Sets). */
export function decodeJsb(bytes: Uint8Array): unknown {
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('decodeJsb: not a JSB file');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 4;

  const varint = (): number => {
    const b0 = bytes[pos++]!;
    if ((b0 & 0x80) === 0) return b0;
    let n = b0 & 0x7f;
    let mul = 128;
    for (;;) {
      const b = bytes[pos++]!;
      n += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return n;
      mul *= 128;
    }
  };

  const KEY_SLOTS = 1024;
  const KEY_MASK = KEY_SLOTS - 1;
  const keyStrs = new Array<string | undefined>(KEY_SLOTS);
  const keyHashes = new Uint32Array(KEY_SLOTS);
  const keyLens = new Uint16Array(KEY_SLOTS);

  const str = (): string => {
    const n = varint();
    if (n === 0) return '';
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
        pos += n;
        return s;
      }
    }
    const s = td.decode(bytes.subarray(pos, pos + n));
    pos += n;
    return s;
  };

  const keyStr = (): string => {
    const n = varint();
    if (n === 0) return '';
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
        const cached = keyStrs[slot];
        if (cached !== undefined && keyHashes[slot] === h && keyLens[slot] === n) {
          let eq = true;
          for (let i = 0; i < n; i++) {
            if (cached.charCodeAt(i) !== bytes[pos + i]) {
              eq = false;
              break;
            }
          }
          if (eq) {
            pos += n;
            return cached;
          }
        }
        let s = '';
        for (let i = 0; i < n; i++) s += String.fromCharCode(bytes[pos + i]!);
        pos += n;
        keyStrs[slot] = s;
        keyHashes[slot] = h;
        keyLens[slot] = n;
        return s;
      }
    }
    const s = td.decode(bytes.subarray(pos, pos + n));
    pos += n;
    return s;
  };

  const read = (): unknown => {
    const t = bytes[pos++];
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
        const x = dv.getFloat64(pos, true);
        pos += 8;
        return x;
      }
      case T.string:
        return str();
      case T.array: {
        const n = varint();
        // Fast path for `[lon, lat]` 2-number tuples (tens of thousands in landmass/lake rings).
        if (n === 2 && bytes[pos] === T.number && bytes[pos + 9] === T.number) {
          const x = dv.getFloat64(pos + 1, true);
          const y = dv.getFloat64(pos + 10, true);
          pos += 18;
          return [x, y];
        }
        const a = new Array(n);
        for (let i = 0; i < n; i++) a[i] = read();
        return a;
      }
      case T.object: {
        const n = varint();
        const o: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) {
          const k = keyStr();
          o[k] = read();
        }
        return o;
      }
      case T.typed: {
        const kind = bytes[pos++]!;
        const n = varint();
        const Ctor = CTOR_BY_KIND[kind]!;
        const byteLen = n * SIZE_BY_KIND[kind]!;
        // Fresh aligned buffer via native Uint8Array.prototype.slice (safe even when `bytes` is a Node Buffer).
        const copy: Uint8Array = u8Slice.call(bytes, pos, pos + byteLen);
        pos += byteLen;
        return new Ctor(copy.buffer as ArrayBuffer);
      }
      case T.map: {
        const n = varint();
        const m = new Map();
        for (let i = 0; i < n; i++) {
          const k = read();
          m.set(k, read());
        }
        return m;
      }
      case T.set: {
        const n = varint();
        const s = new Set();
        for (let i = 0; i < n; i++) s.add(read());
        return s;
      }
      default:
        throw new Error(`decodeJsb: bad tag ${t} at ${pos - 1}`);
    }
  };
  const v = read();
  if (pos !== bytes.length) throw new Error(`decodeJsb: trailing bytes at ${pos}`);
  return v;
}
