/**
 * The shipped-path check: builds a world exactly as the app's world worker does (studio settings →
 * request params → `WorldStages.build(..., { stageTransport: true })` → `completeTransportNetworks`
 * on the transport worker), once with the TypeScript generator and once with the WASM package
 * (`src/index.ts`, the module the app imports), and compares the worlds. Then it synthesizes every
 * settlement's and rural site's geometry both ways, through the same calls the tile and world
 * workers make, and compares each.
 *
 *   node app-path.mjs <seed> [settingsJson] [--no-geometry] [--dump <world.jsb>]
 *
 * `settingsJson` overrides the studio's default settings (e.g. '{"mapWidthKm":6000}').
 * Exits non-zero on any difference or error.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeWorldBounds,
  DEFAULT_TARGET_CELL_COUNT,
  DEFAULT_TRANSPORT_TECH,
  DEFAULT_WORLD_TONE,
  getDefaultMapWidthKmForTemplate,
  resolveAspectId,
  type LandmassTemplate,
  type WorldState,
} from '@fantasy-maps/core';
import { WorldStages, type StageGenerateParams } from '../../generator/src/world-stages.js';
import { generateWorld as tsGenerateWorld } from '../../generator/src/world/remap-world-geometry.js';
import {
  recomputeWorldClimate as tsRecomputeWorldClimate,
  rescaleWorldState as tsRescaleWorldState,
} from '../../generator/src/world/recompute-world-climate.js';
import { completeTransportNetworks as tsCompleteTransportNetworks } from '../../generator/src/settlement-ontology.js';
import { synthesizeSettlementGeometry as tsCity } from '../../generator/src/city/synthesize-city.js';
import { synthesizeRuralSiteGeometry as tsRural } from '../../generator/src/rural-site-geometry/synthesize-rural-site-geometry.js';
import * as wg from '../src/index.js';
import { encodeJsb } from '../src/jsb.js';
import { compareValues, formatCompare } from './compare.js';

const args = process.argv.slice(2);
const seed = Number(args[0]);
if (!Number.isFinite(seed)) throw new Error('usage: app-path <seed> [settingsJson] [--no-geometry]');
const overrides = args[1] && !args[1].startsWith('--') ? (JSON.parse(args[1]) as Record<string, unknown>) : {};
const geometry = !args.includes('--no-geometry');
const dumpAt = args.indexOf('--dump');
const dump = dumpAt >= 0 ? args[dumpAt + 1] : undefined;

// The studio's defaults (packages/app/src/lib/persistence/slices/world-settings.ts).
const template = (overrides.template ?? 'continents') as LandmassTemplate;
const s = {
  seed,
  template,
  formatId: '16:9',
  orientation: 'landscape',
  rotationQuarterTurns: 0,
  mapWidthKm: getDefaultMapWidthKmForTemplate(template),
  climateBand: 'temperate',
  temperatureOffsetC: 0,
  targetCellCount: DEFAULT_TARGET_CELL_COUNT,
  polityCount: 8,
  settlementCount: 'auto',
  transportTech: { ...DEFAULT_TRANSPORT_TECH },
  worldTone: DEFAULT_WORLD_TONE,
  ...overrides,
} as const;
// The request params (packages/app/src/lib/persistence/recipe.ts `requestFor`).
const aspectPreset = resolveAspectId(s.formatId as never, s.orientation as never);
const params = {
  template: s.template,
  aspectPreset,
  formatId: s.formatId,
  orientation: s.orientation,
  rotationQuarterTurns: s.rotationQuarterTurns,
  mapWidthKm: s.mapWidthKm,
  climateBand: s.climateBand,
  temperatureOffsetC: s.temperatureOffsetC,
  bounds: computeWorldBounds({ aspect: aspectPreset, mapWidthKm: s.mapWidthKm, climateBand: s.climateBand as never }),
  targetCellCount: s.targetCellCount,
  polityCount: s.polityCount,
  settlementCount: s.settlementCount,
  transportTech: { ...s.transportTech },
  worldTone: s.worldTone,
} as unknown as StageGenerateParams;

function build(
  generate: (o: never, h?: { stopBeforeTransport?: boolean }) => WorldState,
  rescale: (st: WorldState, km: number) => unknown,
  climate: (st: WorldState, o: never) => unknown,
  complete: (st: WorldState) => void,
): { state: WorldState; ms: number } {
  const t0 = performance.now();
  const stages = new WorldStages({
    generate: (sd, p, o) => generate({ worldSeed: sd, ...p } as never, o),
    rescale: (st, km) => void rescale(st, km),
    climate: (st, o) => void climate(st, o as never),
    clone: (st) => structuredClone(st),
  });
  const { state, unfinished } = stages.build(seed, params, { stageTransport: true });
  // The transport worker receives a structured clone.
  const shipped = unfinished ? structuredClone(state) : state;
  if (unfinished) complete(shipped);
  return { state: shipped, ms: performance.now() - t0 };
}

const here = path.dirname(fileURLToPath(import.meta.url));
await wg.initWorldgen(fs.readFileSync(path.join(here, '../../wasm/fmg_wasm_bg.wasm')));
// Against the TS: the deliberate fixes off (`--fixes` keeps them, for the shipped world in --dump).
wg.setTsCompat(!args.includes('--fixes'));

let failures = 0;
const ts = build(tsGenerateWorld as never, tsRescaleWorldState, tsRecomputeWorldClimate as never, tsCompleteTransportNetworks);
const wa = build(wg.generateWorld as never, wg.rescaleWorldState, wg.recomputeWorldClimate as never, wg.completeTransportNetworks);
if (dump) fs.writeFileSync(dump, encodeJsb(wa.state));
const worldCmp = compareValues(ts.state, wa.state, 10);
console.log(`world seed ${seed}: ${worldCmp.equal && worldCmp.orderDiffCount === 0 ? 'EQUAL' : 'DIFFERENT'} (ts ${ts.ms.toFixed(0)} ms, wasm ${wa.ms.toFixed(0)} ms)`);
if (!(worldCmp.equal && worldCmp.orderDiffCount === 0)) {
  console.log(formatCompare(worldCmp));
  failures += 1;
}

if (geometry) {
  // Geometry from the TS world for both: a world difference is reported above, not counted twice.
  const kinds = [
    { name: 'settlement', items: ts.state.settlements, tsFn: (i: number) => tsCity(ts.state, ts.state.settlements[i]!), waFn: (i: number) => wg.synthesizeSettlementGeometry(ts.state, ts.state.settlements[i]!) },
    { name: 'rural site', items: ts.state.ruralSites ?? [], tsFn: (i: number) => tsRural(ts.state, ts.state.ruralSites![i]!), waFn: (i: number) => wg.synthesizeRuralSiteGeometry(ts.state, ts.state.ruralSites![i]!) },
  ];
  for (const k of kinds) {
    let bad = 0;
    let tsMs = 0;
    let waMs = 0;
    for (let i = 0; i < k.items.length; i++) {
      const id = (k.items[i] as { id: number }).id;
      let t0 = performance.now();
      const expected = k.tsFn(i);
      tsMs += performance.now() - t0;
      let actual: unknown;
      try {
        t0 = performance.now();
        actual = k.waFn(i);
        waMs += performance.now() - t0;
      } catch (err) {
        if (bad++ < 5) console.log(`  ${k.name} ${id}: WASM error: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      const c = compareValues(expected, actual, 5);
      if (!(c.equal && c.orderDiffCount === 0)) {
        if (bad++ < 5) console.log(`  ${k.name} ${id}: DIFFERENT\n${formatCompare(c)}`);
      }
    }
    console.log(`${k.name}s: ${k.items.length - bad} / ${k.items.length} equal (ts ${tsMs.toFixed(0)} ms, wasm ${waMs.toFixed(0)} ms)`);
    if (bad > 0) failures += 1;
  }
}
process.exit(failures === 0 ? 0 : 1);
