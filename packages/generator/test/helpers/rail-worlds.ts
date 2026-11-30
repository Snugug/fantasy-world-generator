import { computeWorldBounds, type Route, type WorldGenerationOverrides, type WorldState } from '@fantasy-maps/core';
import { rebuildTransportNetworks } from '../../src/index.js';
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

/** The six calibration worlds, the owner's world among them: each call gives a world of its own, read back from the worlds kept on disk once generated. */
export const RAIL_WORLDS: Readonly<Record<string, () => WorldState>> = Object.fromEntries(
  Object.entries(RAIL_BUILDERS).map(([name, build]) => [name, () => cachedWorld(name, build, RAIL_BUILDERS)]),
);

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

const base = new Map<string, WorldState>();
const variants = new Map<string, WorldState>();

/** A rail world at a given maturity and tunnel setting (a rebuild equals a fresh generation). */
export function railWorld(name: string, maturity = 0.5, tunnels = true): WorldState {
  const key = `${name}|${maturity}|${tunnels}`;
  let w = variants.get(key);
  if (w) return w;
  const baseOf = (): WorldState => {
    let b = base.get(name);
    if (!b) {
      b = RAIL_WORLDS[name]!();
      base.set(name, b);
    }
    return b;
  };
  if (maturity === 0.5 && tunnels) {
    w = baseOf();
  } else {
    w = cachedWorld(key, () => {
      const rebuilt = structuredClone(baseOf());
      rebuilt.meta.params.transportTech.railMaturity = maturity;
      rebuilt.meta.params.transportTech.railTunnels = tunnels;
      rebuildTransportNetworks(rebuilt, 'rail');
      return rebuilt;
    });
  }
  variants.set(key, w);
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
