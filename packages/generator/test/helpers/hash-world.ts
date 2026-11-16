import { createHash } from 'node:crypto';
import type { WorldState } from '@fantasy-maps/core';

const TAG = {
  null: 0,
  undefined: 1,
  false: 2,
  true: 3,
  number: 4,
  string: 5,
  array: 6,
  object: 7,
  typed: 8,
  bigint: 9,
  map: 10,
  set: 11,
} as const;

/**
 * SHA-256 over a canonical walk of `state`. Object keys are sorted, typed arrays hash their raw
 * bytes, numbers hash as Float64 bytes (distinguishing -0 and NaN). Unsupported values and
 * cycles throw instead of being skipped.
 */
export function hashWorldState(state: WorldState): string {
  const hash = createHash('sha256');
  const f64 = new DataView(new ArrayBuffer(8));
  const u32 = new DataView(new ArrayBuffer(4));
  const stack = new Set<object>();

  const tag = (t: number) => {
    hash.update(Uint8Array.of(t));
  };
  const len = (n: number) => {
    u32.setUint32(0, n, true);
    hash.update(new Uint8Array(u32.buffer));
  };
  const str = (s: string) => {
    const b = Buffer.from(s, 'utf8');
    len(b.length);
    hash.update(b);
  };
  const num = (n: number) => {
    f64.setFloat64(0, n, true);
    hash.update(new Uint8Array(f64.buffer));
  };

  const walk = (value: unknown, path: string): void => {
    if (value === null) return tag(TAG.null);
    if (value === undefined) return tag(TAG.undefined);
    switch (typeof value) {
      case 'boolean':
        return tag(value ? TAG.true : TAG.false);
      case 'number':
        tag(TAG.number);
        return num(value);
      case 'string':
        tag(TAG.string);
        return str(value);
      case 'bigint':
        tag(TAG.bigint);
        return str(value.toString());
      case 'object':
        break;
      default:
        throw new Error(`hashWorldState: unsupported ${typeof value} at ${path}`);
    }
    const obj = value as object;
    if (stack.has(obj)) throw new Error(`hashWorldState: cycle at ${path}`);
    stack.add(obj);
    try {
      if (ArrayBuffer.isView(obj)) {
        if (obj instanceof DataView) throw new Error(`hashWorldState: DataView at ${path}`);
        const ta = obj as unknown as {
          length: number;
          byteOffset: number;
          byteLength: number;
          buffer: ArrayBufferLike;
        };
        tag(TAG.typed);
        str(obj.constructor.name);
        len(ta.length);
        hash.update(new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength));
      } else if (Array.isArray(obj)) {
        tag(TAG.array);
        len(obj.length);
        obj.forEach((v, i) => walk(v, `${path}[${i}]`));
      } else if (obj instanceof Map) {
        tag(TAG.map);
        const entries = [...obj.entries()].sort(([a], [b]) => compareKeys(a, b, path));
        len(entries.length);
        for (const [k, v] of entries) {
          walk(k, `${path}<key>`);
          walk(v, `${path}.get(${String(k)})`);
        }
      } else if (obj instanceof Set) {
        tag(TAG.set);
        const items = [...obj].sort((a, b) => compareKeys(a, b, path));
        len(items.length);
        items.forEach((v) => walk(v, `${path}<item>`));
      } else {
        const proto = Object.getPrototypeOf(obj);
        if (proto !== Object.prototype && proto !== null) {
          throw new Error(`hashWorldState: unsupported ${obj.constructor?.name} at ${path}`);
        }
        const keys = Object.keys(obj).sort();
        tag(TAG.object);
        len(keys.length);
        for (const k of keys) {
          str(k);
          walk((obj as Record<string, unknown>)[k], `${path}.${k}`);
        }
      }
    } finally {
      stack.delete(obj);
    }
  };

  walk(state, '$');
  return hash.digest('hex');
}

function compareKeys(a: unknown, b: unknown, path: string): number {
  if (typeof a !== typeof b || (typeof a !== 'string' && typeof a !== 'number')) {
    throw new Error(`hashWorldState: unsortable Map/Set keys at ${path}`);
  }
  return a < (b as typeof a) ? -1 : a > (b as typeof a) ? 1 : 0;
}
