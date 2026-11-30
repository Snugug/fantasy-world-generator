// Stretches of drawn track on no faster journey of two places that trade.
import { MinHeap } from '../min-heap.js';
import { coordinateMeters, type DrawnReadings } from './drawn-readings.js';
import { DEFAULT_TRAVEL_SPEEDS_KMH, type Route, type WorldState } from '@fantasy-maps/core';

/**
 * Rail stretches (as `a:b` station ids, a < b) on the fastest journey of none of `pairs` made faster
 * than by road and water alone, over `routes` (land, water and rail) at the default speeds (owner
 * ruling 2026-11-19: rail is judged by travel time with the roads and the water).
 */
export function drawnIdleRailStretches(state: WorldState, routes: ReadonlyArray<Route>, pairs: ReadonlyArray<{ a: number; b: number }>, kept?: DrawnReadings): Set<string> {
  const R = state.meta.planetRadiusMeters;
  const speed = (r: Route): number | null => {
    const mode = r.medium === 'land' ? r.surface : r.medium === 'sea' || r.medium === 'river' || r.medium === 'rail' ? r.medium : null;
    return mode && mode in DEFAULT_TRAVEL_SPEEDS_KMH ? DEFAULT_TRAVEL_SPEEDS_KMH[mode as keyof typeof DEFAULT_TRAVEL_SPEEDS_KMH] : null;
  };
  const usable: Route[] = [];
  const usableHours: number[] = [];
  let railCount = 0;
  for (const r of routes) {
    if (r.toRuralSiteId !== undefined) continue;
    const v = speed(r);
    if (v === null || r.fromSettlementId === r.toSettlementId) continue;
    usableHours.push(coordinateMeters(r, R, kept) / 1000 / v);
    usable.push(r);
    if (r.medium === 'rail') railCount++;
  }
  if (railCount === 0) return new Set();
  // The places the routes join, numbered in the order of their ids (so the searches below, which
  // take equal times in id order, take them in the same order by number).
  const placeIds: number[] = [];
  {
    const seen = new Set<number>();
    for (const r of usable) {
      for (const id of [r.fromSettlementId, r.toSettlementId]) {
        if (!seen.has(id)) {
          seen.add(id);
          placeIds.push(id);
        }
      }
    }
    placeIds.sort((x, y) => x - y);
  }
  const n = placeIds.length;
  const placeOf = new Map<number, number>();
  for (let i = 0; i < n; i++) placeOf.set(placeIds[i]!, i);
  const fromPlace = new Int32Array(usable.length);
  const toPlace = new Int32Array(usable.length);
  for (let k = 0; k < usable.length; k++) {
    fromPlace[k] = placeOf.get(usable[k]!.fromSettlementId)!;
    toPlace[k] = placeOf.get(usable[k]!.toSettlementId)!;
  }
  /** For each place, its routes in the order given: the place at the other end and the route's index in `usable`. */
  interface Adjacency {
    start: Int32Array;
    to: Int32Array;
    route: Int32Array;
  }
  const adjOf = (rail: boolean): Adjacency => {
    const start = new Int32Array(n + 1);
    for (let k = 0; k < usable.length; k++) {
      if (!rail && usable[k]!.medium === 'rail') continue;
      start[fromPlace[k]! + 1]!++;
      start[toPlace[k]! + 1]!++;
    }
    for (let i = 0; i < n; i++) start[i + 1] = start[i + 1]! + start[i]!;
    const fill = start.slice(0, n);
    const to = new Int32Array(start[n]!);
    const route = new Int32Array(start[n]!);
    for (let k = 0; k < usable.length; k++) {
      if (!rail && usable[k]!.medium === 'rail') continue;
      const a = fromPlace[k]!;
      const b = toPlace[k]!;
      to[fill[a]!] = b;
      route[fill[a]!++] = k;
      to[fill[b]!] = a;
      route[fill[b]!++] = k;
    }
    return { start, to, route };
  };
  const all = adjOf(true);
  const noRail = adjOf(false);
  const done = new Uint8Array(n);
  const heap = new MinHeap();
  /** Fills `hours` (Infinity: not reached) and `via` (the route taken into each place, by index) from place `from`. */
  const fastest = (adj: Adjacency, from: number, hours: Float64Array, via: Int32Array): void => {
    hours.fill(Infinity);
    done.fill(0);
    hours[from] = 0;
    heap.clear();
    heap.push(from, 0);
    for (let u = heap.popId(); u >= 0; u = heap.popId()) {
      if (done[u] === 1) continue;
      done[u] = 1;
      const h = hours[u]!;
      const end = adj.start[u + 1]!;
      for (let e = adj.start[u]!; e < end; e++) {
        const v = adj.to[e]!;
        const k = adj.route[e]!;
        const nh = h + usableHours[k]!;
        if (nh < hours[v]! - 1e-9) {
          hours[v] = nh;
          via[v] = k;
          heap.push(v, nh);
        }
      }
    }
  };
  const used = new Set<Route>();
  const bySource = new Map<number, number[]>();
  for (const p of pairs) (bySource.get(p.a) ?? bySource.set(p.a, []).get(p.a)!).push(p.b);
  const withHours = new Float64Array(n);
  const withVia = new Int32Array(n);
  const withoutHours = new Float64Array(n);
  const withoutVia = new Int32Array(n);
  for (const [aId, targets] of bySource) {
    if (used.size === railCount) break;
    // A place no route joins reaches nothing.
    const a = placeOf.get(aId);
    if (a === undefined) continue;
    fastest(all, a, withHours, withVia);
    let ranNoRail = false;
    for (const bId of targets) {
      const b = placeOf.get(bId);
      if (b === undefined) continue;
      const h = withHours[b]!;
      if (h === Infinity) continue;
      let hasNewRail = false;
      for (let at = b, guard = 0; at !== a && guard < 10_000; guard++) {
        const k = withVia[at]!;
        if (usable[k]!.medium === 'rail' && !used.has(usable[k]!)) {
          hasNewRail = true;
          break;
        }
        at = fromPlace[k] === at ? toPlace[k]! : fromPlace[k]!;
      }
      if (!hasNewRail) continue;
      if (!ranNoRail) {
        fastest(noRail, a, withoutHours, withoutVia);
        ranNoRail = true;
      }
      if (!(h < withoutHours[b]! - 1e-9)) continue;
      for (let at = b, guard = 0; at !== a && guard < 10_000; guard++) {
        const k = withVia[at]!;
        if (usable[k]!.medium === 'rail') used.add(usable[k]!);
        at = fromPlace[k] === at ? toPlace[k]! : fromPlace[k]!;
      }
    }
  }
  const idle = new Set<string>();
  for (const r of usable) if (r.medium === 'rail' && !used.has(r)) idle.add(`${Math.min(r.fromSettlementId, r.toSettlementId)}:${Math.max(r.fromSettlementId, r.toSettlementId)}`);
  return idle;
}
