/**
 * JSB: lossless binary encoding of JavaScript values, shared with the Rust crate (`fmg_worldgen::jsb`).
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

const te = new TextEncoder();

export { decodeJsb } from './jsb-decode.js';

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
    this.ensure(5);
    const buf = this.buf;
    let len = this.len;
    while (n >= 128) {
      buf[len++] = (n & 0x7f) | 0x80;
      n = Math.floor(n / 128);
    }
    buf[len++] = n;
    this.len = len;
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
    const n = s.length;
    if (n === 0) {
      this.byte(0);
      return;
    }
    // Fast inline ASCII path (covers >99% of keys and identifiers without TextEncoder overhead).
    if (n < 128) {
      this.ensure(1 + n);
      const buf = this.buf;
      const start = this.len + 1;
      for (let i = 0; i < n; i++) {
        const c = s.charCodeAt(i);
        if (c >= 0x80) {
          const b = te.encode(s);
          this.varint(b.length);
          this.bytes(b);
          return;
        }
        buf[start + i] = c;
      }
      buf[this.len] = n;
      this.len = start + n;
      return;
    }
    const b = te.encode(s);
    this.varint(b.length);
    this.bytes(b);
  }
}

function writeComposite(out: Out, stack: Set<object>, o: object): void {
  if (ArrayBuffer.isView(o)) {
    const kind = KIND_BY_NAME.get(o.constructor.name);
    if (kind === undefined) throw new Error(`encodeJsb: unsupported view ${o.constructor.name}`);
    const ta = o as TypedArray;
    out.byte(T.typed);
    out.byte(kind);
    out.varint(ta.length);
    out.bytes(new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength));
  } else if (Array.isArray(o)) {
    out.byte(T.array);
    out.varint(o.length);
    for (let i = 0; i < o.length; i++) writeValue(out, stack, o[i]);
  } else if (o instanceof Map) {
    out.byte(T.map);
    out.varint(o.size);
    for (const [k, val] of o) {
      writeValue(out, stack, k);
      writeValue(out, stack, val);
    }
  } else if (o instanceof Set) {
    out.byte(T.set);
    out.varint(o.size);
    for (const val of o) writeValue(out, stack, val);
  } else {
    const proto = Object.getPrototypeOf(o);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error(`encodeJsb: unsupported ${o.constructor?.name}`);
    }
    const keys = Object.keys(o);
    out.byte(T.object);
    out.varint(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      out.str(k);
      writeValue(out, stack, (o as Record<string, unknown>)[k]);
    }
  }
}

function writeValue(out: Out, stack: Set<object>, v: unknown): void {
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
      throw new Error(`encodeJsb: unsupported ${typeof v}`);
  }
  const o = v as object;
  if (stack.has(o)) throw new Error('encodeJsb: cycle detected');
  stack.add(o);
  try {
    writeComposite(out, stack, o);
  } finally {
    stack.delete(o);
  }
}

/** Encodes `value` as a JSB file. Throws on functions, symbols, class instances and cycles. */
export function encodeJsb(value: unknown): Uint8Array {
  const out = new Out();
  for (const b of MAGIC) out.byte(b);
  writeValue(out, new Set<object>(), value);
  return out.buf.subarray(0, out.len);
}
