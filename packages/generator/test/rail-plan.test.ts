import { describe, expect, it } from 'vitest';
import { type Route, type WorldState } from '@fantasy-maps/core';
import { generateWorld, RAILWAY_ENGINEERING_RULES, rebuildTransportNetworks } from '../src/index.js';
import { upgradeStationFeeders } from '../src/transport-networks.js';
import { bulkExporterIds } from '../src/bulk-exporters.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import {
  junctionTrackDensity,
  linesStoppingShort,
  railOf,
  shortRings,
  throughRunningDetours,
  townsPassedBy,
} from './helpers/rail-geometry.js';
import { railStretchesSavingNoTime } from './helpers/transit.js';
import { buildRailEconomy } from '../src/rail-economics.js';
import { railPlanReportFor } from '../src/rail.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { RAIL_SHAPE_LIMITS } from './helpers/rail-shapes.js';
import { generatedWorld, RAIL_WORLDS, railPieces, railWorld } from './helpers/rail-worlds.js';
import { ownerApproved } from './helpers/owner-approved.js';
import { cachedWorld } from './helpers/world-cache.js';

/**
 * The mature railway is planned top-down and built in order (design §10, rail round 5): trunks
 * between capitals and the largest cities, calling at the towns they pass, then branches and
 * secondary lines; `railMaturity` shows how far down that list a world has built. Measured on the
 * six calibration worlds and the owner's world, at the default and in a mature railway age.
 */

const names = Object.keys(RAIL_WORLDS);

/**
 * Worlds on which the planner comes to a remedy none of the calibration worlds needs (its plan
 * report names them, `barredLines`): each is held to the rule its remedy is there for.
 */
const REMEDY_WORLDS: Readonly<Record<string, () => WorldState>> = {
  // A branch moved off a station that then stopped short: the move is barred and rail planned again.
  'pangea-2026': () => generateWorld({ worldSeed: 2026, template: 'pangea' }),
  // A seat's second-pass line with a stretch on no faster journey: barred from the station beyond it.
  'continents-2026-40-settlements': () => generateWorld({ worldSeed: 2026, template: 'continents', settlementCount: 40 }),
};
/** A calibration world at the default railway age, or one of REMEDY_WORLDS. */
const planned = (name: string): WorldState => (name in REMEDY_WORLDS ? cachedWorld(name, REMEDY_WORLDS[name]!) : railWorld(name, 0.5));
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

/**
 * Stretches of home lines (a seat joined to its capital at home, owner 2026-11-23: Yanovgorskol,
 * Wutuo): a seat's way home is not held to the track-crowding limit.
 */
function homeLineOf(w: WorldState): (r: Route) => boolean {
  // A seat's line laid in the major places' second pass (`late`) is held as a home line is.
  const home = lineStretchesOf(w, 'home');
  const late = lineStretchesOf(w, 'late');
  // A join of bordering capitals laid on a later try is held as a seat's late line (rail.ts
  // homeLinesFarRound: its track is not held to the crowding limit either).
  const joins = new Set<string>();
  for (const j of railPlanReportFor(w)?.relaxedJoins ?? []) {
    for (let k = 1; k < j.stationIds.length; k++) joins.add(`${Math.min(j.stationIds[k - 1]!, j.stationIds[k]!)}:${Math.max(j.stationIds[k - 1]!, j.stationIds[k]!)}`);
  }
  return (r) => home(r) || late(r) || joins.has(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
}

/** Whether a stretch is on a planned line of `kind`. */
function lineStretchesOf(w: WorldState, kind: string): (r: Route) => boolean {
  const pairs = new Set<string>();
  for (const l of railPlanReportFor(w)?.lines ?? []) {
    if (l.kind !== kind) continue;
    for (let k = 1; k < l.stationIds.length; k++) pairs.add(`${Math.min(l.stationIds[k - 1]!, l.stationIds[k]!)}:${Math.max(l.stationIds[k - 1]!, l.stationIds[k]!)}`);
  }
  return (r) => pairs.has(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
}

describe('rail plan: no spaghetti', () => {
  it.each(names)('%s: within 80 km of any station there is at most 1.5 times the track its stations and its own tracks need', (name) => {
    for (const m of MATURITIES) {
      const w = railWorld(name, m);
      expect(junctionTrackDensity(w, L.densityKm, L.density, undefined, homeLineOf(w)), `maturity ${m}`).toEqual([]);
    }
  }, 900_000);

  it.each(names)('%s: no ring of the rail network is shorter than 250 km of track', (name) => {
    for (const m of MATURITIES) expect(shortRings(railWorld(name, m), L.minRingKm), `maturity ${m}`).toEqual([]);
  }, 900_000);

  // Owner ruling 2026-11-19: the tips of two branches are near by road and far by rail, which is
  // normal (New Jersey's Ridgewood and Westwood); only stations a train links without reversing are
  // weighed, and a line may not stop short of another it points at.
  it.each(names)('%s: two stations under 150 km apart that a train links without reversing are no more than twice that apart along the run', (name) => {
    for (const m of MATURITIES) {
      const { left, stale } = ownerApproved(name, 'neighbourDetour', throughRunningDetours(railWorld(name, m), L.neighbourKm, L.neighbourDetour, THROUGH_DEG));
      expect(left, `maturity ${m}`).toEqual([]);
      expect(stale, `maturity ${m}: approved, no longer found`).toEqual([]);
    }
  }, 900_000);

  it.each(names)('%s: two stations under 220 km apart that a train links without reversing are no more than three times that apart along the run (no lattice, no U)', (name) => {
    for (const m of MATURITIES) {
      expect(throughRunningDetours(railWorld(name, m), L.farKm, L.farDetour, THROUGH_DEG), `maturity ${m}`).toEqual([]);
    }
  }, 900_000);

  // Seed 2026 at 6,000 cells: a world on which the planner comes to its last remedy for this rule,
  // taking out every main and bulk line through a minor station where two of them each carried a
  // far-round pair (rail.ts, "ring detour fallback"). None of the calibration worlds needs it.
  //
  // KNOWN FAULT (found 2026-11-30, not yet ruled on by the owner; TODO.md, rail open items): the rule
  // does not hold on this world. Yingdunmin ~ Chaoxianch are 208 km apart and 1,478 km apart by
  // rail. Marked as failing, not left out: when the planner is put right this test goes red and the
  // mark comes off. Do not change the limit to make it pass.
  it.fails('a world that needs the planner\'s ring-detour remedy has no two stations under 220 km apart more than three times that apart along the run', () => {
    const w = cachedWorld('ring-detour 2026 at 6000 cells', () => generateWorld({ worldSeed: 2026, targetCellCount: 6000 }));
    expect(railOf(w).length).toBeGreaterThan(0);
    expect(throughRunningDetours(w, L.farKm, L.farDetour, THROUGH_DEG)).toEqual([]);
  }, 900_000);

  it.each([...names, 'pangea-2026'])('%s: no line stops short, ending pointed at a station under 220 km ahead that is three times that by rail', (name) => {
    for (const m of MATURITIES) {
      const { left, stale } = ownerApproved(name, 'stopsShort', linesStoppingShort(planned(name), L.farKm, L.farDetour, L.stopShortConeDeg));
      expect(left, `maturity ${m}`).toEqual([]);
      expect(stale, `maturity ${m}: approved, no longer found`).toEqual([]);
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
        const km = rail.filter((r) => piece.includes(r.fromSettlementId)).reduce((t, r) => t + (r.lengthMeters ?? 0) / 1000, 0);
        const bulk = (exporters.has(a) && ports.has(b)) || (exporters.has(b) && ports.has(a));
        if (!bulk || km > 50) bad.push(`${byId.get(a)!.name} – ${byId.get(b)!.name}, ${Math.round(km)} km (maturity ${m})`);
      }
      expect(bad).toEqual([]);
    }
  }, 900_000);
});

describe('rail plan: roads answer the railway', () => {
  const railOff = new Map<string, WorldState>();
  /** The world `name` with rail switched off and its networks rebuilt; made once and only read. */
  const withoutRail = (name: string): WorldState => {
    let off = railOff.get(name);
    if (!off) {
      off = structuredClone(railWorld(name, 0.5));
      off.meta.params.transportTech.rail = false;
      rebuildTransportNetworks(off, 'rail');
      railOff.set(name, off);
    }
    return off;
  };

  it('a station makes cart roads of trails out of its town, and of no other trail (archipelago-7)', () => {
    const name = 'archipelago-7';
    // Generated in this run: the station rule reads the feeder tonnes, which a world read back from disk has not got.
    const w = generatedWorld(name);
    const off = withoutRail(name);
    const stations = new Set(railOf(w).flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
    // The station rule on its own (transport-networks.ts upgradeStationFeeders), over the roads as
    // they are without rail and the rail laid: where more road is then paved for rail's share, a
    // road it made a cart road may be paved since, so the built world cannot tell them apart.
    const routes = [...structuredClone(off.routes.filter((r) => r.medium !== 'rail')), ...railOf(w)];
    upgradeStationFeeders(w, routes);
    const upgraded = routes.filter((r) => r.medium === 'land' && r.surfaceBeforeRail === 'trail' && r.surface === 'unpaved-road');
    expect(upgraded.length).toBeGreaterThan(0);
    expect(upgraded.filter((r) => !stations.has(r.fromSettlementId) && !stations.has(r.toSettlementId)).map((r) => r.id)).toEqual([]);
  }, 900_000);

  // Owner ruling 2026-11-19: the paved roads start as those of the world without rail; where the
  // network rail earns is more than about half the paved road, more road is paved, not less rail laid.
  it.each(names)('%s: every road paved in the world without rail is paved with rail too', (name) => {
    const w = railWorld(name, 0.5);
    const paved = (x: WorldState): number[] =>
      x.routes.filter((r) => r.medium === 'land' && r.surface === 'paved-road').map((r) => r.id).sort((a, b) => a - b);
    const withRail = new Set(paved(w));
    expect(paved(withoutRail(name)).filter((id) => !withRail.has(id))).toEqual([]);
  }, 900_000);
});

describe('rail plan: rail is part of one transport system', () => {
  // Owner ruling 2026-11-19: rail is judged by travel time with the roads and the water, at the
  // default speeds (sea 9, river 6, trail 4, cart road 5, paved road 7, rail 60 km/h).
  it.each([...names, 'continents-2026-40-settlements'])('%s: every stretch of rail is on the fastest journey of two places that trade, and makes it faster than by road and water alone', (name) => {
    const w = planned(name);
    const base = w.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river');
    const pairs = buildRailEconomy(w, base).pairs;
    const byId = new Map(w.settlements.map((s) => [s.id, s]));
    // A line joining bordering capitals is laid whatever the trade (research rec. 10; owner ruling
    // 2026-11-19, capitals first): its stretches need carry no fastest journey.
    const link = lineStretchesOf(w, 'link');
    const idle = railStretchesSavingNoTime(w, pairs)
      .filter((r) => !link(r))
      .map((r) => `${byId.get(r.fromSettlementId)!.name} – ${byId.get(r.toSettlementId)!.name}`);
    expect(idle).toEqual([]);
  }, 900_000);
});
