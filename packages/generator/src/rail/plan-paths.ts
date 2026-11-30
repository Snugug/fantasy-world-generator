import { haversineMeters } from '../det-geo.js';
import { findEngineeredRailPath } from './find-path.js';
import type { RailPlanArgs } from './plan-args.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { RAIL_NETWORK_RULES } from './rules.js';
import type { EngineeredPathResult, RailSearchOptions } from './search-types.js';

/** A leg searched over the mesh, and a path tidied: loops out, shared station pairs reused, turns and hooks measured. */
export function planPaths(args: RailPlanArgs, reportPart: PlanReport, worldPart: PlanWorld) {
  const { memo, state } = args;
  const { mesh } = reportPart;
  const {
    R, avoid, bentThrough, chainByPair, heMetrics, joinedOf, nodeNx, nodeNy, pairKeyOf, railGraph, railScratch, settlementByCell,
    settlementCells, tunnelRules,
  } = worldPart;
  const routeLeg = (
    a: number,
    b: number,
    emergency: boolean,
    how: RailSearchOptions = {},
  ): EngineeredPathResult | null => {
    how.scratch = railScratch;
    how.blockedCell = avoid;
    how.bentThrough = bentThrough;
    how.tunnel = tunnelRules.now;
    let res = findEngineeredRailPath(state, heMetrics, a, b, railGraph.now, settlementCells, how);
    if (!res && emergency) {
      how.allowEmergencyDivide = true;
      res = findEngineeredRailPath(state, heMetrics, a, b, railGraph.now, settlementCells, how);
    }
    return res;
  };
  const removeLoops = (path: ReadonlyArray<number>): number[] => {
    const out: number[] = [];
    const at = new Map<number, number>();
    for (const c of path) {
      const k = at.get(c);
      if (k !== undefined) {
        for (let i = k + 1; i < out.length; i++) at.delete(out[i]!);
        out.length = k + 1;
        continue;
      }
      at.set(c, out.length);
      out.push(c);
    }
    return out;
  };
  /** Stretches between two stations that already have track between them ride that track. */
  const reuseStationPairs = (path: ReadonlyArray<number>): number[] => {
    const out: number[] = [path[0]!];
    let start = 0;
    for (let i = 1; i < path.length; i++) {
      if (!settlementCells.has(path[i]!) && i !== path.length - 1) continue;
      const seg = path.slice(start, i + 1);
      const a = settlementByCell.get(seg[0]!);
      const b = settlementByCell.get(seg[seg.length - 1]!);
      let use = seg;
      if (a && b && a.id !== b.id) {
        const chain = chainByPair.get(pairKeyOf(a.id, b.id));
        if (chain) use = a.id < b.id ? chain : chain.slice().reverse();
      } else if (a && b && a.id === b.id) {
        use = [seg[0]!];
      }
      for (let k = 1; k < use.length; k++) out.push(use[k]!);
      start = i;
    }
    return out;
  };
  const cosOfTurn = (a: number, b: number, c: number): number => {
    const v1x = nodeNx[b]! - nodeNx[a]!;
    const v1y = nodeNy[b]! - nodeNy[a]!;
    const v2x = nodeNx[c]! - nodeNx[b]!;
    const v2y = nodeNy[c]! - nodeNy[b]!;
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 <= 1e-12 || l2 <= 1e-12) return 1;
    return Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
  };
  /**
   * No loop, hairpin or spiral near a station: within `stationApproachCells` of each station on
   * new track `path[lo..hi]`, the straight distance between any two cells is at least
   * `minApproachChordToArc` of the track between them. Returns the index of the station at fault, or -1.
   */
  const hookNearStation = (path: ReadonlyArray<number>, lo: number, hi: number): number => {
    const reach = RAIL_NETWORK_RULES.stationApproachCells;
    const along: number[] = [0];
    for (let i = lo; i < hi; i++) {
      along.push(along[i - lo]! + Math.hypot(nodeNx[path[i + 1]!]! - nodeNx[path[i]!]!, nodeNy[path[i + 1]!]! - nodeNy[path[i]!]!));
    }
    for (let k = lo; k <= hi; k++) {
      if (k !== lo && k !== hi && (!settlementCells.has(path[k]!) || bentThrough.has(path[k]!))) continue;
      const from = Math.max(lo, k - reach);
      const to = Math.min(hi, k + reach);
      for (let p = from; p <= to; p++) {
        for (let q = p + 2; q <= to; q++) {
          const chord = Math.hypot(nodeNx[path[q]!]! - nodeNx[path[p]!]!, nodeNy[path[q]!]! - nodeNy[path[p]!]!);
          if (chord < RAIL_NETWORK_RULES.minApproachChordToArc * (along[q - lo]! - along[p - lo]!)) return k;
        }
      }
    }
    return -1;
  };
  const HOOK = 'hooks near a station';
  /** Stations joined to `id` by one stretch of track. */
  const joinedStations = (id: number): number[] => joinedOf.get(id)?.slice() ?? [];
  const stepMeters = (memo.stepMeters ??= new Float64Array(mesh.cellNeighborIds.length).fill(NaN));
  const cellMeters = (u: number, v: number): number => {
    // Between neighbouring cells (nearly every call) the distance is kept by half-edge.
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let he = mesh.cellNeighborOffsets[u]!; he < e; he++) {
      if (mesh.cellNeighborIds[he] !== v) continue;
      let m = stepMeters[he]!;
      if (m !== m) stepMeters[he] = m = haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
      return m;
    }
    return haversineMeters(mesh.cellLon[u]!, mesh.cellLat[u]!, mesh.cellLon[v]!, mesh.cellLat[v]!, R);
  };
  const meshRing2 = (c: number): number[] => railGraph.now.ringOf(c);
  return { HOOK, cellMeters, cosOfTurn, hookNearStation, joinedStations, meshRing2, routeLeg };
}

export type PlanPaths = ReturnType<typeof planPaths>;
