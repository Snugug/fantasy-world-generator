import { haversineMeters, lonLatToMercatorNormalized, mercatorNormalizedToLonLat, type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { beforeAll, describe, expect, it } from 'vitest';
// The world helpers load the whole generator first, so rail-economics is read after rail.ts has loaded it.
import { OWNER_WORLD, railWorld } from './helpers/rail-worlds.js';
import { drawnGradesOnGround, railOf, tangentAtStation } from './helpers/rail-geometry.js';
import { layAlignment, type Alignment, type AlignmentEnd, type AlignmentQuery } from '../src/rail-alignment.js';
import { RAIL_ECONOMICS, tunnelCapMeters, tunnelCostFactor } from '../src/rail-economics.js';
import { RAILWAY_ENGINEERING_RULES } from '../src/rail.js';
import { isDryLandCell } from '../src/road-graph.js';
import { groundElevationAt } from '../src/terrain-ground.js';
import { findNearestCell } from '../src/voronoi-geom.js';

/**
 * Stage 2 of the rail planner (spec docs/superpowers/specs/2026-11-20-rail-free-alignment-design.md):
 * a line laid freely over the ground inside a band of cells, never through cell centres. Every
 * oracle is a figure of the spec or the plan's Global Constraints.
 */

const RULING = 0.03;
const EARTHWORKS = 30;
/** Spec, through stations: a line turns 0–10° across one, up to 30° at a big-city station. */
const THROUGH_TURN_DEG = 10;
const BIG_CITY_TURN_DEG = 30;
/** Plan Global Constraints: a big-city station is a capital or a town of 20,000 or more. */
const BIG_CITY_POPULATION = 20_000;
/** Spec, minimum radius of a main line's drawn curve. */
const MAIN_MIN_RADIUS_M = 300;

type Vec = [number, number];

let world: WorldState;
let R: number;
let huashan: Settlement;
let bixian: Settlement;
/** Huashan–Bixian with no heading at either end, and the same leg arriving along Bixian's station axis. */
let free: Alignment | null;
let facedQuery: AlignmentQuery;
let faced: Alignment | null;

const toleranceOf = (s: Settlement): number =>
  s.administrativeTier === 'capital' || s.population >= BIG_CITY_POPULATION ? BIG_CITY_TURN_DEG : THROUGH_TURN_DEG;

const merc = (s: { lon: number; lat: number }): Vec => lonLatToMercatorNormalized(s.lon, s.lat);

function unit(a: Vec, b: Vec): Vec {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  return [dx / len, dy / len];
}

const angleDeg = (a: Vec, b: Vec): number => (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * 180) / Math.PI;

/** Cells the straight piece between two places passes, sampled every 250 m. */
function cellsOnStraight(a: Settlement, b: Settlement): number[] {
  const n = Math.ceil(haversineMeters(a.lon, a.lat, b.lon, b.lat, R) / 250);
  const out: number[] = [];
  let hint = a.cellId;
  for (let i = 0; i <= n; i++) {
    hint = findNearestCell(world.mesh, a.lon + ((b.lon - a.lon) * i) / n, a.lat + ((b.lat - a.lat) * i) / n, hint);
    if (out[out.length - 1] !== hint) out.push(hint);
  }
  return out;
}

/** The cells plus `rings` rings of their neighbours. */
function bandAround(cells: readonly number[], rings: number): Uint8Array {
  const { mesh } = world;
  const band = new Uint8Array(mesh.cellCount);
  let frontier = [...cells];
  for (const c of frontier) band[c] = 1;
  for (let r = 0; r < rings; r++) {
    const next: number[] = [];
    for (const c of frontier) {
      for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (band[nb] === 1) continue;
        band[nb] = 1;
        next.push(nb);
      }
    }
    frontier = next;
  }
  return band;
}

/** An end of a leg: the station, facing the other end of the leg (station-centric heading). */
function endFacing(s: Settlement, other: Settlement): AlignmentEnd {
  return { lon: s.lon, lat: s.lat, heading: unit(merc(s), merc(other)), toleranceDeg: toleranceOf(s) };
}

/** An end of a leg with no heading to keep: a station with no track yet. */
const endFree = (s: Settlement): AlignmentEnd => ({ lon: s.lon, lat: s.lat, heading: null, toleranceDeg: toleranceOf(s) });

function tunnelRulesOf(w: WorldState): AlignmentQuery['tunnel'] {
  const tech = w.meta.params.transportTech;
  if (!tech.railTunnels) return null;
  return {
    grade: RAIL_ECONOMICS.tunnelGradeShare * RULING,
    capMetersAt: () => tunnelCapMeters(tech.railMaturity, false) * (1 + RAIL_ECONOMICS.tunnelCapTolerance),
    costPerMeterAt: () => tunnelCostFactor(1, false),
  };
}

function legQuery(from: Settlement, to: Settlement, band: Uint8Array, fromEnd = endFacing(from, to), toEnd = endFacing(to, from)): AlignmentQuery {
  return {
    state: world,
    band,
    from: fromEnd,
    to: toEnd,
    lineClass: 'main',
    cellAllowed: () => true,
    crossesTrack: () => false,
    tunnel: tunnelRulesOf(world),
  };
}

/** Metres between two mercator points, on the ground. */
function metersBetween(a: Vec, b: Vec): number {
  const [lon0, lat0] = mercatorNormalizedToLonLat(a[0], a[1]);
  const [lon1, lat1] = mercatorNormalizedToLonLat(b[0], b[1]);
  return haversineMeters(lon0, lat0, lon1, lat1, R);
}

/** The drawn line as a rail route, so the drawn-geometry helpers read it as they read the planner's routes. */
function asRoute(a: Alignment): Route {
  const coords = new Float32Array(a.points.length * 2);
  a.points.forEach(([x, y], i) => {
    const [lon, lat] = mercatorNormalizedToLonLat(x, y);
    coords[2 * i] = lon;
    coords[2 * i + 1] = lat;
  });
  return {
    id: 0,
    medium: 'rail',
    surface: null,
    cellPath: Uint32Array.from(a.cells),
    coordinates: coords,
    tunnelSpans: a.tunnelSpans,
    fromSettlementId: huashan.id,
    toSettlementId: bixian.id,
    traffic: { trade: 0 },
  } as unknown as Route;
}

const inTunnel = (a: Alignment, seg: number): boolean => a.tunnelSpans.some(([s, e]) => seg >= s && seg < e);

beforeAll(() => {
  world = railWorld(OWNER_WORLD);
  R = world.meta.planetRadiusMeters;
  // Station names are test data: the spec's own example leg.
  huashan = world.settlements.find((s) => s.name === 'Huashan')!;
  bixian = world.settlements.find((s) => s.name === 'Bixian')!;
  // The spec's own corridor: the straight from Huashan's 265 m cell to Bixian's 350 m cell, on
  // which the ground the map draws tops out at the 497 m shoulder; the band is ±2 rings of it.
  const band = bandAround(cellsOnStraight(huashan, bixian), 2);
  // The free leg keeps no heading at either end. The faced leg takes the headings the spec assigns:
  // Huashan has no track, so none; Bixian is a through station, so a new line there continues its
  // axis, leaving opposite to one of its tracks. Of the directions opposite to its tracks, the one
  // nearest the bearing to Huashan (the side the new line is on).
  let t0 = performance.now();
  free = layAlignment(legQuery(huashan, bixian, band, endFree(huashan), endFree(bixian)));
  console.log(`layAlignment Huashan–Bixian, free: ${(performance.now() - t0).toFixed(0)} ms, ${free?.points.length ?? 0} points`);
  const toHuashan = unit(merc(bixian), merc(huashan));
  const axisWays = railOf(world)
    .filter((r) => r.fromSettlementId === bixian.id || r.toSettlementId === bixian.id)
    .map((r) => {
      const t = tangentAtStation(r, bixian.id);
      return [-t[0], -t[1]] as Vec;
    })
    .sort((a, b) => angleDeg(a, toHuashan) - angleDeg(b, toHuashan));
  expect(axisWays.length).toBeGreaterThan(0);
  facedQuery = legQuery(huashan, bixian, band, endFree(huashan), { ...endFree(bixian), heading: axisWays[0]! });
  t0 = performance.now();
  faced = layAlignment(facedQuery);
  console.log(`layAlignment Huashan–Bixian, faced: ${(performance.now() - t0).toFixed(0)} ms, ${faced?.points.length ?? 0} points`);
}, 600_000);

/** Both Huashan–Bixian legs, each of which must hold every standard of a laid line. */
function bothLegs(): Array<[string, Alignment]> {
  expect(free).not.toBeNull();
  expect(faced).not.toBeNull();
  return [
    ['free', free!],
    ['faced', faced!],
  ];
}

describe('stage 2: a line laid freely over the ground inside its band', () => {
  it('a line need not pass through any cell centre', () => {
    const near: string[] = [];
    const tooHigh: string[] = [];
    for (const [leg, a] of bothLegs()) {
      for (let i = 1; i + 1 < a.points.length; i++) {
        const [lon, lat] = mercatorNormalizedToLonLat(a.points[i]![0], a.points[i]![1]);
        for (const c of a.cells) {
          const d = haversineMeters(lon, lat, world.mesh.cellLon[c]!, world.mesh.cellLat[c]!, R);
          if (d < 1000) near.push(`${leg} leg: point ${i} is ${Math.round(d)} m from the centre of cell ${c}`);
        }
      }
      // Spec: Huashan–Bixian's highest ground is at most the shoulder's (497 m, "about 500 m"); the
      // track's own ground, so not the hill over a tunnel.
      let highest = 0;
      for (let i = 0; i + 1 < a.points.length; i++) {
        if (inTunnel(a, i)) continue;
        const n = Math.max(1, Math.ceil(metersBetween(a.points[i]!, a.points[i + 1]!) / 250));
        for (let s = 0; s <= n; s++) {
          const x = a.points[i]![0] + ((a.points[i + 1]![0] - a.points[i]![0]) * s) / n;
          const y = a.points[i]![1] + ((a.points[i + 1]![1] - a.points[i]![1]) * s) / n;
          const [lon, lat] = mercatorNormalizedToLonLat(x, y);
          highest = Math.max(highest, groundElevationAt(world, lon, lat));
        }
      }
      if (highest > 510) tooHigh.push(`${leg} leg tops out at ${Math.round(highest)} m`);
    }
    expect(near).toEqual([]);
    expect(tooHigh).toEqual([]);
  });

  it('a line on flat ground does not swing', () => {
    const swings: string[] = [];
    for (const [leg, line] of bothLegs()) {
      // From Bixian outwards: positions every 250 m along the drawn line, with the heading there.
      const pts = [...line.points].reverse();
      const along: Array<{ at: number; heading: Vec; ground: number }> = [];
      let walked = 0;
      for (let i = 0; i + 1 < pts.length && walked <= 20_000; i++) {
        const len = metersBetween(pts[i]!, pts[i + 1]!);
        if (len < 1e-6) continue;
        const heading = unit(pts[i]!, pts[i + 1]!);
        const n = Math.max(1, Math.ceil(len / 250));
        for (let s = 0; s < n; s++) {
          const x = pts[i]![0] + ((pts[i + 1]![0] - pts[i]![0]) * s) / n;
          const y = pts[i]![1] + ((pts[i + 1]![1] - pts[i]![1]) * s) / n;
          const [lon, lat] = mercatorNormalizedToLonLat(x, y);
          along.push({ at: walked + (len * s) / n, heading, ground: groundElevationAt(world, lon, lat) });
        }
        walked += len;
      }
      // Every 5 km window in the first 20 km whose ground stays under 40 m (the flat ground the spec
      // names out of Bixian) turns at most 10° net.
      let flatWindows = 0;
      for (let i = 0; i < along.length; i++) {
        const j = along.findIndex((p) => p.at >= along[i]!.at + 5000);
        if (j < 0 || along[j]!.at > 20_000) break;
        if (along.slice(i, j + 1).some((p) => p.ground >= 40)) continue;
        flatWindows++;
        const turn = angleDeg(along[i]!.heading, along[j]!.heading);
        if (turn > 10) swings.push(`${leg} leg: ${(along[i]!.at / 1000).toFixed(2)}–${(along[j]!.at / 1000).toFixed(2)} km turns ${turn.toFixed(1)}°`);
      }
      expect(flatWindows).toBeGreaterThan(0);
    }
    expect(swings).toEqual([]);
  });

  it('no drawn curve is tighter than its class minimum radius', () => {
    const tight: string[] = [];
    for (const [leg, { points: p }] of bothLegs()) for (let i = 1; i + 1 < p.length; i++) {
      const a = metersBetween(p[i - 1]!, p[i]!);
      const b = metersBetween(p[i]!, p[i + 1]!);
      const c = metersBetween(p[i - 1]!, p[i + 1]!);
      // Twice the triangle's area, from its sides (Heron), gives the circumradius abc / 4K.
      const s = (a + b + c) / 2;
      const area = Math.sqrt(Math.max(0, s * (s - a) * (s - b) * (s - c)));
      if (area < 1e-6) continue;
      const radius = (a * b * c) / (4 * area);
      if (radius < MAIN_MIN_RADIUS_M - 0.5) tight.push(`${leg} leg, at point ${i}: ${radius.toFixed(0)} m`);
    }
    expect(tight).toEqual([]);
  });

  it('the line holds the ruling gradient on the ground outside its tunnels', () => {
    for (const [, a] of bothLegs()) expect(drawnGradesOnGround({ ...world, routes: [asRoute(a)] }, RULING, EARTHWORKS)).toEqual([]);
  });

  it("a line leaves and arrives within its stations' heading tolerance", () => {
    expect(faced).not.toBeNull();
    const p = faced!.points;
    const arrives = unit(p[p.length - 1]!, p[p.length - 2]!);
    // Huashan keeps no heading; Bixian's is its axis.
    expect(facedQuery.from.heading).toBeNull();
    expect(angleDeg(arrives, facedQuery.to.heading!)).toBeLessThanOrEqual(facedQuery.to.toleranceDeg + 1e-6);
  });

  it('a band with no legal line gives null, not a line through centres', () => {
    const band = new Uint8Array(world.mesh.cellCount);
    band[huashan.cellId] = 1;
    band[bixian.cellId] = 1;
    expect(layAlignment(legQuery(huashan, bixian, band))).toBeNull();
  });

  it('a leg across a short strait within the bridge limit is laid, and one over the limit gives null', () => {
    const { mesh } = world;
    // Standing rule: a line may bridge at most bridgeMaxWaterKm of water.
    const limit = RAILWAY_ENGINEERING_RULES.bridgeMaxWaterKm * 1000;
    const neighbours = (a: number, b: number): boolean => {
      for (let k = mesh.cellNeighborOffsets[a]!; k < mesh.cellNeighborOffsets[a + 1]!; k++) if (mesh.cellNeighborIds[k] === b) return true;
      return false;
    };
    const centre = (c: number): { lon: number; lat: number } => ({ lon: mesh.cellLon[c]!, lat: mesh.cellLat[c]! });
    /** Water along the straight between two points, as stage 1 measures a span: wet samples 250 m apart; and the land cells it passes. */
    const along = (a: { lon: number; lat: number }, b: { lon: number; lat: number }): { water: number[]; land: Set<number> } => {
      const len = haversineMeters(a.lon, a.lat, b.lon, b.lat, R);
      const n = Math.max(1, Math.ceil(len / 250));
      const water: number[] = [];
      const land = new Set<number>();
      let run = 0;
      let hint = findNearestCell(mesh, a.lon, a.lat, 0);
      for (let i = 0; i <= n; i++) {
        hint = findNearestCell(mesh, a.lon + ((b.lon - a.lon) * i) / n, a.lat + ((b.lat - a.lat) * i) / n, hint);
        if (isDryLandCell(world, hint)) {
          land.add(hint);
          if (run > 0) water.push(run);
          run = 0;
        } else run += len / n;
      }
      if (run > 0) water.push(run);
      return { water, land };
    };
    /** Least distance between the outlines of two cells, metres (local plane). */
    const gap = (a: number, b: number): number => {
      const kx = (Math.cos((mesh.cellLat[a]! * Math.PI) / 180) * Math.PI * R) / 180;
      const ky = (Math.PI * R) / 180;
      const outline = (c: number): Vec[] => {
        const out: Vec[] = [];
        for (let k = mesh.cellVertexOffsets[c]!; k < mesh.cellVertexOffsets[c + 1]!; k++) {
          const v = mesh.cellVertexIds[k]!;
          out.push([mesh.vertexLon[v]! * kx, mesh.vertexLat[v]! * ky]);
        }
        return out;
      };
      const toSegment = (p: Vec, s0: Vec, s1: Vec): number => {
        const dx = s1[0] - s0[0];
        const dy = s1[1] - s0[1];
        const t = Math.max(0, Math.min(1, ((p[0] - s0[0]) * dx + (p[1] - s0[1]) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(p[0] - s0[0] - t * dx, p[1] - s0[1] - t * dy);
      };
      const P = outline(a);
      const Q = outline(b);
      let best = Infinity;
      for (const p of P) for (let i = 0; i < Q.length; i++) best = Math.min(best, toSegment(p, Q[i]!, Q[(i + 1) % Q.length]!));
      for (const p of Q) for (let i = 0; i < P.length; i++) best = Math.min(best, toSegment(p, P[i]!, P[(i + 1) % P.length]!));
      return best;
    };
    // Pairs of land cells, not neighbours, either side of one water cell, the first by id: a strait
    // whose straight crossing is within the limit, and one whose shores are everywhere further apart.
    let short: [number, number] | undefined;
    let long: [number, number] | undefined;
    for (let u = 0; u < mesh.cellCount && !(short && long); u++) {
      if (!isDryLandCell(world, u)) continue;
      for (let k = mesh.cellNeighborOffsets[u]!; k < mesh.cellNeighborOffsets[u + 1]!; k++) {
        const water = mesh.cellNeighborIds[k]!;
        if (isDryLandCell(world, water)) continue;
        for (let k2 = mesh.cellNeighborOffsets[water]!; k2 < mesh.cellNeighborOffsets[water + 1]!; k2++) {
          const x = mesh.cellNeighborIds[k2]!;
          if (x <= u || !isDryLandCell(world, x) || neighbours(u, x)) continue;
          if (!short) {
            const crossing = along(centre(u), centre(x));
            if (crossing.water.length === 1 && crossing.water[0]! <= limit && [...crossing.land].every((c) => c === u || c === x)) short = [u, x];
          }
          if (!long && gap(u, x) > limit) long = [u, x];
        }
      }
    }
    expect(short).toBeDefined();
    expect(long).toBeDefined();
    /** A leg between two cell centres, the band only those two cells: the line must bridge the water between. */
    const leg = ([u, x]: [number, number]): Alignment | null => {
      const band = new Uint8Array(mesh.cellCount);
      band[u] = 1;
      band[x] = 1;
      const end = (c: number): AlignmentEnd => ({ ...centre(c), heading: null, toleranceDeg: THROUGH_TURN_DEG });
      return layAlignment({ state: world, band, from: end(u), to: end(x), lineClass: 'main', cellAllowed: () => true, crossesTrack: () => false, tunnel: tunnelRulesOf(world) });
    };
    const bridged = leg(short!);
    expect(bridged).not.toBeNull();
    // The water the drawn line crosses, run by run across its pieces.
    const runs: number[] = [];
    let run = 0;
    for (let i = 0; i + 1 < bridged!.points.length; i++) {
      const [lon0, lat0] = mercatorNormalizedToLonLat(bridged!.points[i]![0], bridged!.points[i]![1]);
      const [lon1, lat1] = mercatorNormalizedToLonLat(bridged!.points[i + 1]![0], bridged!.points[i + 1]![1]);
      const len = haversineMeters(lon0, lat0, lon1, lat1, R);
      const n = Math.max(1, Math.ceil(len / 250));
      for (let s = i === 0 ? 0 : 1; s <= n; s++) {
        const c = findNearestCell(mesh, lon0 + ((lon1 - lon0) * s) / n, lat0 + ((lat1 - lat0) * s) / n, short![0]);
        if (isDryLandCell(world, c)) {
          if (run > 0) runs.push(run);
          run = 0;
        } else run += len / n;
      }
    }
    // No assertion here reads drawnGradesOnGround, which takes the ground over water as 0 m rather than a bridge's deck.
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.filter((r) => r > limit)).toEqual([]);
    expect(leg(long!)).toBeNull();
  });

  it('a station whose heading points to sea leaves on the land side within tolerance, or the leg is null', () => {
    const { mesh } = world;
    const waterNeighbours = (c: number): number[] => {
      const out: number[] = [];
      for (let k = mesh.cellNeighborOffsets[c]!; k < mesh.cellNeighborOffsets[c + 1]!; k++) {
        if (!isDryLandCell(world, mesh.cellNeighborIds[k]!)) out.push(mesh.cellNeighborIds[k]!);
      }
      return out;
    };
    // A station at the water's edge, and the nearest town 40 km or more away over dry land.
    let coast: Settlement | undefined;
    let inland: Settlement | undefined;
    for (const s of [...world.settlements].sort((a, b) => a.id - b.id)) {
      if (!isDryLandCell(world, s.cellId) || waterNeighbours(s.cellId).length === 0) continue;
      const far = world.settlements
        .filter((o) => o.id !== s.id && haversineMeters(s.lon, s.lat, o.lon, o.lat, R) >= 40_000 && haversineMeters(s.lon, s.lat, o.lon, o.lat, R) <= 90_000)
        .filter((o) => cellsOnStraight(s, o).every((c) => isDryLandCell(world, c)))
        .sort((a, b) => haversineMeters(s.lon, s.lat, a.lon, a.lat, R) - haversineMeters(s.lon, s.lat, b.lon, b.lat, R) || a.id - b.id);
      if (far.length) {
        coast = s;
        inland = far[0]!;
        break;
      }
    }
    expect(coast).toBeDefined();
    const band = bandAround(cellsOnStraight(coast!, inland!), 2);
    // The station's heading points out to sea: towards the middle of its water neighbours.
    const water = waterNeighbours(coast!.cellId);
    const sea: Vec = [0, 0];
    for (const c of water) {
      const [x, y] = lonLatToMercatorNormalized(mesh.cellLon[c]!, mesh.cellLat[c]!);
      sea[0] += x / water.length;
      sea[1] += y / water.length;
    }
    const seaward: AlignmentEnd = { lon: coast!.lon, lat: coast!.lat, heading: unit(merc(coast!), sea), toleranceDeg: toleranceOf(coast!) };
    const toSea = layAlignment(legQuery(coast!, inland!, band, seaward));
    if (toSea !== null) {
      expect(angleDeg(unit(toSea.points[0]!, toSea.points[1]!), seaward.heading!)).toBeLessThanOrEqual(seaward.toleranceDeg + 1e-6);
      expect(toSea.cells.filter((c) => !isDryLandCell(world, c))).toEqual([]);
    }
    // The same leg facing its other end is laid: the null above is the heading's doing.
    expect(layAlignment(legQuery(coast!, inland!, band))).not.toBeNull();
  });
});
