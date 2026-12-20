// `buildVoronoiTopology`, `vertexPairHash`, `chaikinOpenKeepEndpoints`, `chaikinClosedLoop`, `BoundaryEdge`, `SmoothedChain` and what goes with them.
import { chaikinClosedLoop, chaikinOpenKeepEndpoints, vertexPairHash } from './chaikin-helpers.js';
import { clamp, type Point2D, type VoronoiTopology } from './group-rings-into-polygons.js';
import {
  collectCcwCellVertices,
  displaceShorelineVertices,
  VoronoiEdgeTable,
} from './voronoi-edge-table.js';
import type { WorldState } from '@fantasy-maps/core';

const voronoiTopologyCache = new WeakMap<WorldState, VoronoiTopology>();

export function buildVoronoiTopology(state: WorldState): VoronoiTopology {
  const cached = voronoiTopologyCache.get(state);
  if (cached) return cached;
  const { meta, mesh, cells } = state;
  const vCount = mesh.vertexCount;
  const table = new VoronoiEdgeTable(vCount, mesh.cellCount);

  const touchesDryLand = new Uint8Array(vCount);
  const sumWaterLon = new Float64Array(vCount);
  const sumWaterLat = new Float64Array(vCount);
  const waterCnt = new Uint16Array(vCount);
  const vids: number[] = [];

  for (let c = 0; c < mesh.cellCount; c++) {
    if (!collectCcwCellVertices(mesh, c, vids)) continue;

    const wid = cells.waterbodyId[c]!;
    const isLake = wid >= 1;
    const isDryLand = cells.elevationMeters[c]! >= 0 && wid === -1;
    const isOcean = !isDryLand && !isLake;
    const cLon = mesh.cellLon[c]!;
    const cLat = mesh.cellLat[c]!;

    const kLen = vids.length;
    for (let k = 0; k < kLen; k++) {
      const u = vids[k]!;
      const v = vids[(k + 1) % kLen]!;
      if (u === v) continue;
      table.recordHalfEdge(u, v, c);

      if (isDryLand || isLake) {
        touchesDryLand[u] = 1;
      } else if (isOcean) {
        sumWaterLon[u] = sumWaterLon[u]! + cLon;
        sumWaterLat[u] = sumWaterLat[u]! + cLat;
        waterCnt[u] = waterCnt[u]! + 1;
      }
    }
  }

  const { dispLon, dispLat, onMapBound } = displaceShorelineVertices(
    mesh, meta.bounds, touchesDryLand, sumWaterLon, sumWaterLat, waterCnt,
  );
  const edgeCount = table.edgeCount;
  const topo: VoronoiTopology = {
    vStride: table.vStride,
    edgeCount,
    edgeU: table.edgeU.subarray(0, edgeCount),
    edgeV: table.edgeV.subarray(0, edgeCount),
    edgeLeft: table.edgeLeft.subarray(0, edgeCount),
    edgeRight: table.edgeRight.subarray(0, edgeCount),
    dispLon,
    dispLat,
    onMapBound,
  };
  voronoiTopologyCache.set(state, topo);
  return topo;
}

export interface BoundaryEdge {
  uMin: number;
  uMax: number;
  cLeft: number;
  cRight: number;
  regL: number;
  regR: number;
  minReg: number;
  maxReg: number;
  isSmoothable: boolean;
  isLandBorder: boolean;
}

export interface SmoothedChain {
  startVid: number;
  endVid: number;
  regLeft: number;
  regRight: number;
  isSmoothable: boolean;
  isLandBorder: boolean;
  isClosedLoop: boolean;
  pts: Array<Point2D>;
}

export function smoothCanonicalInteriorChain(
  state: WorldState,
  topo: VoronoiTopology,
  vids: ReadonlyArray<number>,
  edgeList: ReadonlyArray<BoundaryEdge>,
  isClosedLoop: boolean,
  layerSeed: number,
): Array<Point2D> {
  const { meta, mesh } = state;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const { dispLon, dispLat } = topo;
  const segCount = vids.length - 1;
  if (segCount <= 0) return [];

  const ctrl: Array<Point2D> = [];
  for (let k = 0; k < segCount; k++) {
    const va = vids[k]!;
    const vb = vids[k + 1]!;
    const e = edgeList[k]!;
    const ax = dispLon[va]!;
    const ay = dispLat[va]!;
    const bx = dispLon[vb]!;
    const by = dispLat[vb]!;
    ctrl.push([ax, ay]);

    const edgeLen = Math.hypot(bx - ax, by - ay);
    let mx = (ax + bx) * 0.5;
    let my = (ay + by) * 0.5;

    // Level-1 midpoint displacement strictly inside Voronoi edge Diamond(e) = Tri(cLeft,u,v) U Tri(cRight,v,u)
    const jit = vertexPairHash(va, vb, 0, layerSeed);
    const targetCell = jit >= 0 ? e.cLeft : e.cRight;
    if (targetCell >= 0 && edgeLen > 1e-9) {
      const tx = mesh.cellLon[targetCell]! - mx;
      const ty = mesh.cellLat[targetCell]! - my;
      const tDist = Math.hypot(tx, ty);
      if (tDist > 1e-9) {
        let amp = Math.abs(jit) * 2;
        if (!isClosedLoop && segCount >= 2 && (k === 0 || k === segCount - 1)) {
          amp *= 0.65;
        }
        const move = Math.min(0.22 * edgeLen, 0.28 * tDist) * amp;
        mx = clamp(mx + (tx / tDist) * move, minLon, maxLon);
        my = clamp(my + (ty / tDist) * move, minLat, maxLat);
      }
    }

    // Level-2 fine organic sub-midpoints on (A, M) and (M, B)
    const dx1 = mx - ax;
    const dy1 = my - ay;
    const j1 =
      vertexPairHash(va, vb, 1, layerSeed) * (!isClosedLoop && k === 0 ? 0.05 : 0.09);
    const q1x = clamp((ax + mx) * 0.5 - dy1 * j1, minLon, maxLon);
    const q1y = clamp((ay + my) * 0.5 + dx1 * j1, minLat, maxLat);

    const dx2 = bx - mx;
    const dy2 = by - my;
    const j2 =
      vertexPairHash(va, vb, 2, layerSeed) * (!isClosedLoop && k === segCount - 1 ? 0.05 : 0.09);
    const q2x = clamp((mx + bx) * 0.5 - dy2 * j2, minLon, maxLon);
    const q2y = clamp((my + by) * 0.5 + dx2 * j2, minLat, maxLat);

    ctrl.push([q1x, q1y], [mx, my], [q2x, q2y]);
  }

  const lastVid = vids[segCount]!;
  ctrl.push([dispLon[lastVid]!, dispLat[lastVid]!]);

  if (isClosedLoop) {
    return chaikinClosedLoop(ctrl, 2);
  }
  return chaikinOpenKeepEndpoints(ctrl, 2);
}
