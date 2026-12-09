import {
  computeWorldBounds,
  type RealizedSettlementGeometry,
  type Route,
  type Settlement,
  type WorldGenerationOverrides,
  type WorldState,
} from '@fantasy-maps/core';
import { generateWorld, synthesizeSettlementGeometry } from '../../src/index.js';
import { CALIBRATION_BUILDERS, calibrationBuilderReady } from './golden-worlds.js';
import { cachedCityData, cachedWorld } from './world-cache.js';

export const OWNER_WORLD = 'continents-2026';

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

const RAIL_BUILDERS: Readonly<Record<string, () => WorldState>> = CALIBRATION_BUILDERS;

export const REMEDY_BUILDERS: Readonly<Record<string, () => WorldState>> = {
  'pangea-2026': () => generateWorld({ worldSeed: 2026, template: 'pangea' }),
  'continents-2026-40-settlements': () =>
    generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 40 }),
};

const ALL_SHARED_BUILDERS: Readonly<Record<string, () => WorldState>> = {
  ...RAIL_BUILDERS,
  ...REMEDY_BUILDERS,
};

const keptBuilderReady = (key: string): boolean =>
  key in REMEDY_BUILDERS ? true : calibrationBuilderReady(key);

export const RAIL_WORLDS: Readonly<Record<string, () => WorldState>> = Object.fromEntries(
  Object.entries(RAIL_BUILDERS).map(([name, build]) => [
    name,
    () => cachedWorld(name, build, ALL_SHARED_BUILDERS, keptBuilderReady),
  ]),
);

const read = new Map<string, WorldState>();
const nameOfWorld = new WeakMap<WorldState, string>();

const variantKey = (name: string, maturity: number, tunnels: boolean): string => `${name}|${maturity}|${tunnels}`;

const variantBuilder = (name: string, maturity: number, tunnels: boolean) => (): WorldState => {
  const base = RAIL_BUILDERS[name]!();
  const params = base.meta.params;
  return generateWorld({
    worldSeed: base.meta.worldSeed,
    template: params.template,
    aspectPreset: params.aspectPreset,
    formatId: params.formatId,
    orientation: params.orientation,
    rotationQuarterTurns: params.rotationQuarterTurns,
    mapWidthKm: params.mapWidthKm,
    climateBand: params.climateBand,
    temperatureOffsetC: params.temperatureOffsetC,
    polityCount: params.polityCount,
    settlementCount: params.settlementCount,
    transportTech: { railMaturity: maturity, railTunnels: tunnels },
  });
};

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

export function sharedSettlementGeometry(world: WorldState, s: Settlement): RealizedSettlementGeometry {
  let map = geomByWorld.get(world);
  if (!map) geomByWorld.set(world, (map = new Map()));
  let g = map.get(s.id);
  if (g) return g;

  const worldKey = nameOfWorld.get(world);
  g = worldKey
    ? cachedCityData<RealizedSettlementGeometry>(`city-${worldKey}-${s.id}`, () =>
        synthesizeSettlementGeometry(world, s),
      )
    : synthesizeSettlementGeometry(world, s);
  map.set(s.id, g);
  return g;
}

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
