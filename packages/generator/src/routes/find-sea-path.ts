// `findSeaPath`, `polylineLengthMeters`, `shortestLandNetworkDistance`.
import { haversineMeters } from '../det-geo.js';
import { detCos } from '../det-math.js';
import { MinHeap } from '../min-heap.js';
import { createRouteSearchScratch, getRouteSpatialCache, isOceanCell, type RouteSearchScratch } from '../road-graph.js';
import { DEG_TO_RAD } from './land-clearance-at.js';
import { resolveSettlementHarbor } from './resolve-settlement-harbor.js';
import { findSafeOceanCrossing, type ResolvedHarbor } from './segment-stays-ocean.js';
import type { Settlement, WorldState } from '@fantasy-maps/core';

export function findSeaPath(
  state: WorldState,
  fromSettlement: Settlement,
  toSettlement: Settlement,
  existingSeaEdges: Set<string>,
  maxMeters: number = Infinity,
  scratch?: RouteSearchScratch,
  startOceansOverride?: readonly number[],
  goalOceansOverride?: readonly number[],
  harborCache?: Map<number, ResolvedHarbor | null>,
): { oceanPath: number[]; lengthMeters: number } | null {
  const { meta, mesh, cells } = state;
  const startOceans = startOceansOverride ?? resolveSettlementHarbor(state, fromSettlement, harborCache)?.oceanCells ?? [];
  const goalOceans = goalOceansOverride ?? resolveSettlementHarbor(state, toSettlement, harborCache)?.oceanCells ?? [];
  if (startOceans.length === 0 || goalOceans.length === 0) return null;

  const spatial = getRouteSpatialCache(state);
  const goalSet = new Set<number>(goalOceans);
  const n = mesh.cellCount;
  const activeScratch = scratch ?? createRouteSearchScratch(n);
  const gen = ++activeScratch.gen;
  const { gScore, rawMeters, cameFrom, closed, stamp } = activeScratch;

  const cosMinLat = Math.min(
    detCos(fromSettlement.lat * DEG_TO_RAD),
    detCos(toSettlement.lat * DEG_TO_RAD),
  );
  const heuristicFactor = DEG_TO_RAD * meta.planetRadiusMeters * 0.9 * 0.10;

  const open = new MinHeap();
  for (const sc of startOceans) {
    const entryDist = haversineMeters(
      fromSettlement.lon,
      fromSettlement.lat,
      mesh.cellLon[sc]!,
      mesh.cellLat[sc]!,
      meta.planetRadiusMeters,
    );
    if (entryDist > maxMeters) continue;
    stamp[sc] = gen;
    closed[sc] = 0;
    cameFrom[sc] = -1;
    gScore[sc] = entryDist * 0.5;
    rawMeters[sc] = entryDist;
    open.push(sc, gScore[sc]!);
  }

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (goalSet.has(cur)) {
      const oceanPath = [cur];
      let step = cur;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        oceanPath.push(step);
      }
      oceanPath.reverse();
      const exitDist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        toSettlement.lon,
        toSettlement.lat,
        meta.planetRadiusMeters,
      );
      return { oceanPath, lengthMeters: rawMeters[cur]! + exitDist };
    }

    if (stamp[cur] === gen && closed[cur]) continue;
    stamp[cur] = gen;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const curM = rawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (stamp[nb] === gen && closed[nb]) continue;
      if (!isOceanCell(state, nb)) continue;
      if (!findSafeOceanCrossing(state, cur, nb)) continue;

      const dist = spatial.halfEdgeDistMeters[i]!;
      if (curM + dist > maxMeters) continue;
      const shelfDiscount = cells.elevationMeters[nb]! > -600 ? 0.85 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const laneDiscount = existingSeaEdges.has(edgeKey) ? 0.12 : 1.0;

      const tentativeG = curG + dist * shelfDiscount * laneDiscount;
      const bestNbG = stamp[nb] === gen ? gScore[nb]! : Infinity;
      if (tentativeG < bestNbG) {
        stamp[nb] = gen;
        closed[nb] = 0;
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        rawMeters[nb] = curM + dist;
        const h =
          Math.hypot(
            (mesh.cellLon[nb]! - toSettlement.lon) * cosMinLat,
            mesh.cellLat[nb]! - toSettlement.lat,
          ) * heuristicFactor;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

export function polylineLengthMeters(coords: Float32Array, radiusMeters: number): number {
  let sum = 0;
  for (let i = 0; i < coords.length - 2; i += 2) {
    sum += haversineMeters(
      coords[i]!,
      coords[i + 1]!,
      coords[i + 2]!,
      coords[i + 3]!,
      radiusMeters,
    );
  }
  return sum;
}

export function shortestLandNetworkDistance(
  adj: Map<number, Array<{ to: number; dist: number }>>,
  fromId: number,
  toId: number,
): number {
  const distMap = new Map<number, number>([[fromId, 0]]);
  const heap = new MinHeap();
  heap.push(fromId, 0);

  while (heap.size > 0) {
    const top = heap.pop()!;
    if (top.id === toId) return top.key;
    if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
    const links = adj.get(top.id);
    if (!links) continue;
    for (const link of links) {
      const next = top.key + link.dist;
      if (next < (distMap.get(link.to) ?? Infinity)) {
        distMap.set(link.to, next);
        heap.push(link.to, next);
      }
    }
  }
  return Infinity;
}
