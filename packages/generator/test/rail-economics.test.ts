import { describe, expect, it } from 'vitest';
import { haversineMeters, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { RAILWAY_ENGINEERING_RULES, railPlanReportFor } from '../src/index.js';
import { bulkExporterIds } from '../src/bulk-exporters.js';
import { MODE_COST_PER_TONNE_KM } from '../src/economy-trade.js';
import {
  buildRailEconomy,
  lineScore,
  RAIL_ECONOMICS,
  railJourneyCost,
  railShare,
  shareByRail,
  terrainCostFactor,
  tunnelCapMeters,
  tunnelCostFactor,
  tunnelMetersOfStep,
} from '../src/rail-economics.js';
import { computeDryLandComponents } from '../src/road-graph.js';
import { STATION_FEEDER_METERS } from '../src/transport-networks.js';
import { railOf, tracksByStation } from './helpers/rail-geometry.js';
import { CALIBRATION_WORLDS } from './helpers/golden-worlds.js';
import { OWNER_WORLD, railPieces, railWorld as world } from './helpers/rail-worlds.js';

/**
 * How much rail a world has, which lines, tunnels and the roads to stations (design §10, rail
 * rounds 3 and 4). Expected values come from the rules: each landmass has rail up to a share of
 * its paved road set by `railMaturity`; a network grows from every capital whose polity has paved
 * road and the networks join later; a line that ends somewhere ends at a place that is a reason
 * for a line; rail carries trade; a step too steep for the open air is in a tunnel no longer than
 * the cap; towns near a station have a cart road to it.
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

  it('ground costs 1, 2 and 3 for level, foothill and mountain; a line scores tonnes per kilometre of cost; rail costs a tenth of wagon haulage per tonne-km', () => {
    expect(terrainCostFactor(0)).toBe(1);
    expect(terrainCostFactor(RAIL_ECONOMICS.foothillGrade)).toBe(2);
    expect(terrainCostFactor(RAIL_ECONOMICS.mountainGrade)).toBe(3);
    expect(lineScore(1_000, 100)).toBe(10);
    expect(lineScore(1_000, 0)).toBe(0);
    // Wagons run on paved road (0.33) and on cart road (0.5): a tenth of wagon haulage lies between a tenth of each.
    expect(RAIL_ECONOMICS.costPerTonneKm).toBeGreaterThanOrEqual(MODE_COST_PER_TONNE_KM['paved-road'] / 10);
    expect(RAIL_ECONOMICS.costPerTonneKm).toBeLessThanOrEqual(MODE_COST_PER_TONNE_KM['unpaved-road'] / 10);
    expect(railJourneyCost(100)).toBeCloseTo(2 * RAIL_ECONOMICS.stationTransferCost + 100 * RAIL_ECONOMICS.costPerTonneKm, 12);
  });
});

describe('rail economics: what goes by rail', () => {
  it('a journey between two towns a day apart on a paved road is cheaper by rail, loading at both ends included', () => {
    // 70 km of paved road: the commonest haul between neighbouring towns. The road pays nothing at its ends.
    expect(railJourneyCost(70 * 1.2)).toBeLessThan(70 * MODE_COST_PER_TONNE_KM['paved-road']);
    // A haul to the next village, 15 km, stays on the road.
    expect(railJourneyCost(15)).toBeGreaterThan(15 * MODE_COST_PER_TONNE_KM['paved-road']);
  });

  it('traffic divides between rail and the present way by their costs: half at equal cost, nearly all when rail is half the cost, nearly none when it is twice', () => {
    expect(shareByRail(10, 10)).toBeCloseTo(0.5, 12);
    expect(shareByRail(5, 10)).toBeCloseTo(16 / 17, 12);
    expect(shareByRail(20, 10)).toBeCloseTo(1 / 17, 12);
    expect(shareByRail(10, 0)).toBe(0);
    expect(shareByRail(10, Infinity)).toBe(1);
    for (let c = 1; c < 40; c++) expect(shareByRail(c + 1, 10)).toBeLessThan(shareByRail(c, 10));
  });
});

/** The calibration worlds; the owner's world is continents-2026 with the app's options spelled out, and is measured where the brief names it. */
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

const baseRoutes = (w: WorldState): Route[] => w.routes.filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river');

/** Kilometres of the routes that pass `keep`, by the landmass of each step. */
function kmByLand(w: WorldState, landComp: Int32Array, keep: (r: Route) => boolean): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of w.routes) {
    if (!keep(r)) continue;
    for (let i = 0; i + 1 < r.cellPath.length; i++) {
      const land = landComp[r.cellPath[i]!]!;
      out.set(land, (out.get(land) ?? 0) + stepKm(w, r.cellPath[i]!, r.cellPath[i + 1]!));
    }
  }
  return out;
}
const total = (m: ReadonlyMap<number, number>): number => [...m.values()].reduce((t, v) => t + v, 0);

/** The share of paved road that rail is to reach, as a band, at the default and in a mature railway age. */
const AMOUNT_BANDS: ReadonlyArray<{ maturity: number; min: number; max: number }> = [
  { maturity: 0.5, min: 0.4, max: 0.55 },
  { maturity: 1, min: 0.85, max: 1.1 },
];
/** Worlds that cannot reach a band, `${world}|${maturity}`, each with its reason. */
const SHORT_OF_SHARE: Readonly<Record<string, string>> = {};

describe('rail economics: how much rail', () => {
  it.each(names)('%s: on every landmass rail, bulk lines included, is at most a tenth over its share of the paved road there, at every maturity', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const landComp = computeDryLandComponents(w);
      const paved = kmByLand(w, landComp, (r) => r.medium === 'land' && r.surface === 'paved-road');
      for (const [land, km] of kmByLand(w, landComp, (r) => r.medium === 'rail')) {
        expect(km, `${name} maturity ${m} landmass ${land}`).toBeLessThanOrEqual(1.1 * railShare(m) * (paved.get(land) ?? 0) + 1e-6);
      }
    }
  }, 600_000);

  it.each(names)('%s: rail reaches its amount: 0.4 to 0.55 of paved road at the default, 0.85 to 1.1 in a mature railway age', (name) => {
    for (const band of AMOUNT_BANDS) {
      const w = world(name, band.maturity);
      const landComp = computeDryLandComponents(w);
      const paved = total(kmByLand(w, landComp, (r) => r.medium === 'land' && r.surface === 'paved-road'));
      if (!(paved > 0)) continue;
      const ratio = total(kmByLand(w, landComp, (r) => r.medium === 'rail')) / paved;
      const key = `${name}|${band.maturity}`;
      if (key in SHORT_OF_SHARE) {
        // A listed world still may not pass the top of the band, and comes off the list once it reaches the band.
        expect(ratio, key).toBeLessThan(band.min);
        continue;
      }
      expect(ratio, key).toBeGreaterThanOrEqual(band.min);
      expect(ratio, key).toBeLessThanOrEqual(band.max);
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

/** Pairs of polities that share a border on one landmass, as `${lower id}:${higher id}:${landmass}`. */
function borderingPolities(w: WorldState, landComp: Int32Array): Set<string> {
  const out = new Set<string>();
  for (let u = 0; u < w.mesh.cellCount; u++) {
    const pu = w.cells.polityId[u]!;
    if (pu <= 0 || landComp[u]! < 0) continue;
    for (let k = w.mesh.cellNeighborOffsets[u]!; k < w.mesh.cellNeighborOffsets[u + 1]!; k++) {
      const v = w.mesh.cellNeighborIds[k]!;
      const pv = w.cells.polityId[v]!;
      if (pv > pu && landComp[v] === landComp[u]) out.add(`${pu}:${pv}:${landComp[u]}`);
    }
  }
  return out;
}

function isBulkLinePiece(piece: readonly number[], tracks: ReadonlyMap<number, unknown[]>, exporters: ReadonlySet<number>, ports: ReadonlySet<number>): boolean {
  const ends = piece.filter((id) => tracks.get(id)!.length === 1);
  return (
    piece.every((id) => tracks.get(id)!.length <= 2) &&
    ends.length === 2 &&
    ends.some((id) => exporters.has(id)) &&
    ends.some((id) => ports.has(id))
  );
}

/**
 * Capitals whose polity has paved road and which have no rail at the default, by world, each with
 * its reason. A capital is listed only after looking at why no line reaches it.
 */
const CAPITALS_WITHOUT_RAIL_AT_DEFAULT: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'archipelago-7': {
    Thyrass:
      "its island's share of rail at the default is 148 km (163 km with the tenth over), and the nearest place a line from it could end, Syra, is 164 km away in a straight line",
  },
};
/** Pairs of bordering capitals that both have rail in a mature railway age and are not joined, by world, each with its reason. */
const NO_JOIN_FOUND = 'the planner found no join within its rules in two attempts (it has not been shown that the ground forbids one)';
/**
 * These are open defects, not ground that forbids a line: each pair is listed so the test holds the
 * rest of the rule, and comes off the list when the planner joins it.
 */
const BORDERING_CAPITALS_NOT_JOINED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'continents-2026': { 'Tirilmar – Goslar': NO_JOIN_FOUND },
  'mediterranean-424242-a4-portrait': { 'Babwe – Verna': NO_JOIN_FOUND, 'Syra – Smolots': NO_JOIN_FOUND },
  'rescale-2026-6000km': { 'Dahlia – Izbov': NO_JOIN_FOUND },
  'pangea-1': { 'Eufaulicowas – Yaraia': NO_JOIN_FOUND, 'Nokostyub – Yaraia': NO_JOIN_FOUND, 'Yaraia – Mael': NO_JOIN_FOUND },
};
/** Seats with no station while a place under 5,000 of their polity ends a line, by world, each with why no line can reach the seat. */
const SEATS_OUT_OF_REACH: Readonly<Record<string, Readonly<Record<string, string>>>> = {};

describe('rail economics: networks grow from every capital and join later', () => {
  it.each(names)('%s: every piece of the network contains a capital or is a bulk exporter\'s line to a port', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const rail = railOf(w);
      const byId = new Map<number, Settlement>(w.settlements.map((s) => [s.id, s]));
      const tracks = tracksByStation(rail);
      const exporters = bulkExporterIds(w, computeDryLandComponents(w));
      const ports = waterPorts(w);
      const bad: string[] = [];
      for (const piece of railPieces(rail)) {
        if (piece.some((id) => byId.get(id)!.administrativeTier === 'capital')) continue;
        if (isBulkLinePiece(piece, tracks, exporters, ports)) continue;
        bad.push(`${piece.map((id) => byId.get(id)!.name).join(' – ')} at maturity ${m}`);
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);

  it.each(names)('%s: at the default every capital whose polity has paved road on its landmass has rail', (name) => {
    const w = world(name, 0.5);
    const landComp = computeDryLandComponents(w);
    const stations = new Set(railOf(w).flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
    const pavedIn = new Set<string>();
    for (const r of w.routes) {
      if (r.medium !== 'land' || r.surface !== 'paved-road') continue;
      for (const c of r.cellPath) pavedIn.add(`${w.cells.polityId[c]}:${landComp[c]}`);
    }
    const listed = CAPITALS_WITHOUT_RAIL_AT_DEFAULT[name] ?? {};
    const without = w.settlements
      .filter((s) => s.administrativeTier === 'capital' && pavedIn.has(`${s.polityId}:${landComp[s.cellId]}`) && !stations.has(s.id))
      .map((s) => s.name);
    expect(without.filter((n) => !(n in listed))).toEqual([]);
    expect(Object.keys(listed).filter((n) => !without.includes(n))).toEqual([]);
  }, 600_000);

  it.each(names)('%s: in a mature railway age the capitals of bordering polities that both have rail are on one network', (name) => {
    const w = world(name, 1);
    const landComp = computeDryLandComponents(w);
    const pieceOf = new Map<number, number>();
    railPieces(railOf(w)).forEach((piece, i) => piece.forEach((id) => pieceOf.set(id, i)));
    const capitalOf = new Map<number, Settlement>();
    for (const s of w.settlements) if (s.administrativeTier === 'capital') capitalOf.set(s.polityId, s);
    const listed = BORDERING_CAPITALS_NOT_JOINED[name] ?? {};
    const apart: string[] = [];
    for (const key of [...borderingPolities(w, landComp)].sort()) {
      const [p, q, land] = key.split(':').map(Number) as [number, number, number];
      const a = capitalOf.get(p);
      const b = capitalOf.get(q);
      if (!a || !b || landComp[a.cellId] !== land || landComp[b.cellId] !== land) continue;
      if (!pieceOf.has(a.id) || !pieceOf.has(b.id) || pieceOf.get(a.id) === pieceOf.get(b.id)) continue;
      apart.push(`${a.name} – ${b.name}`);
    }
    expect(apart.filter((n) => !(n in listed))).toEqual([]);
    expect(Object.keys(listed).filter((n) => !apart.includes(n))).toEqual([]);
  }, 600_000);

  it.each(names)('%s: a capital at the end of a line is at the end of its polity\'s only line, never on a spur off a smaller town\'s junction', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const rail = railOf(w);
      const byId = new Map<number, Settlement>(w.settlements.map((s) => [s.id, s]));
      const tracks = tracksByStation(rail);
      const landComp = computeDryLandComponents(w);
      const pieces = railPieces(rail);
      const bad: string[] = [];
      for (const [id, list] of tracks) {
        const capital = byId.get(id)!;
        if (capital.administrativeTier !== 'capital' || list.length !== 1) continue;
        // Its polity has one line only: none of the polity's stations on this piece is a junction.
        const piece = pieces.find((p) => p.includes(id))!;
        for (const other of piece) {
          const s = byId.get(other)!;
          if (s.polityId === capital.polityId && landComp[s.cellId] === landComp[capital.cellId] && tracks.get(other)!.length >= 3) {
            bad.push(`${capital.name} has one track while ${s.name} in its polity is a junction (maturity ${m})`);
          }
        }
        // Nor is the next station along its one track a smaller town's junction, whoever's town it is.
        const next = list[0]!.route.fromSettlementId === id ? list[0]!.route.toSettlementId : list[0]!.route.fromSettlementId;
        const hub = byId.get(next)!;
        if (tracks.get(next)!.length >= 3 && hub.administrativeTier !== 'capital' && hub.population < capital.population) {
          bad.push(`${capital.name} is the end of a spur off the junction at ${hub.name} (maturity ${m})`);
        }
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);

  it.each(names)('%s: largest first: no place under 5,000 ends a line while a seat of its polity on that landmass has no station', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const rail = railOf(w);
      const byId = new Map<number, Settlement>(w.settlements.map((s) => [s.id, s]));
      const landComp = computeDryLandComponents(w);
      const tracks = tracksByStation(rail);
      const exporters = bulkExporterIds(w, landComp);
      const ports = waterPorts(w);
      const bulkPieces = new Set(railPieces(rail).filter((p) => isBulkLinePiece(p, tracks, exporters, ports)).flat());
      const listed = SEATS_OUT_OF_REACH[name] ?? {};
      const bad: string[] = [];
      for (const [id, list] of tracks) {
        const small = byId.get(id)!;
        // A small place the line passes through lies on the way to somewhere larger; a bulk line won its place by its tonnes.
        if (list.length !== 1 || small.population >= 5_000 || bulkPieces.has(id)) continue;
        for (const seat of w.settlements) {
          if (seat.polityId !== small.polityId || landComp[seat.cellId] !== landComp[small.cellId] || tracks.has(seat.id)) continue;
          if (seat.administrativeTier !== 'capital' && seat.administrativeTier !== 'provincial') continue;
          if (seat.name in listed) continue;
          bad.push(`${small.name} (${small.population}) ends a line while ${seat.name} (${seat.administrativeTier}) has no station, maturity ${m}`);
        }
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);

  it.each(names)('%s: a line calls at a capital or provincial seat within two cells of it, or stays clear', (name) => {
    for (const m of MATURITIES) {
      const w = world(name, m);
      const rail = railOf(w);
      const stations = new Set(rail.flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
      const onTrack = new Set<number>();
      for (const r of rail) for (const c of r.cellPath) onTrack.add(c);
      const near = (cell: number): boolean => {
        for (let k = w.mesh.cellNeighborOffsets[cell]!; k < w.mesh.cellNeighborOffsets[cell + 1]!; k++) {
          const n = w.mesh.cellNeighborIds[k]!;
          if (onTrack.has(n)) return true;
          for (let j = w.mesh.cellNeighborOffsets[n]!; j < w.mesh.cellNeighborOffsets[n + 1]!; j++) {
            if (onTrack.has(w.mesh.cellNeighborIds[j]!)) return true;
          }
        }
        return false;
      };
      const bad = w.settlements
        .filter((s) => (s.administrativeTier === 'capital' || s.administrativeTier === 'provincial') && !stations.has(s.id) && near(s.cellId))
        .map((s) => `${s.name} (${s.administrativeTier}, ${s.population}) at maturity ${m}`);
      expect(bad).toEqual([]);
    }
  }, 600_000);
});

describe('rail economics: rail carries trade', () => {
  it.each(names)('%s: a stretch between two towns of 20,000 or more that trade with each other carries trade', (name) => {
    for (const m of [0.5, 1]) {
      const w = world(name, m);
      const byId = new Map<number, Settlement>(w.settlements.map((s) => [s.id, s]));
      const economy = buildRailEconomy(w, baseRoutes(w));
      const trading = new Set<string>();
      for (const p of economy.pairs) if (p.cls !== 'state') trading.add(`${Math.min(p.a, p.b)}:${Math.max(p.a, p.b)}`);
      const bad: string[] = [];
      for (const r of railOf(w)) {
        const a = byId.get(r.fromSettlementId)!;
        const b = byId.get(r.toSettlementId)!;
        if (a.population < 20_000 || b.population < 20_000) continue;
        if (!trading.has(`${Math.min(a.id, b.id)}:${Math.max(a.id, b.id)}`)) continue;
        if (!(r.traffic.trade > 0)) bad.push(`${a.name} – ${b.name} at maturity ${m}`);
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);

  it('on the owner\'s world in a mature railway age nine stretches in ten carry trade', () => {
    const rail = railOf(world(OWNER_WORLD, 1));
    expect(rail.filter((r) => r.traffic.trade > 0).length).toBeGreaterThanOrEqual(0.9 * rail.length);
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
  it('a station draws cart roads from 30 km of path around it: two mesh steps, the distance goods worth hauling come to a railhead', () => {
    expect(STATION_FEEDER_METERS).toBe(30_000);
  });


  it.each(names)('%s: every settlement within 30 km of a station along the land network has a cart road or better to it', (name) => {
    for (const m of [0.5, 1]) {
      const w = world(name, m);
      const stationIds = new Set(railOf(w).flatMap((r) => [r.fromSettlementId, r.toSettlementId]));
      const next = new Map<number, Array<[number, number, boolean]>>();
      for (const r of w.routes) {
        if (r.medium !== 'land') continue;
        for (let i = 0; i + 1 < r.cellPath.length; i++) {
          const u = r.cellPath[i]!;
          const v = r.cellPath[i + 1]!;
          const metres = stepKm(w, u, v) * 1000;
          (next.get(u) ?? next.set(u, []).get(u)!).push([v, metres, r.surface !== 'trail']);
          (next.get(v) ?? next.set(v, []).get(v)!).push([u, metres, r.surface !== 'trail']);
        }
      }
      /** Cells within the catchment of `from` along the land network, by cart road or better only if asked. */
      const within = (from: number, cartOnly: boolean): Set<number> => {
        const metres = new Map<number, number>([[from, 0]]);
        const queue = [from];
        for (let i = 0; i < queue.length; i++) {
          const u = queue[i]!;
          for (const [v, d, cart] of next.get(u) ?? []) {
            if (cartOnly && !cart) continue;
            const total = metres.get(u)! + d;
            if (total > STATION_FEEDER_METERS || (metres.get(v) ?? Infinity) <= total) continue;
            metres.set(v, total);
            queue.push(v);
          }
        }
        return new Set(metres.keys());
      };
      const atCell = new Map(w.settlements.map((s) => [s.cellId, s]));
      const bad: string[] = [];
      for (const station of w.settlements) {
        if (!stationIds.has(station.id)) continue;
        const byCart = within(station.cellId, true);
        for (const cell of within(station.cellId, false)) {
          const town = atCell.get(cell);
          if (!town || town.id === station.id) continue;
          if (!byCart.has(cell)) bad.push(`${town.name} has no cart road of 30 km or less to the station at ${station.name} (maturity ${m})`);
        }
      }
      expect(bad).toEqual([]);
    }
  }, 600_000);
});
