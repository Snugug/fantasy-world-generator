// `findMeshPath`, `collectSettlementHinterland`, `computeDryLandComponents`.
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { getSharedVoronoiEdge } from '../voronoi-geom.js';
import type { PlanarRoadGraphState } from './compute-delaunay-and-urquhart-edges.js';
import {
  createRouteSearchScratch,
  DEG_TO_RAD,
  getRouteSpatialCache,
  isDryLandCell,
  type RouteSearchScratch,
} from './get-route-spatial-cache.js';
import { hasDryCellCrossing, type MeshPathResult } from './smooth-single-road-chain-coords.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

/**
 * A* over dry cells. `edgeCost` returns Infinity to forbid a step. Never crosses an
 * existing road segment except at a shared cell (uses roadGraph.wouldCrossExisting).
 * `minCostPerMeter` is the admissible heuristic scale (the lowest value `edgeCost`
 * can return per metre).
 */
export function findMeshPath(
  state: WorldState,
  startCell: number,
  goalCell: number,
  roadGraph: PlanarRoadGraphState,
  edgeCost: (u: number, v: number, halfEdgeIndex: number) => number,
  opts: { minCostPerMeter: number; maxRawMeters?: number; maxCost?: number; scratch?: RouteSearchScratch },
): MeshPathResult | null {
  const { meta, mesh } = state;
  // With `maxCost`, a step is dropped when its cost so far plus the (admissible) heuristic exceeds it,
  // so the search returns null when no path costs at most `maxCost`.
  const maxCost = opts.maxCost ?? Infinity;
  if (!isDryLandCell(state, startCell) || !isDryLandCell(state, goalCell)) return null;
  if (startCell === goalCell) return null;

  const maxRawMeters = opts.maxRawMeters ?? Infinity;
  const spatial = getRouteSpatialCache(state);
  const activeScratch = opts.scratch ?? createRouteSearchScratch(mesh.cellCount);
  const gen = ++activeScratch.gen;
  const { gScore, rawMeters: scratchRawMeters, cameFrom, closed, stamp } = activeScratch;
  const toGoal = (activeScratch.toGoal ??= new Float64Array(mesh.cellCount));
  const toGoalStamp = (activeScratch.toGoalStamp ??= new Uint32Array(mesh.cellCount));
  const noSettlements: ReadonlyMap<number, Settlement> = new Map();

  stamp[startCell] = gen;
  gScore[startCell] = 0;
  scratchRawMeters[startCell] = 0;
  cameFrom[startCell] = -1;
  closed[startCell] = 0;

  const open = new MinHeap();
  open.push(startCell, 0);

  const goalLon = mesh.cellLon[goalCell]!;
  const goalLat = mesh.cellLat[goalCell]!;
  const heuristicFactor = DEG_TO_RAD * meta.planetRadiusMeters * opts.minCostPerMeter;

  while (open.size > 0) {
    const cur = open.pop()!.id;
    const curG = gScore[cur]!;

    if (cur === goalCell) {
      const path = [goalCell];
      let step = goalCell;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        path.push(step);
      }
      path.reverse();
      return { path, cost: curG, rawMeters: scratchRawMeters[goalCell]! };
    }

    if (stamp[cur] === gen && closed[cur]) continue;
    stamp[cur] = gen;
    closed[cur] = 1;

    const curRaw = scratchRawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (stamp[nb] === gen && closed[nb]) continue;
      if (!isDryLandCell(state, nb)) continue;
      let dc = roadGraph.dryHalfEdge[i]!;
      if (dc === 0) {
        dc = hasDryCellCrossing(state, cur, nb, noSettlements) ? 1 : -1;
        roadGraph.dryHalfEdge[i] = dc;
      }
      if (dc < 0) continue;
      if (roadGraph.wouldCrossExisting(cur, nb)) continue;

      const tentativeRaw = curRaw + spatial.halfEdgeDistMeters[i]!;
      const nbLat = mesh.cellLat[nb]!;
      const nbLon = mesh.cellLon[nb]!;
      if (maxRawMeters < Infinity) {
        // The straight way on from a cell is the same from whichever neighbour it is reached: kept for this search.
        let remStraight: number;
        if (toGoalStamp[nb] === gen) remStraight = toGoal[nb]!;
        else {
          remStraight = haversineMeters(nbLon, nbLat, goalLon, goalLat, meta.planetRadiusMeters) * 0.985;
          toGoal[nb] = remStraight;
          toGoalStamp[nb] = gen;
        }
        if (tentativeRaw + remStraight > maxRawMeters) continue;
      }

      const stepCost = edgeCost(cur, nb, i);
      if (!Number.isFinite(stepCost)) continue;
      const tentativeG = curG + stepCost;
      const bestNbG = stamp[nb] === gen ? gScore[nb]! : Infinity;
      if (tentativeG < bestNbG) {
        const cosUpper = detCos(
          Math.min(89.9, Math.max(Math.abs(nbLat), Math.abs(goalLat))) * DEG_TO_RAD,
        );
        const h = Math.hypot((nbLon - goalLon) * cosUpper, nbLat - goalLat) * heuristicFactor;
        if (tentativeG + h > maxCost) continue;
        stamp[nb] = gen;
        closed[nb] = 0;
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        scratchRawMeters[nb] = tentativeRaw;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

/**
 * Two-ring dry-land Voronoi hinterland of a settlement cell on the same landmass, plus the
 * count of its immediate neighbours that are open ocean.
 */
export function collectSettlementHinterland(
  state: WorldState,
  landComp: Int32Array,
  c0: number,
): { ring: Set<number>; coastalEdges: number } {
  const { mesh, cells } = state;
  const comp0 = landComp[c0]!;
  const ring = new Set<number>([c0]);
  const s1 = mesh.cellNeighborOffsets[c0]!;
  const e1 = mesh.cellNeighborOffsets[c0 + 1]!;
  let coastalEdges = 0;
  for (let i = s1; i < e1; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (cells.waterbodyId[nb] === 0) coastalEdges++;
    if (landComp[nb] === comp0 && comp0 >= 0) {
      ring.add(nb);
      const s2 = mesh.cellNeighborOffsets[nb]!;
      const e2 = mesh.cellNeighborOffsets[nb + 1]!;
      for (let j = s2; j < e2; j++) {
        const nb2 = mesh.cellNeighborIds[j]!;
        if (landComp[nb2] === comp0) ring.add(nb2);
      }
    }
  }
  return { ring, coastalEdges };
}

export function computeDryLandComponents(state: WorldState): Int32Array {
  const { mesh } = state;
  const n = mesh.cellCount;
  const comp = new Int32Array(n).fill(-1);
  let nextComp = 0;

  for (let c = 0; c < n; c++) {
    if (comp[c] !== -1 || !isDryLandCell(state, c)) continue;
    const id = nextComp++;
    comp[c] = id;
    const queue = [c];
    for (let q = 0; q < queue.length; q++) {
      const cur = queue[q]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (comp[nb] === -1 && isDryLandCell(state, nb) && getSharedVoronoiEdge(mesh, cur, nb)) {
          comp[nb] = id;
          queue.push(nb);
        }
      }
    }
  }
  return comp;
}
