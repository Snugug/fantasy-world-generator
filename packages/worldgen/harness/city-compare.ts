/**
 * Field-by-field comparison of city or rural-site geometry outputs, for porting work:
 *
 *   node city-compare.mjs <expected.jsb> <actual.jsb> [--fields a,b,...] [--limit N] [--show K]
 *
 * Both files are `[{ id, geometry }]` (cities.jsb / rural-sites.jsb shape). Entries of `actual` are
 * matched to `expected` by id (so `actual` may be a subset, e.g. from `fmg-cli city --only`). For
 * each geometry field (all of the expected entry's keys, or `--fields`), prints how many entries
 * match, and for the first `--show` (default 1) differing entries of each field, the diff (up to
 * `--limit` lines). Exits 0 when every compared field of every entry is equal (key order included).
 */
import fs from 'node:fs';
import { decodeJsb } from '../src/jsb.js';
import { compareValues, formatCompare } from './compare.js';

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const limit = Number(flag('--limit') ?? 20);
const show = Number(flag('--show') ?? 1);
const fieldsArg = flag('--fields');
const [expectedPath, actualPath] = args;
if (!expectedPath || !actualPath) {
  console.error('usage: city-compare <expected.jsb> <actual.jsb> [--fields a,b] [--limit N] [--show K]');
  process.exit(2);
}
type Entry = { id: number; geometry: Record<string, unknown> };
const expected = decodeJsb(fs.readFileSync(expectedPath)) as Entry[];
const actual = decodeJsb(fs.readFileSync(actualPath)) as Entry[];
const byId = new Map(expected.map((e, i) => [e.id, { e, i }]));
const stats = new Map<string, { ok: number; bad: number; shown: number }>();
let allEqual = true;
let missing = 0;
for (const a of actual) {
  const hit = byId.get(a.id);
  if (!hit) {
    missing++;
    continue;
  }
  const eg = hit.e.geometry;
  const ag = a.geometry ?? {};
  const fields = fieldsArg ? fieldsArg.split(',') : [...new Set([...Object.keys(eg ?? {}), ...Object.keys(ag)])];
  if (!fieldsArg) {
    const ek = Object.keys(eg ?? {}).join(',');
    const ak = Object.keys(ag).join(',');
    if (ek !== ak) {
      allEqual = false;
      const s = stats.get('<key order>') ?? { ok: 0, bad: 0, shown: 0 };
      s.bad++;
      if (s.shown++ < show) console.log(`[#${hit.i} id ${a.id}] geometry keys differ:\n  expected ${ek}\n  actual   ${ak}`);
      stats.set('<key order>', s);
    }
  }
  for (const f of fields) {
    const r = compareValues((eg as Record<string, unknown>)?.[f], ag[f], limit);
    const s = stats.get(f) ?? { ok: 0, bad: 0, shown: 0 };
    if (r.equal && r.orderDiffCount === 0) s.ok++;
    else {
      s.bad++;
      allEqual = false;
      if (s.shown++ < show) console.log(`[#${hit.i} id ${a.id}] ${f}:\n${formatCompare(r)}\n`);
    }
    stats.set(f, s);
  }
}
console.log('field'.padEnd(24), 'equal', 'differ');
for (const [f, s] of stats) console.log(f.padEnd(24), String(s.ok).padStart(5), String(s.bad).padStart(6));
if (missing) console.log(`${missing} actual entr${missing === 1 ? 'y' : 'ies'} with no expected id`);
console.log(allEqual ? 'ALL EQUAL' : 'DIFFERENT');
process.exitCode = allEqual ? 0 : 1;
