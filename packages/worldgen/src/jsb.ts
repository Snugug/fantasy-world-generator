/**
 * JSB: lossless binary encoding of JavaScript values, shared with the Rust crate (`fmg_js::jsb`).
 * Keeps typed-array kinds, `undefined` vs `null` vs absent keys, `-0`, `NaN`, key order, Maps and
 * Sets — everything the world hash and byte-identity care about. See the Rust module for the format.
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

const KINDS: Array<[number, string, new (b: ArrayBuffer) => TypedArray, number]> = [
  [1, 'Int8Array', Int8Array, 1],
  [2, 'Uint8Array', Uint8Array, 1],
  [3, 'Uint8ClampedArray', Uint8ClampedArray, 1],
  [4, 'Int16Array', Int16Array, 2],
  [5, 'Uint16Array', Uint16Array, 2],
  [6, 'Int32Array', Int32Array, 4],
  [7, 'Uint32Array', Uint32Array, 4],
  [8, 'Float32Array', Float32Array, 4],
  [9, 'Float64Array', Float64Array, 8],
];
const KIND_BY_NAME = new Map(KINDS.map(([k, n]) => [n, k]));
const CTOR_BY_KIND = new Map(KINDS.map(([k, , c, s]) => [k, [c, s] as const]));

class Out {
  buf = new Uint8Array(1 << 20);
  len = 0;
  private dv = new DataView(this.buf.buffer);
  ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    let cap = this.buf.length * 2;
    while (cap < this.len + n) cap *= 2;
    const nb = new Uint8Array(cap);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
    this.dv = new DataView(nb.buffer);
  }
  byte(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b;
  }
  varint(n: number): void {
    do {
      let b = n % 128;
      n = Math.floor(n / 128);
      if (n > 0) b |= 0x80;
      this.byte(b);
    } while (n > 0);
  }
  f64(x: number): void {
    this.ensure(8);
    this.dv.setFloat64(this.len, x, true);
    this.len += 8;
  }
  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }
  str(s: string): void {
    const b = new TextEncoder().encode(s);
    this.varint(b.length);
    this.bytes(b);
  }
}

/** Encodes `value` as a JSB file. Throws on functions, symbols, class instances and cycles. */
export function encodeJsb(value: unknown): Uint8Array {
  const out = new Out();
  for (const b of MAGIC) out.byte(b);
  const stack = new Set<object>();
  const walk = (v: unknown, path: string): void => {
    if (v === undefined) return out.byte(T.undefined);
    if (v === null) return out.byte(T.null);
    switch (typeof v) {
      case 'boolean':
        return out.byte(v ? T.true : T.false);
      case 'number':
        out.byte(T.number);
        return out.f64(v);
      case 'string':
        out.byte(T.string);
        return out.str(v);
      case 'object':
        break;
      default:
        throw new Error(`encodeJsb: unsupported ${typeof v} at ${path}`);
    }
    const o = v as object;
    if (stack.has(o)) throw new Error(`encodeJsb: cycle at ${path}`);
    stack.add(o);
    try {
      if (ArrayBuffer.isView(o)) {
        const kind = KIND_BY_NAME.get(o.constructor.name);
        if (kind === undefined) throw new Error(`encodeJsb: unsupported view ${o.constructor.name} at ${path}`);
        const ta = o as TypedArray;
        out.byte(T.typed);
        out.byte(kind);
        out.varint(ta.length);
        out.bytes(new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength));
      } else if (Array.isArray(o)) {
        out.byte(T.array);
        out.varint(o.length);
        for (let i = 0; i < o.length; i++) walk(o[i], `${path}[${i}]`);
      } else if (o instanceof Map) {
        out.byte(T.map);
        out.varint(o.size);
        let i = 0;
        for (const [k, val] of o) {
          walk(k, `${path}<key ${i}>`);
          walk(val, `${path}.get(${String(k)})`);
          i++;
        }
      } else if (o instanceof Set) {
        out.byte(T.set);
        out.varint(o.size);
        let i = 0;
        for (const val of o) walk(val, `${path}<item ${i++}>`);
      } else {
        const proto = Object.getPrototypeOf(o);
        if (proto !== Object.prototype && proto !== null) {
          throw new Error(`encodeJsb: unsupported ${o.constructor?.name} at ${path}`);
        }
        const keys = Object.keys(o);
        out.byte(T.object);
        out.varint(keys.length);
        for (const k of keys) {
          out.str(k);
          walk((o as Record<string, unknown>)[k], `${path}.${k}`);
        }
      }
    } finally {
      stack.delete(o);
    }
  };
  walk(value, '$');
  return out.buf.slice(0, out.len);
}

/** Decodes a JSB file into fresh JS values (plain objects, arrays, typed arrays, Maps, Sets). */
export function decodeJsb(bytes: Uint8Array): unknown {
  for (let i = 0; i < 4; i++) if (bytes[i] !== MAGIC[i]) throw new Error('decodeJsb: not a JSB file');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const td = new TextDecoder();
  let pos = 4;
  const varint = (): number => {
    let n = 0;
    let mul = 1;
    for (;;) {
      const b = bytes[pos++]!;
      n += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return n;
      mul *= 128;
    }
  };
  const str = (): string => {
    const n = varint();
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
        const a = new Array(n);
        for (let i = 0; i < n; i++) a[i] = read();
        return a;
      }
      case T.object: {
        const n = varint();
        const o: Record<string, unknown> = {};
        for (let i = 0; i < n; i++) {
          const k = str();
          o[k] = read();
        }
        return o;
      }
      case T.typed: {
        const kind = bytes[pos++]!;
        const n = varint();
        const [Ctor, size] = CTOR_BY_KIND.get(kind)!;
        // A fresh, aligned buffer (`bytes` may be a Node Buffer, whose `slice` is a view, not a copy).
        const copy = new Uint8Array(n * size);
        copy.set(bytes.subarray(pos, pos + n * size));
        pos += n * size;
        return new Ctor(copy.buffer);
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
