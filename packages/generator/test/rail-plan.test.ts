import { describe, expect, it } from 'vitest';
import { type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { RAILWAY_ENGINEERING_RULES, rebuildTransportNetworks } from '../src/index.js';
import { bulkExporterIds } from '../src/bulk-exporters.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import {
  junctionTrackDensity,
  linesStoppingShort,
  railOf,
  reachableWithoutReversing,
  roundaboutNeighbours,
  shortRings,
  throughRunningDetours,
  townsPassedBy,
} from './helpers/rail-geometry.js';
import { railStretchesSavingNoTime } from './helpers/transit.js';
import { buildRailEconomy } from '../src/rail-economics.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { RAIL_SHAPE_LIMITS } from './helpers/rail-shapes.js';
import { RAIL_WORLDS, railPieces, railWorld } from './helpers/rail-worlds.js';

/**
 * The mature railway is planned top-down and built in order (design §10, rail round 5): trunks
 * between capitals and the largest cities, calling at the towns they pass, then branches and
 * secondary lines; `railMaturity` shows how far down that list a world has built. Measured on the
 * six calibration worlds and the owner's world, at the default and in a mature railway age.
 */

const names = Object.keys(RAIL_WORLDS);
/** One network first, the default railway age (owner ruling 2026-11-19). */
const MATURITIES = [0.5];

/**
 * The spaghetti measure, fitted to labelled examples (rail round 5 fix 2, rail-shapes.test.ts): local
 * density with what a junction needs, the neighbour detour, the far-round detour and short rings.
 */
const L = RAIL_SHAPE_LIMITS;
/** A train runs straight on through a station within this (the drawn-line limit). */
const THROUGH_DEG = RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg;
/** Rail round 5 fix 1 (ruling D): a seat or town of 5,000 or more within 30 km of a line is a call. */
const PASS_BY_KM = 30;

/** Seats and towns a line may pass within 30 km of without calling because the grade forbids the call, by world, each with its reason. */
const PASS_BY_FORCED: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

describe('rail plan: no spaghetti', () => {
  it.each(names)('%s: within 80 km of any station there is at most 1.5 times the track its stations and its own tracks need', (name) => {
    for (const m of MATURITIES) expect(junctionTrackDensity(railWorld(name, m), L.densityKm, L.density), `maturity ${m}`).toEqual([]);
  }, 900_000);

  it.each(names)('%s: no ring of the rail network is shorter than 250 km of track', (name) => {
    for (const m of MATURITIES) expect(shortRings(railWorld(name, m), L.minRingKm), `maturity ${m}`).toEqual([]);
  }, 900_000);

  // Owner ruling 2026-11-19: the tips of two branches are near by road and far by rail, which is
  // normal (New Jersey's Ridgewood and Westwood); only stations a train links without reversing are
  // weighed, and a line may not stop short of another it points at.
  it.each(names)('%s: two stations under 150 km apart that a train links without reversing are no more than twice that apart along the run', (name) => {
    for (const m of MATURITIES) {
      expect(throughRunningDetours(railWorld(name, m), L.neighbourKm, L.neighbourDetour, THROUGH_DEG), `maturity ${m}`).toEqual([]);
    }
  }, 900_000);

  it.each(names)('%s: two stations under 220 km apart that a train links without reversing are no more than three times that apart along the run (no lattice, no U)', (name) => {
    for (const m of MATURITIES) {
      expect(throughRunningDetours(railWorld(name, m), L.farKm, L.farDetour, THROUGH_DEG), `maturity ${m}`).toEqual([]);
    }
  }, 900_000);

  it.each(names)('%s: no line stops short, ending pointed at a station under 220 km ahead that is three times that by rail', (name) => {
    for (const m of MATURITIES) {
      expect(linesStoppingShort(railWorld(name, m), L.farKm, L.farDetour, L.stopShortConeDeg), `maturity ${m}`).toEqual([]);
    }
  }, 900_000);
});

describe('rail plan: lines call at the towns they pass', () => {
  it.each(names)('%s: no line passes within 30 km of a seat or a town of 5,000 or more without calling there', (name) => {
    const forced = PASS_BY_FORCED[name] ?? {};
    for (const m of MATURITIES) {
      const passed = townsPassedBy(railWorld(name, m), PASS_BY_KM).filter((line) => !(line.split(' (')[0]! in forced));
      expect(passed, `maturity ${m}`).toEqual([]);
    }
  }, 900_000);
});

/** A stretch by its two stations and its cells, the same whichever way it is read. */
const stretchKey = (r: Route): string => {
  const cells = Array.from(r.cellPath);
  const forward = r.fromSettlementId < r.toSettlementId;
  return `${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}:${(forward ? cells : cells.reverse()).join(',')}`;
};

// Parked by owner ruling 2026-11-19 (one network first); not deleted.
describe('rail plan: maturity is a build order', () => {
  it.skip.each(names)('%s: the rail of a less mature railway age is part of the rail of a more mature one', (name) => {
    const ages = [0, 0.25, 0.5, 0.75, 1];
    for (let i = 0; i + 1 < ages.length; i++) {
      const lower = railOf(railWorld(name, ages[i]!)).map(stretchKey);
      const higher = new Set(railOf(railWorld(name, ages[i + 1]!)).map(stretchKey));
      expect(lower.filter((k) => !higher.has(k)), `maturity ${ages[i]} in ${ages[i + 1]}`).toEqual([]);
    }
  }, 900_000);
});

const isCapital = (s: Settlement): boolean => s.administrativeTier === 'capital';

describe('rail plan: capitals are on trunks', () => {
  it.each(names)('%s: from a capital on a network with another capital, a train reaches another capital without reversing', (name) => {
    for (const m of MATURITIES) {
      const w = railWorld(name, m);
      const byId = new Map(w.settlements.map((s) => [s.id, s]));
      const bad: string[] = [];
      for (const piece of railPieces(railOf(w))) {
        const caps = piece.filter((id) => isCapital(byId.get(id)!));
        if (caps.length < 2) continue;
        for (const id of caps) {
          const reach = reachableWithoutReversing(w, id, RAILWAY_ENGINEERING_RULES.maxRenderedVertexDeflectionDeg);
          if (!caps.some((o) => o !== id && reach.has(o))) bad.push(`${byId.get(id)!.name} (maturity ${m})`);
        }
      }
      expect(bad).toEqual([]);
    }
  }, 900_000);
});

function waterPorts(w: WorldState): Set<number> {
  const out = new Set<number>();
  for (const r of w.routes) {
    if (r.medium !== 'sea' && r.medium !== 'river') continue;
    out.add(r.fromSettlementId);
    out.add(r.toSettlementId);
  }
  return out;
}

describe('rail plan: no ping-pong lines', () => {
  it.each(names)('%s: no line of two stations stands alone unless it is a bulk exporter\'s line to the water of 50 km or less', (name) => {
    for (const m of MATURITIES) {
      const w = railWorld(name, m);
      const rail = railOf(w);
      const byId = new Map(w.settlements.map((s) => [s.id, s]));
      const exporters = bulkExporterIds(w, computeDryLandComponents(w));
      const ports = waterPorts(w);
      const bad: string[] = [];
      for (const piece of railPieces(rail)) {
        if (piece.length !== 2) continue;
        const [a, b] = piece as [number, number];
        const km = rail.filter((r) => piece.includes(r.fromSettlementId)).reduce((t, r) => t + r.lengthMeters / 1000, 0);
        const bulk = (exporters.has(a) && ports.has(b)) || (exporters.has(b) && ports.has(a));
        if (!bulk || km > 50) bad.push(`${byId.get(a)!.name} – ${byId.get(b)!.name}, ${Math.round(km)} km (maturity ${m})`);
      }
      expect(bad).toEqual([]);
    }
  }, 900_000);
});

describe('rail plan: roads answer the railway', () => {
  const cartKm = (x: WorldState): number =>
    x.routes.filter((r) => r.medium === 'land' && r.surface === 'unpaved-road').reduce((t, r) => t + r.lengthMeters / 1000, 0);
  const withoutRail = (w: WorldState): WorldState => {
    const off = structuredClone(w);
    off.meta.params.transportTech.rail = false;
    rebuildTransportNetworks(off, 'rail');
    return off;
  };

  it.each(Object.keys(CALIBRATION_WORLDS))('%s: cart road with rail is within a tenth of cart road without it', (name) => {
    for (const m of MATURITIES) {
      const w = railWorld(name, m);
      const off = cartKm(withoutRail(w));
      expect(Math.abs(cartKm(w) - off), `maturity ${m}`).toBeLessThanOrEqual(0.1 * off);
    }
  }, 900_000);

  it('somewhere across the calibration worlds a road out of a station town is made a cart road by the station', () => {
    let upgraded = 0;
    for (const name of Object.keys(CALIBRATION_WORLDS)) {
      const w = railWorld(name, 0.5);
      const off = withoutRail(w);
      const before = new Map(off.routes.filter((r) => r.medium === 'land').map((r) => [r.id, r.surface]));
      const stations = new Set(railOf(w).flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
      for (const r of w.routes) {
        if (r.medium !== 'land' || r.surface !== 'unpaved-road' || before.get(r.id) !== 'trail') continue;
        expect(stations.has(r.fromSettlementId) || stations.has(r.toSettlementId), `route ${r.id} on ${name}`).toBe(true);
        upgraded++;
      }
    }
    expect(upgraded).toBeGreaterThan(0);
  }, 900_000);

  // Owner ruling 2026-11-19: the paved roads start as those of the world without rail; where the
  // network rail earns is more than about half the paved road, more road is paved, not less rail laid.
  it.each(names)('%s: every road paved in the world without rail is paved with rail too', (name) => {
    const w = railWorld(name, 0.5);
    const paved = (x: WorldState): number[] =>
      x.routes.filter((r) => r.medium === 'land' && r.surface === 'paved-road').map((r) => r.id).sort((a, b) => a - b);
    const withRail = new Set(paved(w));
    expect(paved(withoutRail(w)).filter((id) => !withRail.has(id))).toEqual([]);
  }, 900_000);
});

describe('rail plan: rail is part of one transport system', () => {
  // Owner ruling 2026-11-19: rail is judged by travel time with the roads and the water, at the
  // default speeds (sea 9, river 6, trail 4, cart road 5, paved road 7, rail 60 km/h).
  it.each(names)('%s: every stretch of rail is on the fastest journey of two places that trade, and makes it faster than by road and water alone', (name) => {
    const w = railWorld(name, 0.5);
    const base = w.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river');
    const pairs = buildRailEconomy(w, base).pairs;
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    const idle = railStretchesSavingNoTime(w, pairs).map((r) => `${byId.get(r.fromSettlementId)!.name} – ${byId.get(r.toSettlementId)!.name}`);
    expect(idle).toEqual([]);
  }, 900_000);
});
