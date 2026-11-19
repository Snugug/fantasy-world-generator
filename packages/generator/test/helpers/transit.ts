import { DEFAULT_TRAVEL_SPEEDS_KMH, haversineMeters, type Route, type TravelMode, type WorldState } from '@fantasy-maps/core';
import { isDryLandCell } from '../../src/road-graph.js';
import { findNearestCell } from '../../src/voronoi-geom.js';
import { RAILWAY_ENGINEERING_RULES } from '../../src/index.js';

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
export const routeHours = (r: Route): number => r.lengthMeters / 1000 / routeSpeedKmh(r)!;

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
  let prev = a.cellId;
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const c = findNearestCell(w.mesh, a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t, prev);
    if (c === prev) continue;
    if (!isDryLandCell(w, c)) return false;
    const s = settlementCells.get(c);
    if (s !== undefined && s !== a.id && s !== b.id) return false;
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

/** Furthest the drawn line of `r` lies from the straight line between its two stations, km. */
export function bowKm(w: WorldState, r: Route): number {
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
