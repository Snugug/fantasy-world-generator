import { haversineMeters, type WorldState } from '@fantasy-maps/core';
import { MODE_COST_PER_TONNE_KM, SURFACE_CHANGE_COST } from './economy-trade.js';
import { buildCost, isBuildableAt, isTrailForbiddenCell, trailCostPerMeter, type LandLink } from './land-network.js';
import { getRouteSpatialCache } from './road-graph.js';

// The exact pre-search gate of the upgrade steps (see `noEdgeCanPay` in road-economy.ts): per-cell
// break-even tonnages and the lowest of them over the cells an upgrade search may reach.

/**
 * Per cell, the lowest weighted tonnage at which building some half-edge into it at `tier` could be
 * cheaper than leaving it as trail: min over half-edges u→c of buildCost / (km × (F − tier mode) +
 * 2 × the largest surface-change cost), since building one edge removes at most the two surface
 * changes at its ends (so this bounds the build-through variant too); F being the
 * trail terrain factor (≥ 1, no reuse discount, no goal exemption, so never lower than the search sees).
 * A cell a new trail may not touch (ice, summit), or next to one, that a road may enter is 0. An edge already at a better
 * surface than trail has a higher break-even than this, so the value is a lower bound for every edge.
 */
const MAX_CHANGE_COST = Math.max(SURFACE_CHANGE_COST.trailRoad, SURFACE_CHANGE_COST.cartPaved);
// These caches hang off the route spatial cache, which is rebuilt whenever the mesh geometry changes
// (rescale and rotate remap a state in place and regenerate its routes).
type SpatialKey = ReturnType<typeof getRouteSpatialCache>;
const breakEvenByState = new WeakMap<SpatialKey, Map<string, Float64Array>>();
function breakEvenTonnes(state: WorldState, tier: 'unpaved-road' | 'paved-road', riverThreshold: number): Float64Array {
  const spatialKey = getRouteSpatialCache(state);
  let byKey = breakEvenByState.get(spatialKey);
  if (!byKey) {
    byKey = new Map();
    breakEvenByState.set(spatialKey, byKey);
  }
  const key = `${tier}:${riverThreshold}`;
  let out = byKey.get(key);
  if (out) return out;
  const { mesh } = state;
  const dist = getRouteSpatialCache(state).halfEdgeDistMeters;
  out = new Float64Array(mesh.cellCount).fill(Infinity);
  const tierMode = MODE_COST_PER_TONNE_KM[tier];
  for (let u = 0; u < mesh.cellCount; u++) {
    for (let i = mesh.cellNeighborOffsets[u]!; i < mesh.cellNeighborOffsets[u + 1]!; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (!isBuildableAt(state, v, tier)) continue;
      const bc = buildCost(state, u, v, i, tier, riverThreshold);
      if (!Number.isFinite(bc)) continue;
      const km = dist[i]! / 1000;
      // Building an edge can also remove at most the two surface changes at its ends. An edge into or
      // out of a cell a new trail may not touch (ice is unbuildable anyway, so this means a summit)
      // has break-even 0 on purpose: an existing trail over a summit cell pays TRAIL_SUMMIT_FACTOR,
      // which makes it slow, and new trail may not be laid there at all, while a graded road within
      // the ruling grade pays neither, so building there can pay at any tonnage.
      const w = isTrailForbiddenCell(state, v) || isTrailForbiddenCell(state, u)
        ? 0
        : bc / (km * (trailCostPerMeter(state, u, v, i, riverThreshold) - tierMode) + 2 * MAX_CHANGE_COST);
      if (w < out[v]!) out[v] = w;
    }
  }
  byKey.set(key, out);
  return out;
}

/**
 * The lowest break-even tonnage of any cell an upgrade search for `link` may reach: the cells c with
 * dist(start, c) + 0.985 × dist(c, goal) ≤ the search's raw-length bound (findMeshPath's own prune),
 * with a little slack for float rounding. Cached per link, tier and bound.
 */
const regionByState = new WeakMap<SpatialKey, Map<string, number>>();
const latIndexByState = new WeakMap<SpatialKey, { cells: Int32Array; lat: Float64Array }>();
/** Cell ids sorted by latitude (ties by id), with their latitudes, for band scans. */
function cellsByLatitude(state: WorldState): { cells: Int32Array; lat: Float64Array } {
  const spatialKey = getRouteSpatialCache(state);
  let idx = latIndexByState.get(spatialKey);
  if (idx) return idx;
  const { mesh } = state;
  const order = Array.from({ length: mesh.cellCount }, (_, c) => c).sort(
    (a, b) => mesh.cellLat[a]! - mesh.cellLat[b]! || a - b,
  );
  idx = { cells: Int32Array.from(order), lat: Float64Array.from(order, (c) => mesh.cellLat[c]!) };
  latIndexByState.set(spatialKey, idx);
  return idx;
}
/** First index whose value is ≥ x in an ascending array. */
function lowerBound(arr: Float64Array, x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
export function regionBreakEven(
  state: WorldState,
  link: LandLink,
  tier: 'unpaved-road' | 'paved-road',
  maxRawMeters: number,
  riverThreshold: number,
): number {
  const spatialKey = getRouteSpatialCache(state);
  let cache = regionByState.get(spatialKey);
  if (!cache) {
    cache = new Map();
    regionByState.set(spatialKey, cache);
  }
  const start = link.cells[0]!;
  const goal = link.cells[link.cells.length - 1]!;
  const key = `${start}:${goal}:${tier}:${maxRawMeters}:${riverThreshold}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const { mesh, meta } = state;
  const R = meta.planetRadiusMeters;
  const limit = maxRawMeters * 1.001 + 1;
  const sLon = mesh.cellLon[start]!;
  const sLat = mesh.cellLat[start]!;
  const gLon = mesh.cellLon[goal]!;
  const gLat = mesh.cellLat[goal]!;
  const latSpanDeg = ((limit / R) * 180) / Math.PI;
  const be = breakEvenTonnes(state, tier, riverThreshold);
  const byLat = cellsByLatitude(state);
  let min = Infinity;
  // Only cells within the latitude band can be within `limit` of the start.
  for (let k = lowerBound(byLat.lat, sLat - latSpanDeg); k < byLat.lat.length; k++) {
    const lat = byLat.lat[k]!;
    if (lat > sLat + latSpanDeg) break;
    const c = byLat.cells[k]!;
    if (be[c]! >= min) continue;
    const lon = mesh.cellLon[c]!;
    const d = haversineMeters(sLon, sLat, lon, lat, R) + 0.985 * haversineMeters(lon, lat, gLon, gLat, R);
    if (d <= limit) min = be[c]!;
  }
  cache.set(key, min);
  return min;
}
