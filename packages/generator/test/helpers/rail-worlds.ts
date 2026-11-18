import { computeWorldBounds, type Route, type WorldState } from '@fantasy-maps/core';
import { generateWorld, rebuildTransportNetworks } from '../../src/index.js';
import { CALIBRATION_WORLDS } from './golden-worlds.js';

/** The owner's world: the app's options for seed 2026, continents, 3,200 km wide. */
export const OWNER_WORLD = 'owner-continents-2026-3200km';

/** The six calibration worlds and the owner's world. */
export const RAIL_WORLDS: Readonly<Record<string, () => WorldState>> = {
  ...CALIBRATION_WORLDS,
  [OWNER_WORLD]: () =>
    generateWorld({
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
    }),
};

const base = new Map<string, WorldState>();
const variants = new Map<string, WorldState>();

/** A rail world at a given maturity and tunnel setting (a rebuild equals a fresh generation). */
export function railWorld(name: string, maturity = 0.5, tunnels = true): WorldState {
  const key = `${name}|${maturity}|${tunnels}`;
  let w = variants.get(key);
  if (w) return w;
  let b = base.get(name);
  if (!b) {
    b = RAIL_WORLDS[name]!();
    base.set(name, b);
  }
  if (maturity === 0.5 && tunnels) {
    w = b;
  } else {
    w = structuredClone(b);
    w.meta.params.transportTech.railMaturity = maturity;
    w.meta.params.transportTech.railTunnels = tunnels;
    rebuildTransportNetworks(w, 'rail');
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
