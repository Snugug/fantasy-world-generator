/**
 * Surveys the shapes actually present in JSB world states: for every path (array indices as `[]`,
 * dictionary keys as `{}`), the key orders seen, and per key the kinds of value seen (integer or
 * fractional number, -0, NaN, strings with their distinct values, null, undefined, absent, typed
 * array kinds). The Rust types are written from this, so key order, optionality and null-vs-absent
 * follow what the generator really produces.
 *
 *   node schema-survey.mjs <file.jsb> [more.jsb ...] > survey.txt
 */
import fs from 'node:fs';
import { decodeJsb } from '../src/jsb.js';

interface KeyStats {
  kinds: Map<string, number>;
  strings: Map<string, number>;
  present: number;
}
interface PathStats {
  count: number;
  orders: Map<string, number>;
  keys: Map<string, KeyStats>;
  dict: boolean;
}

const stats = new Map<string, PathStats>();

const isDictKey = (k: string) => /^-?\d+(\.\d+)?$/.test(k);

function kindOf(v: unknown): string {
  if (v === undefined) return 'undefined';
  if (v === null) return 'null';
  if (typeof v === 'number') {
    if (Object.is(v, -0)) return 'number:-0';
    if (Number.isNaN(v)) return 'number:NaN';
    if (!Number.isFinite(v)) return 'number:inf';
    return Number.isInteger(v) ? 'number:int' : 'number:frac';
  }
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'boolean';
  if (ArrayBuffer.isView(v)) return v.constructor.name;
  if (Array.isArray(v)) return 'array';
  if (v instanceof Map) return 'Map';
  if (v instanceof Set) return 'Set';
  return 'object';
}

function visit(v: unknown, path: string): void {
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v)) return;
  if (Array.isArray(v)) {
    for (const x of v) visit(x, `${path}[]`);
    return;
  }
  if (v instanceof Map) {
    for (const [, x] of v) visit(x, `${path}<map>`);
    return;
  }
  if (v instanceof Set) {
    for (const x of v) visit(x, `${path}<set>`);
    return;
  }
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  const dict = keys.length > 0 && keys.every(isDictKey);
  let st = stats.get(path);
  if (!st) {
    st = { count: 0, orders: new Map(), keys: new Map(), dict };
    stats.set(path, st);
  }
  st.count++;
  st.dict ||= dict;
  if (dict) {
    for (const k of keys) {
      record(st, '{}', o[k]);
      visit(o[k], `${path}{}`);
    }
    return;
  }
  const order = keys.join(',');
  st.orders.set(order, (st.orders.get(order) ?? 0) + 1);
  for (const k of keys) {
    record(st, k, o[k]);
    visit(o[k], `${path}.${k}`);
  }
}

function record(st: PathStats, k: string, val: unknown): void {
  let ks = st.keys.get(k);
  if (!ks) {
    ks = { kinds: new Map(), strings: new Map(), present: 0 };
    st.keys.set(k, ks);
  }
  ks.present++;
  const kind = kindOf(val);
  ks.kinds.set(kind, (ks.kinds.get(kind) ?? 0) + 1);
  if (typeof val === 'string' && ks.strings.size <= 40) ks.strings.set(val, (ks.strings.get(val) ?? 0) + 1);
}

/**
 * One key order of which every observed order is a subsequence (so a struct with optional fields
 * reproduces them all), or null when the observed orders contradict each other.
 */
function mergeOrders(orders: string[][]): string[] | null {
  const succ = new Map<string, Set<string>>();
  const indeg = new Map<string, number>();
  const firstSeen: string[] = [];
  for (const o of orders) {
    for (const k of o) {
      if (!indeg.has(k)) {
        indeg.set(k, 0);
        succ.set(k, new Set());
        firstSeen.push(k);
      }
    }
    for (let i = 0; i + 1 < o.length; i++) {
      const s = succ.get(o[i]!)!;
      if (!s.has(o[i + 1]!)) {
        s.add(o[i + 1]!);
        indeg.set(o[i + 1]!, indeg.get(o[i + 1]!)! + 1);
      }
    }
  }
  const out: string[] = [];
  const ready = firstSeen.filter((k) => indeg.get(k) === 0);
  while (ready.length > 0) {
    // Prefer keys in the order they were first seen, for a stable, readable result.
    ready.sort((a, b) => firstSeen.indexOf(a) - firstSeen.indexOf(b));
    const k = ready.shift()!;
    out.push(k);
    for (const n of succ.get(k)!) {
      indeg.set(n, indeg.get(n)! - 1);
      if (indeg.get(n) === 0) ready.push(n);
    }
  }
  return out.length === firstSeen.length ? out : null;
}

for (const f of process.argv.slice(2)) visit(decodeJsb(fs.readFileSync(f)), '$');

for (const [path, st] of [...stats].sort(([a], [b]) => (a < b ? -1 : 1))) {
  console.log(`${path}  (${st.count} objects${st.dict ? ', DICTIONARY' : ''})`);
  const orders = [...st.orders].sort((a, b) => b[1] - a[1]);
  if (orders.length > 1) {
    const merged = mergeOrders(orders.map(([o]) => o.split(',')));
    console.log(merged ? `  merged order: ${merged.join(',')}` : '  KEY ORDER CONFLICT (no single field order explains all objects)');
    console.log(`  ${orders.length} key orders:`);
    for (const [o, n] of orders.slice(0, 8)) console.log(`    ${n}× ${o}`);
  } else if (orders.length === 1) {
    console.log(`  order: ${orders[0]![0]}`);
  }
  for (const [k, ks] of st.keys) {
    const absent = st.dict ? '' : st.count - ks.present > 0 ? ` absent:${st.count - ks.present}` : '';
    const kinds = [...ks.kinds].map(([kk, n]) => `${kk}:${n}`).join(' ');
    let strs = '';
    if (ks.strings.size > 0) {
      const vals = [...ks.strings.keys()];
      strs = ks.strings.size > 40 ? ' strings: (many)' : ` strings: ${vals.map((s) => JSON.stringify(s)).join(' | ')}`;
    }
    console.log(`  - ${k}: ${kinds}${absent}${strs}`);
  }
}
