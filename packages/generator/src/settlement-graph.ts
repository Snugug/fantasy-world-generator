import type { Route, WorldState } from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';

export interface GraphEdge {
  toIdx: number;
  routeIdx: number; // -1 for synthetic overland/open-sea fallback
  medium: Route['medium'] | 'overland' | 'open-sea';
  lengthKm: number;
  baseCost: number;
  trade: number;
}

export interface SettlementGraph {
  adj: GraphEdge[][];
  idxById: Map<number, number>;
}

export function isSurfaceRoute(r: Route): boolean {
  return r.toRuralSiteId === undefined && (r.medium === 'land' || r.medium === 'river' || r.medium === 'sea');
}

export function surfaceCostPerKm(r: Route): { perKm: number; fixed: number } {
  if (r.medium === 'sea') return { perKm: 1.8, fixed: 120 };
  if (r.medium === 'river') return { perKm: 1.1, fixed: 0 };
  const surface = r.surfaceBeforeRail ?? r.surface;
  if (surface === 'paved-road') return { perKm: 1.0, fixed: 0 };
  if (surface === 'unpaved-road') return { perKm: 1.5, fixed: 0 };
  return { perKm: 2.5, fixed: 0 };
}

export function transitCostPerKm(r: Route): { perKm: number; fixed: number } {
  if (r.medium === 'rail') return { perKm: 0.55, fixed: 15 };
  if (r.medium === 'airship') return { perKm: 0.35, fixed: 45 };
  if (r.medium === 'teleportation') return { perKm: 0.02, fixed: 35 };
  return surfaceCostPerKm(r);
}

/** Lazily computes connected dry-land components only if at least one settlement lacks routes. */
function computeDryLandComponents(state: WorldState): Int32Array {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const comp = new Int32Array(n);
  comp.fill(-1);
  const queue = new Int32Array(n);
  let nextComp = 0;

  for (let start = 0; start < n; start++) {
    if (comp[start] !== -1) continue;
    if (cells.elevationMeters[start]! < 0 || cells.waterbodyId[start] !== -1) continue;
    const cid = nextComp++;
    comp[start] = cid;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    while (head < tail) {
      const c = queue[head++]!;
      const s = mesh.cellNeighborOffsets[c]!;
      const e = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (comp[nb] !== -1) continue;
        if (cells.elevationMeters[nb]! < 0 || cells.waterbodyId[nb] !== -1) continue;
        comp[nb] = cid;
        queue[tail++] = nb;
      }
    }
  }
  return comp;
}

/**
 * Builds an undirected weighted settlement adjacency graph over either Phase 1 pre-industrial
 * routes (`includeTransit = false`, using `surfaceBeforeRail ?? surface`) or all active routes.
 */
export function buildSettlementGraph(state: WorldState, includeTransit: boolean): SettlementGraph {
  const { settlements, routes, meta } = state;
  const count = settlements.length;
  const adj: GraphEdge[][] = Array.from({ length: count }, () => []);
  const idxById = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    idxById.set(settlements[i]!.id, i);
  }

  for (let ri = 0; ri < routes.length; ri++) {
    const r = routes[ri]!;
    if (!includeTransit && !isSurfaceRoute(r)) continue;
    const u = idxById.get(r.fromSettlementId);
    const v = idxById.get(r.toSettlementId);
    if (u === undefined || v === undefined || u === v) continue;
    const su = settlements[u]!;
    const sv = settlements[v]!;
    const lengthKm = Math.max(
      1,
      (r.lengthMeters ?? haversineMeters(su.lon, su.lat, sv.lon, sv.lat, meta.planetRadiusMeters)) / 1000,
    );
    const { perKm, fixed } = includeTransit ? transitCostPerKm(r) : surfaceCostPerKm(r);
    const trade = Math.max(0, Math.min(1, r.traffic.trade || 0));
    const trafficDiscount = 1 / (1 + 0.85 * trade);
    const baseCost = (lengthKm * perKm + fixed) * trafficDiscount;
    adj[u]!.push({ toIdx: v, routeIdx: ri, medium: r.medium, lengthKm, baseCost, trade });
    adj[v]!.push({ toIdx: u, routeIdx: ri, medium: r.medium, lengthKm, baseCost, trade });
  }

  // Only scan landmass components if any settlement has degree 0
  let hasIsolated = false;
  for (let i = 0; i < count; i++) {
    if (adj[i]!.length === 0) {
      hasIsolated = true;
      break;
    }
  }
  if (hasIsolated && count > 1) {
    const comp = computeDryLandComponents(state);
    for (let i = 0; i < count; i++) {
      if (adj[i]!.length > 0) continue;
      const si = settlements[i]!;
      const ci = comp[si.cellId] ?? -1;
      const sameLand: Array<{ idx: number; km: number }> = [];
      let bestCrossIdx = -1;
      let bestCrossKm = Infinity;
      for (let j = 0; j < count; j++) {
        if (i === j) continue;
        const sj = settlements[j]!;
        const km = Math.max(1, haversineMeters(si.lon, si.lat, sj.lon, sj.lat, meta.planetRadiusMeters) / 1000);
        if (ci >= 0 && comp[sj.cellId] === ci) {
          sameLand.push({ idx: j, km });
        } else if (km < bestCrossKm) {
          bestCrossKm = km;
          bestCrossIdx = j;
        }
      }
      sameLand.sort((a, b) => a.km - b.km);
      const links = sameLand.slice(0, 2);
      for (const link of links) {
        const baseCost = link.km * 4.5;
        adj[i]!.push({ toIdx: link.idx, routeIdx: -1, medium: 'overland', lengthKm: link.km, baseCost, trade: 0 });
        adj[link.idx]!.push({ toIdx: i, routeIdx: -1, medium: 'overland', lengthKm: link.km, baseCost, trade: 0 });
      }
      if (links.length === 0 && bestCrossIdx >= 0) {
        const baseCost = bestCrossKm * 18.0 + 300;
        adj[i]!.push({ toIdx: bestCrossIdx, routeIdx: -1, medium: 'open-sea', lengthKm: bestCrossKm, baseCost, trade: 0 });
        adj[bestCrossIdx]!.push({ toIdx: i, routeIdx: -1, medium: 'open-sea', lengthKm: bestCrossKm, baseCost, trade: 0 });
      }
    }
  }

  return { adj, idxById };
}
