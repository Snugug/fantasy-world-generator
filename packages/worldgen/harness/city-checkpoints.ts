/**
 * Writes the TypeScript reference city and rural-site geometry for finished worlds:
 *
 *   node city-checkpoints.mjs <checkpointDir> [world ...] [--every N]
 *
 * Reads `<checkpointDir>/<world>/transport.jsb` (the finished world) and writes
 * `<world>/cities.jsb` (`[{ id, geometry }]` for every N-th settlement, default every one) and
 * `<world>/rural-sites.jsb` (`[{ id, geometry }]`). Each geometry is synthesized on a fresh decoded
 * copy of the world for a sample of settlements too, and compared with the in-sequence result, to
 * show the synthesis has no hidden dependence on what was synthesized before.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { WorldState } from '@fantasy-maps/core';
import { synthesizeSettlementGeometry } from '../../generator/src/city/synthesize-city.js';
import { synthesizeRuralSiteGeometry } from '../../generator/src/rural-site-geometry/synthesize-rural-site-geometry.js';
import { decodeJsb, encodeJsb } from '../src/jsb.js';
import { compareValues, formatCompare } from './compare.js';

const args = process.argv.slice(2);
const everyAt = args.indexOf('--every');
const every = everyAt >= 0 ? Number(args.splice(everyAt, 2)[1]) : 1;
const [dir, ...worlds] = args;
if (!dir) throw new Error('usage: city-checkpoints <checkpointDir> [world ...] [--every N]');
const names = worlds.length > 0 ? worlds : fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'transport.jsb')));

let failures = 0;
for (const name of names) {
  const bytes = fs.readFileSync(path.join(dir, name, 'transport.jsb'));
  const state = decodeJsb(bytes) as WorldState;
  const t0 = performance.now();
  const cities: Array<{ id: number; geometry: unknown }> = [];
  state.settlements.forEach((s, i) => {
    if (i % every !== 0) return;
    const geometry = synthesizeSettlementGeometry(state, s);
    cities.push({ id: s.id, geometry });
    if (i % (every * 25) === 0) {
      const fresh = decodeJsb(bytes) as WorldState;
      const again = synthesizeSettlementGeometry(fresh, fresh.settlements[i]!);
      const r = compareValues(geometry, again, 5);
      if (!r.equal) {
        failures++;
        console.error(`[${name}] settlement ${s.id}: fresh-world synthesis differs\n${formatCompare(r)}`);
      }
    }
  });
  const t1 = performance.now();
  const sites: Array<{ id: number; geometry: unknown }> = [];
  for (const site of state.ruralSites ?? []) sites.push({ id: site.id, geometry: synthesizeRuralSiteGeometry(state, site) });
  const t2 = performance.now();
  fs.writeFileSync(path.join(dir, name, 'cities.jsb'), encodeJsb(cities));
  fs.writeFileSync(path.join(dir, name, 'rural-sites.jsb'), encodeJsb(sites));
  console.log(`[${name}] ${cities.length} cities ${(t1 - t0).toFixed(0)} ms, ${sites.length} rural sites ${(t2 - t1).toFixed(0)} ms`);
}
if (failures > 0) {
  console.error(`${failures} city consistency failure(s)`);
  process.exitCode = 1;
}
