import { DEFAULT_TRAVEL_SPEEDS_KMH, haversineMeters, type Route, type TravelMode, type WorldState } from '@fantasy-maps/core';
import { isDryLandCell } from '../../src/road-graph.js';
import { findNearestCell } from '../../src/voronoi-geom.js';
import { RAILWAY_ENGINEERING_RULES } from '../../src/index.js';
import { RAIL_PLAN_RULES, railGroundCostOfLine } from '../../src/rail.js';

/**
 * Journeys by the whole transport system at the default speeds (owner ruling 2026-11-19: rail is
 * judged by travel time with the roads and the water, not by its own kilometres).
 */

/** The speed of a route, km/h, at the defaults: land routes by surface, sea and river lanes, rail. */
export function routeSpeedKmh(r: Route): number | null {
  const mode: TravelMode | null =
    r.medium === 'land' ? (r.surface as TravelMode | null) : r.medium === 'sea' || r.medium === 'river' || r.medium === 'rail' ? r.medium : null;
  return mode && mode in DEFAULT_TRAVEL_SPEEDS_KMH ? DEFAULT_TRAVEL_SPEEDS_KMH[mode] : null;
}

/** Hours along a route at its default speed. */
export const routeHours = (r: Route): number => (r.lengthMeters ?? 0) / 1000 / routeSpeedKmh(r)!;

/**
 * Fastest journeys from `from` over `routes`: hours to each settlement reached, and the route each
 * was last reached by (so a journey can be walked back).
 */
export function fastestFrom(routes: readonly Route[], from: number): { hours: Map<number, number>; via: Map<number, Route> } {
  const adj = new Map<number, Array<[number, Route]>>();
  for (const r of routes) {
    if (routeSpeedKmh(r) === null || r.fromSettlementId === r.toSettlementId) continue;
    (adj.get(r.fromSettlementId) ?? adj.set(r.fromSettlementId, []).get(r.fromSettlementId)!).push([r.toSettlementId, r]);
    (adj.get(r.toSettlementId) ?? adj.set(r.toSettlementId, []).get(r.toSettlementId)!).push([r.fromSettlementId, r]);
  }
  const hours = new Map<number, number>([[from, 0]]);
  const via = new Map<number, Route>();
  const done = new Set<number>();
  const heap: Array<[number, number]> = [[0, from]];
  while (heap.length > 0) {
    let k = 0;
    for (let i = 1; i < heap.length; i++) if (heap[i]![0] < heap[k]![0]) k = i;
    const [h, u] = heap.splice(k, 1)[0]!;
    if (done.has(u)) continue;
    done.add(u);
    for (const [v, r] of adj.get(u) ?? []) {
      const nh = h + routeHours(r);
      if (nh < (hours.get(v) ?? Infinity) - 1e-9) {
        hours.set(v, nh);
        via.set(v, r);
        heap.push([nh, v]);
      }
    }
  }
  return { hours, via };
}

/**
 * Rail stretches that are on the fastest journey of none of `pairs` made faster than by road and
 * water alone: for each pair, the fastest journey by the whole system is walked back, and if it is
 * faster than the fastest journey without rail, every rail stretch on it counts as used.
 */
export function railStretchesSavingNoTime(w: WorldState, pairs: ReadonlyArray<{ a: number; b: number }>): Route[] {
  const all = w.routes.filter((r) => routeSpeedKmh(r) !== null);
  const noRail = all.filter((r) => r.medium !== 'rail');
  const used = new Set<number>();
  const bySource = new Map<number, number[]>();
  for (const p of pairs) (bySource.get(p.a) ?? bySource.set(p.a, []).get(p.a)!).push(p.b);
  for (const [a, targets] of [...bySource].sort((x, y) => x[0] - y[0])) {
    const withRail = fastestFrom(all, a);
    const without = fastestFrom(noRail, a);
    for (const b of targets) {
      const h = withRail.hours.get(b);
      if (h === undefined || !(h < (without.hours.get(b) ?? Infinity) - 1e-9)) continue;
      let at = b;
      for (let guard = 0; at !== a && guard < 10_000; guard++) {
        const r = withRail.via.get(at)!;
        if (r.medium === 'rail') used.add(r.id);
        at = r.fromSettlementId === at ? r.toSettlementId : r.fromSettlementId;
      }
    }
  }
  return w.routes.filter((r) => r.medium === 'rail' && !used.has(r.id));
}

/**
 * Whether the straight line between two stations is open ground for rail: on dry land the whole
 * way, past no other settlement, no step between the cells it crosses steeper than the ruling
 * gradient, and crossing no other rail route.
 */
export function straightLineIsOpen(w: WorldState, r: Route, rail: readonly Route[]): boolean {
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const a = byId.get(r.fromSettlementId)!;
  const b = byId.get(r.toSettlementId)!;
  const R = w.meta.planetRadiusMeters;
  const km = haversineMeters(a.lon, a.lat, b.lon, b.lat, R) / 1000;
  const n = Math.max(2, Math.ceil(km / 2));
  const settlementCells = new Map(w.settlements.map((s) => [s.cellId, s.id]));
  const { mesh } = w;
  const ring = (c: number, rings: number): Set<number> => {
    const out = new Set<number>([c]);
    let front = [c];
    for (let k = 0; k < rings; k++) {
      const next: number[] = [];
      for (const u of front)
        for (let he = mesh.cellNeighborOffsets[u]!; he < mesh.cellNeighborOffsets[u + 1]!; he++) {
          const v = mesh.cellNeighborIds[he]!;
          if (!out.has(v)) (out.add(v), next.push(v));
        }
      front = next;
    }
    return out;
  };
  // The planner's own rules for a straight piece (rail.ts pieceOk): away from its stations it keeps
  // two cells from other track and is never beside a town that is not a station (a line calls at a
  // town or keeps clear of it).
  const stationIds = new Set<number>();
  for (const o of rail) stationIds.add(o.fromSettlementId).add(o.toSettlementId);
  const nearStations = new Set<number>();
  for (const s of w.settlements) if (stationIds.has(s.id)) for (const c of ring(s.cellId, 2)) nearStations.add(c);
  const otherTrack = new Set<number>();
  for (const o of rail) if (o !== r) for (const c of o.cellPath ?? []) otherTrack.add(c);
  const ownEnds = new Set<number>([...ring(a.cellId, 1), ...ring(b.cellId, 1)]);
  // Nor within calling distance of a place a line calls at that has no station (pulled straight, the
  // line would pass it without calling: the planner keeps clear, rail.ts pullTight).
  {
    const R0 = w.meta.planetRadiusMeters / 1000;
    const cos0 = Math.cos((a.lat * Math.PI) / 180);
    const xy = (lon: number, lat: number): [number, number] => [(((lon - a.lon) * Math.PI) / 180) * R0 * cos0, (((lat - a.lat) * Math.PI) / 180) * R0];
    const B = xy(b.lon, b.lat);
    const q = B[0] * B[0] + B[1] * B[1];
    for (const s of w.settlements) {
      if (stationIds.has(s.id)) continue;
      const major = s.administrativeTier === 'capital' || (s.population >= RAIL_PLAN_RULES.majorPopulation && s.administrativeTier === 'provincial');
      const calling = s.administrativeTier === 'capital' || s.administrativeTier === 'provincial' || s.population >= RAIL_PLAN_RULES.callPopulation;
      if (!calling) continue;
      const P = xy(s.lon, s.lat);
      const t = q < 1e-9 ? 0 : Math.max(0, Math.min(1, (P[0] * B[0] + P[1] * B[1]) / q));
      if (Math.hypot(P[0] - t * B[0], P[1] - t * B[1]) < (major ? RAIL_PLAN_RULES.majorCallKm : RAIL_PLAN_RULES.callPlanKm)) return false;
    }
  }
  let prev = a.cellId;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const c = findNearestCell(w.mesh, a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t, prev);
    if (c === prev) continue;
    if (!isDryLandCell(w, c)) return false;
    const s = settlementCells.get(c);
    if (s !== undefined && s !== a.id && s !== b.id) return false;
    if (!ownEnds.has(c)) {
      for (const nb of ring(c, 1)) {
        const t2 = settlementCells.get(nb);
        if (t2 !== undefined && !stationIds.has(t2)) return false;
      }
      if (!nearStations.has(c) && [...ring(c, 2)].some((x) => otherTrack.has(x))) return false;
    }
    const run = haversineMeters(w.mesh.cellLon[prev]!, w.mesh.cellLat[prev]!, w.mesh.cellLon[c]!, w.mesh.cellLat[c]!, R);
    if (Math.abs(w.cells.elevationMeters[c]! - w.cells.elevationMeters[prev]!) / Math.max(1, run) > RAILWAY_ENGINEERING_RULES.rulingGradient) return false;
    prev = c;
  }
  // Crossing another rail route: segment intersection in lon/lat, ignoring routes that share a station.
  const cross = (p: number[], q: number[], u: number[], v: number[]): boolean => {
    const d = (x: number[], y: number[], z: number[]): number => (y[0]! - x[0]!) * (z[1]! - x[1]!) - (y[1]! - x[1]!) * (z[0]! - x[0]!);
    return d(p, q, u) * d(p, q, v) < 0 && d(u, v, p) * d(u, v, q) < 0;
  };
  for (const o of rail) {
    if (o === r || [o.fromSettlementId, o.toSettlementId].some((id) => id === a.id || id === b.id)) continue;
    for (let k = 0; k + 3 < o.coordinates.length; k += 2) {
      if (cross([a.lon, a.lat], [b.lon, b.lat], [o.coordinates[k]!, o.coordinates[k + 1]!], [o.coordinates[k + 2]!, o.coordinates[k + 3]!])) return false;
    }
  }
  return true;
}

/**
 * Furthest the drawn line of `r` lies from the straight line between its two stations, km. With
 * `throatKm`, the first and last `throatKm` of line (where it leaves each station along the
 * station's axis and curves onto its way: owner ruling 2026-11-22) are left out, and the bow is read
 * against the straight line between where they end.
 */
export function bowKm(w: WorldState, r: Route, throatKm = 0): number {
  if (throatKm > 0) {
    const R0 = w.meta.planetRadiusMeters;
    const c = r.coordinates;
    const n = c.length / 2;
    const along = [0];
    for (let k = 1; k < n; k++) along.push(along[k - 1]! + haversineMeters(c[2 * k - 2]!, c[2 * k - 1]!, c[2 * k]!, c[2 * k + 1]!, R0) / 1000);
    const total = along[n - 1]!;
    if (total <= 3 * throatKm) return 0;
    const i0 = along.findIndex((x) => x >= throatKm);
    let i1 = n - 1;
    while (i1 > 0 && total - along[i1]! < throatKm) i1--;
    if (i1 - i0 < 2) return 0;
    return bowKm(w, { ...r, coordinates: c.slice(2 * i0, 2 * i1 + 2) } as Route);
  }
  const R = w.meta.planetRadiusMeters / 1000;
  const lon0 = r.coordinates[0]!;
  const lat0 = r.coordinates[1]!;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  const xy = (k: number): [number, number] => [(((r.coordinates[k]! - lon0) * Math.PI) / 180) * R * cos, (((r.coordinates[k + 1]! - lat0) * Math.PI) / 180) * R];
  const end = xy(r.coordinates.length - 2);
  const len = Math.hypot(end[0], end[1]);
  let worst = 0;
  for (let k = 0; k < r.coordinates.length; k += 2) {
    const [x, y] = xy(k);
    const off = len > 1e-9 ? Math.abs(x * end[1] - y * end[0]) / len : Math.hypot(x, y);
    if (off > worst) worst = off;
  }
  return worst;
}

/** What one river crossing costs on top of the ground, metres of level line (the planner's bridge, 5 km). */
const RIVER_CROSSING_M = 5_000;

/**
 * Cost on the ground of the line through `pts` (lon, lat pairs), metres of level line: the planner's
 * price (railGroundCostOfLine: length with its high-ground and grade penalties, and climb), and a
 * bridge for every river it crosses. How "dearer on the ground" is read for straightening (owner ruling
 * 2026-11-20: a line is straightened only where that is no dearer on the ground).
 */
export function groundCostMeters(w: WorldState, pts: ArrayLike<number>): number {
  // The planner's own price on the ground (straightening's), and a bridge for every river crossed.
  let cost = railGroundCostOfLine(w, pts);
  // River crossings: segments of the line crossing segments of a river.
  const d = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number): number => (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let k = 0; k + 1 < pts.length; k += 2) {
    minLon = Math.min(minLon, pts[k]!);
    maxLon = Math.max(maxLon, pts[k]!);
    minLat = Math.min(minLat, pts[k + 1]!);
    maxLat = Math.max(maxLat, pts[k + 1]!);
  }
  for (const river of w.rivers) {
    const c = river.coordinates;
    for (let j = 0; j + 3 < c.length; j += 2) {
      const ux = c[j]!;
      const uy = c[j + 1]!;
      const vx = c[j + 2]!;
      const vy = c[j + 3]!;
      if (Math.max(ux, vx) < minLon || Math.min(ux, vx) > maxLon || Math.max(uy, vy) < minLat || Math.min(uy, vy) > maxLat) continue;
      for (let k = 0; k + 3 < pts.length; k += 2) {
        const px = pts[k]!;
        const py = pts[k + 1]!;
        const qx = pts[k + 2]!;
        const qy = pts[k + 3]!;
        if (d(px, py, qx, qy, ux, uy) * d(px, py, qx, qy, vx, vy) < 0 && d(ux, uy, vx, vy, px, py) * d(ux, uy, vx, vy, qx, qy) < 0) cost += RIVER_CROSSING_M;
      }
    }
  }
  return cost;
}

/**
 * Whether the stretch's planned cells all lie on the straight line between its stations (every cell
 * the line passes through, or the cell beside it where the line runs along their shared edge): the
 * plan has it straight, and any bow is the drawing's choice within those cells.
 */
export function plannedStraight(w: WorldState, r: Route): boolean {
  const byId = new Map(w.settlements.map((s) => [s.id, s]));
  const a = byId.get(r.fromSettlementId)!;
  const b = byId.get(r.toSettlementId)!;
  const km = haversineMeters(a.lon, a.lat, b.lon, b.lat, w.meta.planetRadiusMeters) / 1000;
  const n = Math.max(2, Math.ceil(km / 1));
  const crossed = new Set<number>();
  let prev = a.cellId;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    prev = findNearestCell(w.mesh, a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t, prev);
    crossed.add(prev);
  }
  return Array.from(r.cellPath).every((c) => crossed.has(c));
}
