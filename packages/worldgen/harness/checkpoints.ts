/**
 * Writes the TypeScript reference generator's world state at every stage boundary as JSB files,
 * the inputs and expected outputs of each stage of the Rust port.
 *
 *   node checkpoints.mjs <outDir> [worldName ...]
 *
 * For each world it writes `<outDir>/<world>/<checkpoint>.jsb` (see CHECKPOINTS) plus `params.jsb`.
 * It also checks, for each stage, that running it on a *decoded copy* of its input gives the same
 * state as running it in-process: the Rust port starts every stage from a decoded state, so any
 * hidden in-process cache that changed results would make the checkpoints unreachable.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createEmptyWorldCells, createWorldMeta, type WorldState } from '@fantasy-maps/core';
import { buildMesh } from '../../generator/src/mesh.js';
import { cloneBuiltInNamebases } from '../../generator/src/namebases.js';
import { generateTopology } from '../../generator/src/topology.js';
import { generateClimateAndHydrology } from '../../generator/src/hydrology.js';
import { generateBiomes } from '../../generator/src/biomes.js';
import { generateSettlementsAndPolities } from '../../generator/src/polities.js';
import { generateRoutes } from '../../generator/src/routes.js';
import { generateCulturesSpread } from '../../generator/src/cultures.js';
import { generateReligions } from '../../generator/src/religions.js';
import { generateLanguagesSpread } from '../../generator/src/languages.js';
import { synthesizeSettlementOntologies, completeTransportNetworks } from '../../generator/src/settlement-ontology.js';
import { generateRuralEconomy } from '../../generator/src/rural-economy.js';
import { generateWorld } from '../../generator/src/world/remap-world-geometry.js';
import { recomputeWorldClimate, rescaleWorldState, rotateWorldState } from '../../generator/src/world/recompute-world-climate.js';
import { decodeJsb, encodeJsb } from '../src/jsb.js';
import { compareValues, formatCompare } from './compare.js';
import { WORLDS, type WorldSpec } from './worlds.js';

/** A stage of the pipeline: its name and what it does to the state. */
interface Step {
  name: string;
  run: (s: WorldState) => void;
}

/** The pipeline of `generateWorld`, split at every boundary the port is checked at. */
const STEPS: Step[] = [
  { name: 'topology', run: generateTopology },
  { name: 'climate-hydrology', run: generateClimateAndHydrology },
  { name: 'biomes', run: generateBiomes },
  { name: 'settlements-polities', run: generateSettlementsAndPolities },
  // generateRoutesAndEconomies(state, { transport: false }), step by step:
  { name: 'routes', run: (s) => generateRoutes(s, { transport: false }) },
  { name: 'cultures-spread', run: generateCulturesSpread },
  { name: 'religions', run: generateReligions },
  { name: 'languages-spread', run: generateLanguagesSpread },
  { name: 'settlement-ontologies', run: synthesizeSettlementOntologies },
  { name: 'rural-economy', run: generateRuralEconomy },
  // The world is now `generateWorld(..., { stopBeforeTransport: true })`.
  { name: 'transport', run: completeTransportNetworks },
];

const clone = (s: WorldState): WorldState => decodeJsb(encodeJsb(s)) as WorldState;

function initialState(spec: WorldSpec): WorldState {
  const { worldSeed, ...overrides } = spec.params;
  const meta = createWorldMeta(worldSeed, overrides);
  const mesh = buildMesh(meta);
  return {
    meta,
    mesh,
    cells: createEmptyWorldCells(mesh.cellCount),
    waterbodies: [],
    landmassPolygons: [],
    rivers: [],
    architecturalSpheres: [],
    tectonicPlates: [],
    tectonicBoundaries: [],
    volcanoes: [],
    cultures: [],
    languages: [],
    religions: [],
    namebases: cloneBuiltInNamebases(),
    polities: [],
    provinces: [],
    municipalities: [],
    settlements: [],
    routes: [],
    ruralSites: [],
  };
}

function write(dir: string, name: string, value: unknown): void {
  fs.writeFileSync(path.join(dir, `${name}.jsb`), encodeJsb(value));
}

function main(): void {
  const [outDir, ...names] = process.argv.slice(2);
  if (!outDir) throw new Error('usage: checkpoints <outDir> [world ...]');
  const specs = names.length > 0 ? names.map((n) => {
    const w = WORLDS.find((x) => x.name === n);
    if (!w) throw new Error(`unknown world ${n}; known: ${WORLDS.map((x) => x.name).join(', ')}`);
    return w;
  }) : WORLDS.filter((w) => w.base === undefined);
  let failures = 0;
  for (const spec of specs) {
    const dir = path.join(outDir, spec.name);
    fs.mkdirSync(dir, { recursive: true });
    write(dir, 'params', spec.params);
    const t0 = performance.now();
    const state = initialState(spec);
    write(dir, 'mesh', state);
    for (const step of STEPS) {
      const input = clone(state);
      const ts = performance.now();
      step.run(state);
      const ms = performance.now() - ts;
      write(dir, step.name, state);
      // Hidden-state check: the same step on a decoded copy of its input.
      step.run(input);
      const r = compareValues(state, input, 10);
      if (!r.equal) {
        failures++;
        console.error(`[${spec.name}] ${step.name}: decoded-input run differs from in-process run\n${formatCompare(r)}`);
      }
      console.log(`[${spec.name}] ${step.name} ${ms.toFixed(0)} ms`);
    }
    // The staged world must be the one-go world.
    const oneGo = generateWorld(spec.params);
    const r = compareValues(oneGo, state, 10);
    if (!r.equal) {
      failures++;
      console.error(`[${spec.name}] staged world differs from generateWorld\n${formatCompare(r)}`);
    }
    // World operations on the finished world.
    for (const op of WORLDS.filter((w) => w.base === spec.name)) {
      const s = clone(state);
      op.op!(s);
      write(dir, `op-${op.name}`, s);
    }
    console.log(`[${spec.name}] done in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
  if (failures > 0) {
    console.error(`${failures} checkpoint consistency failure(s)`);
    process.exitCode = 1;
  }
}

export const WORLD_OPS = { rescaleWorldState, recomputeWorldClimate, rotateWorldState };

main();
