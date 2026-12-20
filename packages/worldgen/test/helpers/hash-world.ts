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

class WorldHasher {
  private readonly hash = createHash('sha256');
  private readonly f64 = new DataView(new ArrayBuffer(8));
  private readonly u32 = new DataView(new ArrayBuffer(4));
  private readonly stack = new Set<object>();

  private tag(t: number): void {
    this.hash.update(Uint8Array.of(t));
  }

  private len(n: number): void {
    this.u32.setUint32(0, n, true);
    this.hash.update(new Uint8Array(this.u32.buffer));
  }

  private str(s: string): void {
    const b = Buffer.from(s, 'utf8');
    this.len(b.length);
    this.hash.update(b);
  }

  private num(n: number): void {
    this.f64.setFloat64(0, n, true);
    this.hash.update(new Uint8Array(this.f64.buffer));
  }

  private walkComposite(obj: object, path: string): void {
    if (ArrayBuffer.isView(obj)) {
      if (obj instanceof DataView) throw new Error(`hashWorldState: DataView at ${path}`);
      const ta = obj as unknown as {
        length: number;
        byteOffset: number;
        byteLength: number;
        buffer: ArrayBufferLike;
      };
      this.tag(TAG.typed);
      this.str(obj.constructor.name);
      this.len(ta.length);
      this.hash.update(new Uint8Array(ta.buffer, ta.byteOffset, ta.byteLength));
    } else if (Array.isArray(obj)) {
      this.tag(TAG.array);
      this.len(obj.length);
      obj.forEach((v, i) => this.walk(v, `${path}[${i}]`));
    } else if (obj instanceof Map) {
      this.tag(TAG.map);
      const entries = [...obj.entries()].sort(([a], [b]) => compareKeys(a, b, path));
      this.len(entries.length);
      for (const [k, v] of entries) {
        this.walk(k, `${path}<key>`);
        this.walk(v, `${path}.get(${String(k)})`);
      }
    } else if (obj instanceof Set) {
      this.tag(TAG.set);
      const items = [...obj].sort((a, b) => compareKeys(a, b, path));
      this.len(items.length);
      items.forEach((v) => this.walk(v, `${path}<item>`));
    } else {
      const proto = Object.getPrototypeOf(obj);
      if (proto !== Object.prototype && proto !== null) {
        throw new Error(`hashWorldState: unsupported ${obj.constructor?.name} at ${path}`);
      }
      const keys = Object.keys(obj).sort();
      this.tag(TAG.object);
      this.len(keys.length);
      for (const k of keys) {
        this.str(k);
        this.walk((obj as Record<string, unknown>)[k], `${path}.${k}`);
      }
    }
  }

  walk(value: unknown, path: string): void {
    if (value === null) return this.tag(TAG.null);
    if (value === undefined) return this.tag(TAG.undefined);
    switch (typeof value) {
      case 'boolean':
        return this.tag(value ? TAG.true : TAG.false);
      case 'number':
        this.tag(TAG.number);
        return this.num(value);
      case 'string':
        this.tag(TAG.string);
        return this.str(value);
      case 'bigint':
        this.tag(TAG.bigint);
        return this.str(value.toString());
      case 'object':
        break;
      default:
        throw new Error(`hashWorldState: unsupported ${typeof value} at ${path}`);
    }
    const obj = value as object;
    if (this.stack.has(obj)) throw new Error(`hashWorldState: cycle at ${path}`);
    this.stack.add(obj);
    try {
      this.walkComposite(obj, path);
    } finally {
      this.stack.delete(obj);
    }
  }

  digest(): string {
    return this.hash.digest('hex');
  }
}

export function hashWorldState(state: WorldState): string {
  const hasher = new WorldHasher();
  hasher.walk(state, '$');
  return hasher.digest();
}

function compareKeys(a: unknown, b: unknown, path: string): number {
  if (typeof a !== typeof b || (typeof a !== 'string' && typeof a !== 'number')) {
    throw new Error(`hashWorldState: unsortable Map/Set keys at ${path}`);
  }
  return a < (b as typeof a) ? -1 : a > (b as typeof a) ? 1 : 0;
}
