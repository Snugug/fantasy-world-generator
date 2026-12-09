/**
 * Strict structural comparison of two JS values, for byte-identity checks between the TypeScript
 * reference and the Rust port. Numbers compare by `Object.is` (so -0 ≠ 0 and NaN = NaN), typed
 * arrays by kind and bytes, objects by key set and values. Key *order* differences are reported
 * separately (`orderDiffs`): the world hash ignores them, JSON exports do not.
 */

export interface Diff {
  path: string;
  message: string;
}

export interface CompareResult {
  equal: boolean;
  diffs: Diff[];
  diffCount: number;
  orderDiffs: Diff[];
  orderDiffCount: number;
}

const describe = (v: unknown): string => {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  if (typeof v === 'string') return JSON.stringify(v.length > 80 ? `${v.slice(0, 80)}…` : v);
  if (ArrayBuffer.isView(v)) return `${v.constructor.name}(${(v as unknown as ArrayLike<number>).length})`;
  if (Array.isArray(v)) return `Array(${v.length})`;
  if (v instanceof Map) return `Map(${v.size})`;
  if (v instanceof Set) return `Set(${v.size})`;
  if (typeof v === 'object') return `{${Object.keys(v as object).slice(0, 6).join(',')}${Object.keys(v as object).length > 6 ? ',…' : ''}}`;
  return typeof v;
};

/** Compares `expected` (TypeScript) with `actual` (Rust); keeps the first `limit` diffs of each kind. */
export function compareValues(expected: unknown, actual: unknown, limit = 50): CompareResult {
  const diffs: Diff[] = [];
  const orderDiffs: Diff[] = [];
  let diffCount = 0;
  let orderDiffCount = 0;
  const diff = (path: string, message: string) => {
    diffCount++;
    if (diffs.length < limit) diffs.push({ path, message });
  };

  const walk = (e: unknown, a: unknown, path: string): void => {
    if (typeof e === 'number' && typeof a === 'number') {
      if (!Object.is(e, a)) diff(path, `expected ${describe(e)}, got ${describe(a)}`);
      return;
    }
    if (e === a) return;
    if (e === null || a === null || typeof e !== 'object' || typeof a !== 'object') {
      diff(path, `expected ${describe(e)}, got ${describe(a)}`);
      return;
    }
    if (ArrayBuffer.isView(e) || ArrayBuffer.isView(a)) {
      if (!ArrayBuffer.isView(e) || !ArrayBuffer.isView(a) || e.constructor.name !== a.constructor.name) {
        diff(path, `expected ${describe(e)}, got ${describe(a)}`);
        return;
      }
      const ea = e as unknown as ArrayLike<number>;
      const aa = a as unknown as ArrayLike<number>;
      if (ea.length !== aa.length) {
        diff(path, `expected length ${ea.length}, got ${aa.length}`);
        return;
      }
      const eb = new Uint8Array(e.buffer, e.byteOffset, e.byteLength);
      const ab = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      if (eb.length === ab.length && Buffer.compare(eb, ab) === 0) return;
      let bad = 0;
      let first = -1;
      for (let i = 0; i < ea.length; i++) {
        if (!Object.is(ea[i], aa[i])) {
          bad++;
          if (first < 0) first = i;
        }
      }
      diff(path, `${bad} of ${ea.length} elements differ; first [${first}]: expected ${describe(ea[first])}, got ${describe(aa[first])}`);
      return;
    }
    if (Array.isArray(e) || Array.isArray(a)) {
      if (!Array.isArray(e) || !Array.isArray(a)) {
        diff(path, `expected ${describe(e)}, got ${describe(a)}`);
        return;
      }
      if (e.length !== a.length) diff(path, `expected length ${e.length}, got ${a.length}`);
      const n = Math.min(e.length, a.length);
      for (let i = 0; i < n; i++) walk(e[i], a[i], `${path}[${i}]`);
      return;
    }
    if (e instanceof Map || a instanceof Map) {
      if (!(e instanceof Map) || !(a instanceof Map)) {
        diff(path, `expected ${describe(e)}, got ${describe(a)}`);
        return;
      }
      const ek = [...e.keys()];
      const ak = [...a.keys()];
      if (ek.length !== ak.length) diff(path, `expected Map size ${ek.length}, got ${ak.length}`);
      for (let i = 0; i < Math.min(ek.length, ak.length); i++) {
        walk(ek[i], ak[i], `${path}<key ${i}>`);
        walk(e.get(ek[i]), a.get(ak[i]), `${path}.get(${String(ek[i])})`);
      }
      return;
    }
    if (e instanceof Set || a instanceof Set) {
      if (!(e instanceof Set) || !(a instanceof Set)) {
        diff(path, `expected ${describe(e)}, got ${describe(a)}`);
        return;
      }
      walk([...e], [...a], `${path}<set>`);
      return;
    }
    const eo = e as Record<string, unknown>;
    const ao = a as Record<string, unknown>;
    const ek = Object.keys(eo);
    const ak = Object.keys(ao);
    const aset = new Set(ak);
    const eset = new Set(ek);
    for (const k of ek) if (!aset.has(k)) diff(`${path}.${k}`, `missing key (expected ${describe(eo[k])})`);
    for (const k of ak) if (!eset.has(k)) diff(`${path}.${k}`, `unexpected key (got ${describe(ao[k])})`);
    const common = ek.filter((k) => aset.has(k));
    const commonA = ak.filter((k) => eset.has(k));
    if (common.join('\u0000') !== commonA.join('\u0000')) {
      orderDiffCount++;
      if (orderDiffs.length < limit) orderDiffs.push({ path, message: `key order: expected [${ek.join(',')}], got [${ak.join(',')}]` });
    }
    for (const k of common) walk(eo[k], ao[k], `${path}.${k}`);
  };

  walk(expected, actual, '$');
  return { equal: diffCount === 0, diffs, diffCount, orderDiffs, orderDiffCount };
}

/** Human-readable report of a comparison. */
export function formatCompare(r: CompareResult): string {
  const lines: string[] = [];
  lines.push(r.equal ? 'EQUAL' : `DIFFERENT: ${r.diffCount} difference(s)`);
  for (const d of r.diffs) lines.push(`  ${d.path}: ${d.message}`);
  if (r.diffCount > r.diffs.length) lines.push(`  … ${r.diffCount - r.diffs.length} more`);
  if (r.orderDiffCount > 0) {
    lines.push(`key-order differences: ${r.orderDiffCount}`);
    for (const d of r.orderDiffs.slice(0, 10)) lines.push(`  ${d.path}: ${d.message}`);
  }
  return lines.join('\n');
}
