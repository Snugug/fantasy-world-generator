/**
 * Compares two JSB files strictly: `node compare-cli.mjs <expected.jsb> <actual.jsb> [--limit N] [--at path.prefix]`.
 * Exits 0 when equal, 1 when they differ. `--at` restricts the comparison to a sub-value
 * (e.g. `--at cells.elevationMeters` or `--at settlements.3`).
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
const limit = Number(flag('--limit') ?? 40);
const at = flag('--at');
const [expectedPath, actualPath] = args;
if (!expectedPath || !actualPath) {
  console.error('usage: compare-cli <expected.jsb> <actual.jsb> [--limit N] [--at path]');
  process.exit(2);
}
const pick = (v: unknown): unknown => {
  if (!at) return v;
  let cur = v as Record<string, unknown>;
  for (const k of at.split('.')) cur = cur?.[k] as Record<string, unknown>;
  return cur;
};
const expected = pick(decodeJsb(fs.readFileSync(expectedPath)));
const actual = pick(decodeJsb(fs.readFileSync(actualPath)));
const r = compareValues(expected, actual, limit);
console.log(formatCompare(r));
process.exitCode = r.equal ? 0 : 1;
