import { detAcos } from '../det-math.js';
import { edgeKey, unitVec } from './dry-land.js';
import type { PlanPaths } from './plan-paths.js';
import type { PlanReport, PlanWorld } from './plan-world.js';
import { COS_MAX_RUNNING, COS_MAX_STATION, COS_RELAXED_RUNNING, COS_SIDE_BY_SIDE, RAIL_NETWORK_RULES, RAIL_PLAN_RULES } from './rules.js';
import { gradeForbids, REFUSED } from './search-types.js';
import type { Settlement } from '@fantasy-maps/core';

/** What makes a searched line unfit (it wanders, hooks or doubles back), and the corridor a line is searched in. */
export function planDefects(reportPart: PlanReport, worldPart: PlanWorld, pathsPart: PlanPaths) {
  const { mesh } = reportPart;
  const {
    bentThrough, dist, halfEdgeOf, heMetrics, landComp, nodeNx, nodeNy, railGraph, registerPath, settlementByCell, settlementById,
    settlementCells, tunnelRules,
  } = worldPart;
  const { HOOK, cellMeters, cosOfTurn, hookNearStation, joinedStations, meshRing2 } = pathsPart;
  /**
   * Faults of a line as a whole, which no turn limit catches: a stretch of new track between two
   * consecutive stations longer than `maxStretchDetour` times the straight distance between them,
   * and new track running beside other track (within two cells of it, more than
   * `parallelApartCells` cells away along the track, neither cell within two cells of a station).
   */
  const wanders = (path: ReadonlyArray<number>, shared: ReadonlyArray<boolean>): { why: string; at: number } | null => {
    const n = path.length;
    // Stretches.
    {
      let from = -1;
      let meters = 0;
      for (let i = 0; i < n; i++) {
        if (i > 0) meters += cellMeters(path[i - 1]!, path[i]!);
        if (i > 0 && shared[i - 1]) from = -1;
        const town = settlementByCell.get(path[i]!);
        if (!town) continue;
        if (from >= 0) {
          const a = settlementByCell.get(path[from]!)!;
          if (meters > RAIL_NETWORK_RULES.maxStretchDetour * dist(a, town)) return { why: 'winds between two stations', at: from };
        }
        from = i;
        meters = 0;
      }
    }
    // Two lines side by side out of one station: a new stretch may not head for a station that
    // lies within sideBySideDeg of the bearing of a station already joined to this one. Such a
    // place is reached by a branch farther along the existing line.
    {
      const stops: number[] = [];
      for (let i = 0; i < n; i++) if (settlementCells.has(path[i]!)) stops.push(i);
      const bearing = (from: number, to: number): [number, number] =>
        unitVec(nodeNx[to]! - nodeNx[from]!, nodeNy[to]! - nodeNy[from]!);
      for (let k = 0; k + 1 < stops.length; k++) {
        if (shared[stops[k]!]) continue;
        for (const [here, there] of [
          [stops[k]!, stops[k + 1]!],
          [stops[k + 1]!, stops[k]!],
        ] as const) {
          const station = settlementByCell.get(path[here]!)!;
          const toward = bearing(path[here]!, path[there]!);
          for (const otherId of joinedStations(station.id)) {
            const other = settlementById.get(otherId);
            if (!other || other.cellId === path[there]) continue;
            const b = bearing(path[here]!, other.cellId);
            if (toward[0] * b[0] + toward[1] * b[1] > COS_SIDE_BY_SIDE) return { why: 'leaves beside another line', at: here };
          }
        }
      }
    }
    // Running beside other track.
    const byStation = new Set<number>();
    for (const c of path) if (settlementCells.has(c)) for (const r of meshRing2(c)) byStation.add(r);
    const awayFromStations = (c: number): boolean => railGraph.now.stationRing[c] !== 1 && !byStation.has(c);
    const next = new Map<number, number[]>();
    for (let i = 0; i + 1 < n; i++) {
      (next.get(path[i]!) ?? next.set(path[i]!, []).get(path[i]!)!).push(path[i + 1]!);
      (next.get(path[i + 1]!) ?? next.set(path[i + 1]!, []).get(path[i + 1]!)!).push(path[i]!);
    }
    const onPath = new Set(path);
    for (let i = 0; i < n; i++) {
      const c = path[i]!;
      if ((i > 0 && shared[i - 1]) || (i + 1 < n && shared[i]) || !awayFromStations(c)) continue;
      let near: number[] | null = null;
      for (const o of meshRing2(c)) {
        if (o === c || (!onPath.has(o) && !railGraph.now.nodes.has(o)) || !awayFromStations(o)) continue;
        (near ??= []).push(o);
      }
      if (!near) continue;
      // Cells within parallelApartCells along the track, this line and the track already laid together.
      const along = new Set<number>([c]);
      let frontier = [c];
      for (let step = 0; step < RAIL_NETWORK_RULES.parallelApartCells; step++) {
        const out: number[] = [];
        for (const x of frontier) {
          for (const y of next.get(x) ?? []) if (!along.has(y)) (along.add(y), out.push(y));
          for (const y of railGraph.now.nodeNeighbors.get(x) ?? []) if (!along.has(y)) (along.add(y), out.push(y));
        }
        frontier = out;
      }
      if (near.some((o) => !along.has(o))) return { why: 'runs beside another line', at: i };
    }
    return null;
  };
  /**
   * Every rule a line must meet before it is laid, whatever built it (search, calls, splices):
   * new track is dry, within the pass envelope and the ruling gradient, crosses and touches no
   * track outside a station or a junction, fits every station it meets (`admitNewTrack`), runs
   * through stations within the station limit and through open country within the running limit,
   * gets on and off existing track at stations or at junctions in open country, visits no cell
   * twice and makes no hook near a station.
   * Returns what is wrong and where (path index), or null.
   */
  const lineDefect = (path: ReadonlyArray<number>, emergency: boolean): { why: string; at: number } | null => {
    const n = path.length;
    if (n < 2) return { why: 'empty', at: 0 };
    const seen = new Set<number>();
    for (let i = 0; i < n; i++) {
      if (seen.has(path[i]!)) return { why: 'visits a cell twice', at: i };
      seen.add(path[i]!);
    }
    const shared: boolean[] = [];
    for (let i = 0; i + 1 < n; i++) shared.push(railGraph.now.edges.has(edgeKey(path[i]!, path[i + 1]!)));
    for (let i = 1; i + 1 < n; i++) {
      const c = path[i]!;
      const station = settlementCells.has(c);
      if (shared[i - 1] !== shared[i] && !station) {
        // A junction in open country: on a plain cell of track (not already a junction), the branch
        // turning off the track it leaves (or joins) no more than a train turns through a station.
        if ((railGraph.now.nodeNeighbors.get(c)?.size ?? 0) !== 2) return { why: 'joins track at a junction already', at: i };
        if (cosOfTurn(path[i - 1]!, c, path[i + 1]!) < COS_MAX_STATION) return { why: 'leaves track too sharply', at: i };
      }
      if (shared[i - 1] || shared[i]) continue;
      const limit = !station ? COS_RELAXED_RUNNING : bentThrough.has(c) ? COS_MAX_RUNNING : COS_MAX_STATION;
      if (cosOfTurn(path[i - 1]!, c, path[i + 1]!) < limit) {
        return { why: station ? 'turns at a station' : 'turns too sharply', at: i };
      }
    }
    for (let i = 0; i + 1 < n; i++) {
      if (shared[i]) continue;
      const u = path[i]!;
      const v = path[i + 1]!;
      const he = halfEdgeOf(u, v);
      if (he < 0) return { why: 'not neighbours', at: i };
      const vd = heMetrics.ensure(he);
      if (vd === 0 || vd > (emergency ? 2 : 1)) return { why: 'not buildable ground', at: i };
      if (railGraph.now.wouldCrossExisting(he, u, v)) return { why: 'crosses track', at: i };
      // New track touches track only at stations, or at the junction where it leaves or joins it.
      if (railGraph.now.nodes.has(u) && !settlementCells.has(u) && !(i > 0 && shared[i - 1])) return { why: 'touches track', at: i };
      if (railGraph.now.nodes.has(v) && !settlementCells.has(v) && !(i + 1 < n - 1 && shared[i + 1])) return { why: 'touches track', at: i + 1 };
      let cosTurn = 1;
      if (settlementCells.has(u)) {
        const admitted = railGraph.now.admitNewTrack(u, v);
        if (admitted === REFUSED) return { why: 'does not fit the station', at: i };
        if (i === 0 || shared[i - 1]) cosTurn = admitted;
      }
      if (settlementCells.has(v) && railGraph.now.admitNewTrack(v, u) === REFUSED) return { why: 'does not fit the station', at: i + 1 };
      if (i > 0 && !shared[i - 1]) cosTurn = cosOfTurn(path[i - 1]!, u, v);
      const heBefore = i > 0 && !shared[i - 1] ? halfEdgeOf(path[i - 1]!, u) : -1;
      if (gradeForbids(heMetrics, tunnelRules.now, he, heBefore, detAcos(cosTurn))) return { why: 'over the ruling gradient', at: i };
    }
    for (let i = 0; i + 1 < n; ) {
      if (shared[i]) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < n && !shared[j]) j++;
      const hook = hookNearStation(path, i, j);
      if (hook >= 0) return { why: HOOK, at: hook };
      i = j;
    }
    return wanders(path, shared);
  };
  const commit = (path: ReadonlyArray<number>): void => {
    railGraph.now.addPath(path);
    registerPath(path);
    for (const c of path) if (settlementCells.has(c)) railGraph.now.settleAxis(c);
  };
  /** Marks 1 every cell within `width` cells of `path`. */
  const corridorAround = (path: ReadonlyArray<number>, width: number): Uint8Array => {
    const mask = new Uint8Array(mesh.cellCount);
    let frontier: number[] = [];
    for (const c of path) {
      if (mask[c] === 1) continue;
      mask[c] = 1;
      frontier.push(c);
    }
    for (let ring = 0; ring < width; ring++) {
      const next: number[] = [];
      for (const c of frontier) {
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (mask[nb] === 1) continue;
          mask[nb] = 1;
          next.push(nb);
        }
      }
      frontier = next;
    }
    return mask;
  };
  /**
   * Dry cells within reach of `centre` over land: RAIL_PLAN_RULES.attachAreaFactor times as many steps as the
   * nearest of `goalCells` is (and minAttachAreaSteps at least). Null when none can be reached.
   */
  const areaAround = (centre: Settlement, goalCells: ReadonlyMap<number, number>): Uint8Array | null => {
    const mask = new Uint8Array(mesh.cellCount);
    let frontier = [centre.cellId];
    mask[centre.cellId] = 1;
    let limit = Infinity;
    for (let depth = 1; frontier.length > 0 && depth <= limit; depth++) {
      const nextFrontier: number[] = [];
      for (const c of frontier) {
        const e = mesh.cellNeighborOffsets[c + 1]!;
        for (let k = mesh.cellNeighborOffsets[c]!; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (mask[nb] === 1 || landComp[nb]! < 0) continue;
          mask[nb] = 1;
          nextFrontier.push(nb);
          if (limit === Infinity && goalCells.has(nb)) {
            limit = Math.max(RAIL_PLAN_RULES.minAttachAreaSteps, Math.ceil(RAIL_PLAN_RULES.attachAreaFactor * depth));
          }
        }
      }
      frontier = nextFrontier;
    }
    return limit === Infinity ? null : mask;
  };
  return { commit, corridorAround, lineDefect };
}

export type PlanDefects = ReturnType<typeof planDefects>;
