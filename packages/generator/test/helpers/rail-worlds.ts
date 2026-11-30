import { computeWorldBounds, type Route, type WorldGenerationOverrides, type WorldState } from '@fantasy-maps/core';
import { generateWorld, rebuildTransportNetworks } from '../../src/index.js';
import { CALIBRATION_BUILDERS } from './golden-worlds.js';
import { cachedWorld } from './world-cache.js';

/**
 * The owner's world: the app's options for seed 2026, continents, 3,200 km wide. Those options are
 * the generator's defaults spelt out, so it is the calibration world `continents-2026` and is kept
 * and tested once, under that name (world-generation.test.ts holds that the two are one world).
 */
export const OWNER_WORLD = 'continents-2026';

/** The app's options for the owner's world. */
export const OWNER_WORLD_OPTIONS = {
  worldSeed: 2026,
  template: 'continents',
  aspectPreset: '16:9',
  formatId: '16:9',
  orientation: 'landscape',
  rotationQuarterTurns: 0,
  mapWidthKm: 3200,
  climateBand: 'temperate',
  temperatureOffsetC: 0,
  bounds: computeWorldBounds({ aspect: '16:9', mapWidthKm: 3200, climateBand: 'temperate' }),
  targetCellCount: 32000,
  polityCount: 8,
  settlementCount: 'auto',
} as const satisfies WorldGenerationOverrides & { worldSeed: number };

/** How the six calibration worlds (the owner's world among them) are generated. */
const RAIL_BUILDERS: Readonly<Record<string, () => WorldState>> = CALIBRATION_BUILDERS;

/** The railway ages and tunnel settings, other than the default, that tests read the rail worlds at: [maturity, tunnels]. */
const KEPT_VARIANTS: ReadonlyArray<readonly [number, boolean]> = [
  [1, true],
  [1, false],
];
const variantKey = (name: string, maturity: number, tunnels: boolean): string => `${name}|${maturity}|${tunnels}`;
/** Builds a rail world at another maturity or tunnel setting from the kept default one (a rebuild equals a fresh generation). */
const variantBuilder = (name: string, maturity: number, tunnels: boolean) => (): WorldState => {
  const rebuilt = RAIL_WORLDS[name]!();
  rebuilt.meta.params.transportTech.railMaturity = maturity;
  rebuilt.meta.params.transportTech.railTunnels = tunnels;
  rebuildTransportNetworks(rebuilt, 'rail');
  return rebuilt;
};
/**
 * Every rail world the tests read, the default ones first: a test file waiting for a world another
 * file is generating generates one of these meanwhile, so a run with nothing kept builds them on
 * all cores, not one after another.
 */
const KEPT_BUILDERS: Readonly<Record<string, () => WorldState>> = {
  ...RAIL_BUILDERS,
  ...Object.fromEntries(
    KEPT_VARIANTS.flatMap(([maturity, tunnels]) =>
      Object.keys(RAIL_BUILDERS).map((name) => [variantKey(name, maturity, tunnels), variantBuilder(name, maturity, tunnels)]),
    ),
  ),
};

/** The six calibration worlds, the owner's world among them: each call gives a world of its own, read back from the worlds kept on disk once generated. */
export const RAIL_WORLDS: Readonly<Record<string, () => WorldState>> = Object.fromEntries(
  Object.entries(RAIL_BUILDERS).map(([name, build]) => [name, () => cachedWorld(name, build, KEPT_BUILDERS)]),
);

/**
 * A small world (about 3,000 cells, generated in a few seconds) that still has rail, airship and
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
 * One of RAIL_WORLDS generated in this run (once per test file), never read back from disk: for the
 * few tests that read what generation keeps beside a world (the road economy's result, the rail
 * feeder tonnes). Slower than `railWorld`; do not change the world it gives.
 */
export function generatedWorld(name: string): WorldState {
  let w = generated.get(name);
  if (!w) generated.set(name, (w = RAIL_BUILDERS[name]!()));
  return w;
}

const read = new Map<string, WorldState>();

/** A rail world at a given maturity and tunnel setting, read once per test file. Do not change it: work on a `structuredClone`. */
export function railWorld(name: string, maturity = 0.5, tunnels = true): WorldState {
  const key = variantKey(name, maturity, tunnels);
  let w = read.get(key);
  if (!w) {
    w = maturity === 0.5 && tunnels ? RAIL_WORLDS[name]!() : cachedWorld(key, variantBuilder(name, maturity, tunnels), KEPT_BUILDERS);
    read.set(key, w);
  }
  return w;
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
