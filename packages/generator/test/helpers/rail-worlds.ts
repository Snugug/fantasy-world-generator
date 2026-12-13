import {
  computeWorldBounds,
  getDefaultMapWidthKmForTemplate,
  type RealizedSettlementGeometry,
  type Route,
  type Settlement,
  type WorldGenerationOverrides,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, rebuildTransportNetworks, synthesizeSettlementGeometry } from '../../src/index.js';
import { CALIBRATION_BUILDERS, calibrationBuilderReady } from './golden-worlds.js';
import { cachedCityData, cachedWorld, hasCachedWorld } from './world-cache.js';

/**
 * The owner's world: the app's options for seed 2026, continents, at its automatic map width.
 * Those options are the generator's defaults spelt out, so it is the calibration world
 * `continents-2026` and is kept and tested once, under that name.
 */
export const OWNER_WORLD = 'continents-2026';

const OWNER_WORLD_WIDTH_KM = getDefaultMapWidthKmForTemplate('continents');

/** The app's options for the owner's world. */
export const OWNER_WORLD_OPTIONS = {
  worldSeed: 2026,
  template: 'continents',
  aspectPreset: '16:9',
  formatId: '16:9',
  orientation: 'landscape',
  rotationQuarterTurns: 0,
  mapWidthKm: OWNER_WORLD_WIDTH_KM,
  climateBand: 'temperate',
  temperatureOffsetC: 0,
  bounds: computeWorldBounds({ aspect: '16:9', mapWidthKm: OWNER_WORLD_WIDTH_KM, climateBand: 'temperate' }),
  targetCellCount: 32000,
  polityCount: 8,
  settlementCount: 'auto',
} as const satisfies WorldGenerationOverrides & { worldSeed: number };

/** How the six calibration worlds (the owner's world among them) are generated. */
const RAIL_BUILDERS: Readonly<Record<string, () => WorldState>> = CALIBRATION_BUILDERS;

/**
 * Worlds on which the rail planner comes to a remedy none of the calibration worlds needs (`barredLines`),
 * generated alongside the calibration worlds so `rail-plan.test.ts` never blocks at the tail of a run.
 */
export const REMEDY_BUILDERS: Readonly<Record<string, () => WorldState>> = {
  'pangea-2026': () => generateWorld({ worldSeed: 2026, template: 'pangea' }),
  'continents-2026-40-settlements': () => generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 40 }),
};

/** Worlds tested with tunnels switched off at mature railway age (`[1, false]`). */
export const NO_TUNNEL_WORLDS = [OWNER_WORLD, 'shattered-215935'] as const;

const variantKey = (name: string, maturity: number, tunnels: boolean): string => `${name}|${maturity}|${tunnels}`;
/** Builds a rail world at another maturity or tunnel setting from the kept default one (a rebuild equals a fresh generation). */
const variantBuilder = (name: string, maturity: number, tunnels: boolean) => (): WorldState => {
  const rebuilt = cachedWorld(name, RAIL_BUILDERS[name]!, ALL_SHARED_BUILDERS, keptBuilderReady);
  rebuilt.meta.params.transportTech.railMaturity = maturity;
  rebuilt.meta.params.transportTech.railTunnels = tunnels;
  rebuildTransportNetworks(rebuilt, 'rail');
  return rebuilt;
};
/**
 * Every shared rail world the test suite reads: a worker waiting on one world builds another ready
 * world from this set in parallel instead of idling.
 */
const ALL_SHARED_BUILDERS: Readonly<Record<string, () => WorldState>> = {
  ...RAIL_BUILDERS,
  ...REMEDY_BUILDERS,
  ...Object.fromEntries(NO_TUNNEL_WORLDS.map((name) => [variantKey(name, 1, false), variantBuilder(name, 1, false)])),
};

const keptBuilderReady = (key: string): boolean => {
  const bar = key.indexOf('|');
  if (bar < 0) return key in REMEDY_BUILDERS ? true : calibrationBuilderReady(key);
  const baseName = key.slice(0, bar);
  const baseBuild = RAIL_BUILDERS[baseName];
  return baseBuild !== undefined && hasCachedWorld(baseName, baseBuild);
};

/** The six calibration worlds, the owner's world among them: each call gives a world of its own, read back from the worlds kept on disk once generated. */
export const RAIL_WORLDS: Readonly<Record<string, () => WorldState>> = Object.fromEntries(
  Object.entries(RAIL_BUILDERS).map(([name, build]) => [name, () => cachedWorld(name, build, ALL_SHARED_BUILDERS, keptBuilderReady)]),
);

/**
 * A small world (about 3,000 cells, generated in under a second) that still has rail, airship and
 * teleportation routes: for claims about how the transport networks are built and rebuilt that hold
 * on any world, which need not pay for a full-size one.
 */
export const SMALL_RAIL_WORLD_OPTIONS = { worldSeed: 2026, targetCellCount: 3000, polityCount: 5, settlementCount: 40 } as const;

let small: WorldState | undefined;
/** The small rail world, read back from the worlds kept on disk once generated. Do not change it: work on a `structuredClone`. */
export function smallRailWorld(): WorldState {
  return (small ??= cachedWorld(`small-rail ${JSON.stringify(SMALL_RAIL_WORLD_OPTIONS)}`, () => generateWorld(SMALL_RAIL_WORLD_OPTIONS)));
}

const generated = new Map<string, WorldState>();

/**
 * One of RAIL_WORLDS generated in this run (once per worker), never read back from disk: for the
 * few tests that read what generation keeps beside a world (the road economy's result, the rail
 * feeder tonnes). Slower than `railWorld`; do not change the world it gives.
 */
export function generatedWorld(name: string): WorldState {
  let w = generated.get(name);
  if (!w) generated.set(name, (w = RAIL_BUILDERS[name]!()));
  return w;
}

const read = new Map<string, WorldState>();
const nameOfWorld = new WeakMap<WorldState, string>();

/** A rail world at a given maturity and tunnel setting, read once per worker. Do not change it: work on a `structuredClone`. */
export function railWorld(name: string, maturity = 0.5, tunnels = true): WorldState {
  const key = variantKey(name, maturity, tunnels);
  let w = read.get(key);
  if (!w) {
    w =
      maturity === 0.5 && tunnels
        ? name in REMEDY_BUILDERS
          ? cachedWorld(name, REMEDY_BUILDERS[name]!, ALL_SHARED_BUILDERS, keptBuilderReady)
          : RAIL_WORLDS[name]!()
        : cachedWorld(key, variantBuilder(name, maturity, tunnels), ALL_SHARED_BUILDERS, keptBuilderReady);
    read.set(key, w);
    nameOfWorld.set(w, key);
  }
  return w;
}

const geomByWorld = new WeakMap<WorldState, Map<number, RealizedSettlementGeometry>>();

/**
 * Synthesizes `s`'s street-level geometry once per shared `world` (and keeps each settlement's
 * geometry of `railWorld` worlds on disk individually across workers/files so `station-siting`
 * synthesizes only its ~25 depot towns and tile/landmark suites parallelize lock-free).
 * Do not mutate the returned geometry.
 */
export function sharedSettlementGeometry(world: WorldState, s: Settlement): RealizedSettlementGeometry {
  let map = geomByWorld.get(world);
  if (!map) geomByWorld.set(world, (map = new Map()));
  let g = map.get(s.id);
  if (g) return g;

  const worldKey = nameOfWorld.get(world);
  g = worldKey
    ? cachedCityData<RealizedSettlementGeometry>(`city-${worldKey}-${s.id}`, () => synthesizeSettlementGeometry(world, s))
    : synthesizeSettlementGeometry(world, s);
  map.set(s.id, g);
  return g;
}

/** Stations of each connected piece of the rail network. */
export function railPieces(rail: readonly Route[]): number[][] {
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let p = parent.get(x) ?? x;
    if (p !== x) {
      p = find(p);
      parent.set(x, p);
    }
    return p;
  };
  const ids = new Set<number>();
  for (const r of rail) {
    parent.set(find(r.fromSettlementId), find(r.toSettlementId));
    ids.add(r.fromSettlementId);
    ids.add(r.toSettlementId);
  }
  const pieces = new Map<number, number[]>();
  for (const id of [...ids].sort((a, b) => a - b)) {
    const root = find(id);
    (pieces.get(root) ?? pieces.set(root, []).get(root)!).push(id);
  }
  return [...pieces.values()];
}
