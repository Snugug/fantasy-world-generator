import { describe, expect, it } from 'vitest';
import { haversineMeters, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { RAILWAY_ENGINEERING_RULES, rebuildTransportNetworks, railPlanReportFor } from '../src/index.js';
import { bulkExporterIds } from '../src/bulk-exporters.js';
import { roadComponents } from '../src/land-routes.js';
import {
  lineScore,
  pavedKmByPolityLand,
  RAIL_ECONOMICS,
  railJourneyCost,
  railShare,
  terrainCostFactor,
  tunnelCapMeters,
  tunnelCostFactor,
  tunnelMetersOfStep,
} from '../src/rail-economics.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import { STATION_FEEDER_METERS } from '../src/transport-networks.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { railOf, tracksByStation } from './helpers/rail-geometry.js';

/**
 * How much rail a world has, which lines, tunnels and the roads to stations (design §10, rail
 * round 3). Expected values come from the rules: rail is capped against paved road by
 * `railMaturity`; a line that ends somewhere ends at a place that is a reason for a line; a step
 * too steep for the open air is in a tunnel no longer than the cap; towns beside a station have a
 * cart road to it.
 */

describe('rail economics: the rules as numbers', () => {
  it('the share of paved length rail may reach is 5% when rail is new, half at mid maturity, all of it when mature', () => {
    expect(railShare(0)).toBeCloseTo(0.05, 12);
    expect(railShare(0.5)).toBeCloseTo(0.5, 12);
    expect(railShare(1)).toBeCloseTo(1, 12);
    for (let m = 0; m < 1; m += 0.05) expect(railShare(m + 0.05)).toBeGreaterThan(railShare(m));
    expect(railShare(-1)).toBeCloseTo(0.05, 12);
    expect(railShare(2)).toBeCloseTo(1, 12);
  });

  it('the longest tunnel is 1 km when rail is new, 5 km at mid maturity, 15 km when mature, and twice that for a tunnelling people', () => {
    expect(tunnelCapMeters(0, false)).toBeCloseTo(1_000, 9);
    expect(tunnelCapMeters(0.5, false)).toBeCloseTo(5_000, 9);
    expect(tunnelCapMeters(1, false)).toBeCloseTo(15_000, 9);
    expect(tunnelCapMeters(0.5, true)).toBeCloseTo(10_000, 9);
  });

  it('a step runs underground for the part of it above what the tunnel grade can reach', () => {
    // 600 m up over 15 km is 4%; at 2.4% the track gains 360 m, so 40% of the height, and of the run, is under ground.
    expect(tunnelMetersOfStep(600, 15_000, 0.024)).toBeCloseTo(6_000, 6);
    expect(tunnelMetersOfStep(-600, 15_000, 0.024)).toBeCloseTo(6_000, 6);
    expect(tunnelMetersOfStep(300, 15_000, 0.024)).toBe(0);
    expect(tunnelMetersOfStep(0, 15_000, 0.024)).toBe(0);
  });

  it('a kilometre of tunnel costs four of level line in sound rock, more in wet ground, half for a tunnelling people, plus upkeep', () => {
    const upkeep = (RAIL_ECONOMICS.tunnelUpkeepFactor - 1) * RAIL_ECONOMICS.surfaceUpkeepShare;
    expect(tunnelCostFactor(1, false)).toBeCloseTo(4 + upkeep, 12);
    expect(tunnelCostFactor(3, false)).toBeCloseTo(12 + upkeep, 12);
    expect(tunnelCostFactor(1, true)).toBeCloseTo(2 + upkeep, 12);
  });

  it('ground costs 1, 2 and 3 for level, foothill and mountain; a line scores tonnes per kilometre of cost; rail is cheaper per km than paved road and dearer than the sea', () => {
    expect(terrainCostFactor(0)).toBe(1);
    expect(terrainCostFactor(RAIL_ECONOMICS.foothillGrade)).toBe(2);
    expect(terrainCostFactor(RAIL_ECONOMICS.mountainGrade)).toBe(3);
    expect(lineScore(1_000, 100)).toBe(10);
    expect(lineScore(1_000, 0)).toBe(0);
    expect(RAIL_ECONOMICS.costPerTonneKm).toBeLessThan(0.33);
    expect(RAIL_ECONOMICS.costPerTonneKm).toBeGreaterThan(0.08);
    expect(railJourneyCost(100)).toBeCloseTo(2 * RAIL_ECONOMICS.stationTransferCost + 100 * RAIL_ECONOMICS.costPerTonneKm, 12);
  });
});

const base = new Map<string, WorldState>();
const variants = new Map<string, WorldState>();
/** The calibration world at a given maturity and tunnel setting (a rebuild equals a fresh generation). */
function world(name: string, maturity = 0.5, tunnels = true): WorldState {
  const key = `${name}|${maturity}|${tunnels}`;
  let w = variants.get(key);
  if (w) return w;
  let b = base.get(name);
  if (!b) {
    b = CALIBRATION_WORLDS[name]!();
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

const names = Object.keys(CALIBRATION_WORLDS);
const MATURITIES = [0, 0.5, 1];

function waterPorts(w: WorldState): Set<number> {
  const out = new Set<number>();
  for (const r of w.routes) {
    if (r.medium !== 'sea' && r.medium !== 'river') continue;
    out.add(r.fromSettlementId);
    out.add(r.toSettlementId);
  }
  return out;
}

const stepKm = (w: WorldState, u: number, v: number): number =>
  haversineMeters(w.mesh.cellLon[u]!, w.mesh.cellLat[u]!, w.mesh.cellLon[v]!, w.mesh.cellLat[v]!, w.meta.planetRadiusMeters) / 1000;

/** Rail kilometres by landmass, bulk lines left out (they are outside the cap). */
function mainLineKmByLand(w: WorldState, landComp: Int32Array): Map<number, number> {
  const bulk = new Set(railPlanReportFor(w)?.bulkStationIds ?? []);
  const out = new Map<number, number>();
  for (const r of railOf(w)) {
    if (bulk.has(r.fromSettlementId) && bulk.has(r.toSettlementId)) continue;
    const land = landComp[r.cellPath[0]!]!;
    let km = 0;
    for (let i = 0; i + 1 < r.cellPath.length; i++) km += stepKm(w, r.cellPath[i]!, r.cellPath[i + 1]!);
    out.set(land, (out.get(land) ?? 0) + km);
  }
  return out;
}

const baseRoutes = (w: WorldState): Route[] => w.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river');

describe('rail economics: how much rail', () => {
  it.each(names)('%s: main-line rail stays within its share of paved road, per polity and per landmass, at every maturity', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const landComp = computeDryLandComponents(w);
      const paved = pavedKmByPolityLand(w, baseRoutes(w), landComp, (u, v) => stepKm(w, u, v) * 1000);
      const report = railPlanReportFor(w)!;
      // Per polity: what the planner counted against each polity.
      for (const [key, km] of Object.entries(report.chargedKm)) {
        expect(km, `${name} maturity ${m} polity:landmass ${key}`).toBeLessThanOrEqual(railShare(m) * (paved.get(key) ?? 0) + 1e-6);
      }
      // Per landmass, measured on the routes themselves.
      const pavedByLand = new Map<number, number>();
      for (const [key, km] of paved) {
        const land = Number(key.split(':')[1]);
        pavedByLand.set(land, (pavedByLand.get(land) ?? 0) + km);
      }
      for (const [land, km] of mainLineKmByLand(w, landComp)) {
        expect(km, `${name} maturity ${m} landmass ${land}`).toBeLessThanOrEqual(railShare(m) * (pavedByLand.get(land) ?? 0) + 1e-6);
      }
    }
  }, 600_000);

  it.each(names)('%s: there is more rail the more mature the railway age', (name) => {
    const km = MATURITIES.map((m) => railOf(world(name, m)).reduce((t, r) => t + (r.lengthMeters ?? 0), 0));
    expect(km[1]!).toBeGreaterThanOrEqual(km[0]!);
    expect(km[2]!).toBeGreaterThanOrEqual(km[1]!);
    expect(km[2]!).toBeGreaterThan(km[0]!);
  }, 600_000);
});

describe('rail economics: which lines', () => {
  it.each(names)('%s: a line ends only at a capital, a provincial seat, a port or a bulk exporter', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const byId = new Map<number, Settlement>(w.settlements.map((s) => [s.id, s]));
      const ports = waterPorts(w);
      const exporters = bulkExporterIds(w, computeDryLandComponents(w));
      const bulkLineStations = new Set(railPlanReportFor(w)?.bulkStationIds ?? []);
      const bad: string[] = [];
      for (const [id, tracks] of tracksByStation(railOf(w))) {
        if (tracks.length !== 1) continue;
        const s = byId.get(id)!;
        const reason =
          s.administrativeTier === 'capital' ||
          s.administrativeTier === 'provincial' ||
          exporters.has(id) ||
          // A port at the water end of a bulk exporter's line, whatever its size; otherwise a port town.
          (ports.has(id) && (s.administrativeTier !== 'none' || bulkLineStations.has(id)));
        if (!reason) bad.push(`${s.name} (${s.administrativeTier}) at maturity ${m}`);
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);

  it.each(names)('%s: two stretches out of one station do not run side by side to nearby places', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const byId = new Map<number, Settlement>(w.settlements.map((s) => [s.id, s]));
      const bad: string[] = [];
      for (const [id, tracks] of tracksByStation(railOf(w))) {
        const here = byId.get(id)!;
        const bearings = tracks.map((t) => {
          const other = byId.get(t.route.fromSettlementId === id ? t.route.toSettlementId : t.route.fromSettlementId)!;
          const cosLat = Math.cos((here.lat * Math.PI) / 180);
          return { name: other.name, deg: (Math.atan2(other.lat - here.lat, (other.lon - here.lon) * cosLat) * 180) / Math.PI };
        });
        for (let i = 0; i < bearings.length; i++) {
          for (let j = i + 1; j < bearings.length; j++) {
            let d = Math.abs(bearings[i]!.deg - bearings[j]!.deg) % 360;
            if (d > 180) d = 360 - d;
            // The planner measures bearings between cell centres on the map projection; a degree of slack covers the difference.
            if (d < RAILWAY_ENGINEERING_RULES.sideBySideDeg - 1) {
              bad.push(`${here.name}: to ${bearings[i]!.name} and ${bearings[j]!.name}, ${d.toFixed(0)}° apart, maturity ${m}`);
            }
          }
        }
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);

  it.each(names)('%s: rail routes carry the traffic assigned to them, not a constant', (name) => {
    const rail = railOf(world(name, 1));
    for (const r of rail) {
      expect(r.traffic.trade).toBeGreaterThanOrEqual(0);
      expect(r.traffic.trade).toBeLessThanOrEqual(1);
      expect(r.traffic.administrative).toBeGreaterThanOrEqual(0);
      expect(r.traffic.administrative).toBeLessThanOrEqual(1);
    }
    if (rail.length >= 3) {
      expect(new Set(rail.map((r) => `${r.traffic.trade}|${r.traffic.administrative}`)).size).toBeGreaterThan(1);
    }
    // Every main line is laid for traffic it would carry, so the stretches of the network are not all empty.
    if (rail.length > 0) expect(Math.max(...rail.map((r) => r.traffic.trade + r.traffic.administrative))).toBeGreaterThan(0);
  }, 600_000);
});

/** Kilometres of the route's drawn line between two of its points. */
function spanKm(w: WorldState, r: Route, a: number, b: number): number {
  let m = 0;
  for (let k = a; k < b; k++) {
    m += haversineMeters(r.coordinates[2 * k]!, r.coordinates[2 * k + 1]!, r.coordinates[2 * k + 2]!, r.coordinates[2 * k + 3]!, w.meta.planetRadiusMeters);
  }
  return m / 1000;
}

function steepSteps(w: WorldState, r: Route): Array<{ high: number }> {
  const out: Array<{ high: number }> = [];
  for (let i = 0; i + 1 < r.cellPath.length; i++) {
    const u = r.cellPath[i]!;
    const v = r.cellPath[i + 1]!;
    const eu = w.cells.elevationMeters[u]!;
    const ev = w.cells.elevationMeters[v]!;
    if (Math.abs(ev - eu) / (stepKm(w, u, v) * 1000) > RAILWAY_ENGINEERING_RULES.rulingGradient) out.push({ high: ev >= eu ? v : u });
  }
  return out;
}

describe('rail economics: tunnels', () => {
  it.each(names)('%s: every step too steep for the open air is in a tunnel, and no tunnel is longer than its cap', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const tunnellers = new Set(
        w.cultures.filter((c) => RAIL_ECONOMICS.tunnellerStyles.includes(c.architecturalStyle)).map((c) => c.id),
      );
      const anyTunneller = w.polities.some((p) => tunnellers.has(p.dominantCultureId));
      const capKm = tunnelCapMeters(m, anyTunneller) / 1000;
      for (const r of railOf(w)) {
        const spans = r.tunnelSpans ?? [];
        for (const [a, b] of spans) {
          expect(b).toBeGreaterThan(a);
          expect(spanKm(w, r, a, b), `${name} route ${r.id} maturity ${m}`).toBeLessThanOrEqual(capKm + 0.001);
        }
        for (const step of steepSteps(w, r)) {
          // The point of the drawn line nearest the step's higher cell is a point of some tunnel.
          let nearest = 0;
          let best = Infinity;
          for (let k = 0; k < r.coordinates.length / 2; k++) {
            const d = haversineMeters(r.coordinates[2 * k]!, r.coordinates[2 * k + 1]!, w.mesh.cellLon[step.high]!, w.mesh.cellLat[step.high]!, w.meta.planetRadiusMeters);
            if (d < best) {
              best = d;
              nearest = k;
            }
          }
          const inTunnel = spans.some(([a, b]) => nearest >= a - 1 && nearest <= b + 1);
          expect(inTunnel, `${name} route ${r.id} maturity ${m}: steep step at cell ${step.high} is not in a tunnel`).toBe(true);
        }
      }
    }
  }, 600_000);

  it.each(names)('%s: with tunnels switched off there is no tunnel and no step too steep for the open air', (name) => {
    const w = world(name, 1, false);
    for (const r of railOf(w)) {
      expect(r.tunnelSpans ?? []).toEqual([]);
      expect(steepSteps(w, r)).toEqual([]);
    }
  }, 600_000);
});

describe('rail economics: roads answer the railway', () => {
  it.each(names)('%s: every settlement within 15 km of a station by the land network has a cart road or better to it', (name) => {
    for (const m of [0.5, 1]) {
      const w = world(name, m);
      const stationIds = new Set(railOf(w).flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
      const component = roadComponents(w);
      const next = new Map<number, Array<[number, number]>>();
      for (const r of w.routes) {
        if (r.medium !== 'land') continue;
        for (let i = 0; i + 1 < r.cellPath.length; i++) {
          const u = r.cellPath[i]!;
          const v = r.cellPath[i + 1]!;
          const metres = stepKm(w, u, v) * 1000;
          (next.get(u) ?? next.set(u, []).get(u)!).push([v, metres]);
          (next.get(v) ?? next.set(v, []).get(v)!).push([u, metres]);
        }
      }
      const atCell = new Map(w.settlements.map((s) => [s.cellId, s]));
      const bad: string[] = [];
      for (const station of w.settlements) {
        if (!stationIds.has(station.id)) continue;
        const metres = new Map<number, number>([[station.cellId, 0]]);
        const queue = [station.cellId];
        for (let i = 0; i < queue.length; i++) {
          const u = queue[i]!;
          for (const [v, d] of next.get(u) ?? []) {
            const total = metres.get(u)! + d;
            if (total > STATION_FEEDER_METERS || (metres.get(v) ?? Infinity) <= total) continue;
            metres.set(v, total);
            queue.push(v);
          }
        }
        for (const cell of metres.keys()) {
          const town = atCell.get(cell);
          if (!town || town.id === station.id) continue;
          if (component.get(town.id) === undefined || component.get(town.id) !== component.get(station.id)) {
            bad.push(`${town.name} has no cart road to the station at ${station.name} (maturity ${m})`);
          }
        }
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);
});
