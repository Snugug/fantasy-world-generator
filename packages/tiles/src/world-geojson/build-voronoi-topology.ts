// `buildVoronoiTopology`, `vertexPairHash`, `chaikinOpenKeepEndpoints`, `chaikinClosedLoop`, `BoundaryEdge`, `SmoothedChain` and what goes with them.
import { chaikinClosedLoop, chaikinOpenKeepEndpoints, vertexPairHash } from './chaikin-helpers.js';
import { clamp, isPointOnBounds, type Point2D, type VoronoiTopology } from './group-rings-into-polygons.js';
import type { WorldState } from '@fantasy-maps/core';

const voronoiTopologyCache = new WeakMap<WorldState, VoronoiTopology>();

export function buildVoronoiTopology(state: WorldState): VoronoiTopology {
  const cached = voronoiTopologyCache.get(state);
  if (cached) return cached;
  const { meta, mesh, cells } = state;
  const { bounds } = meta;
  const epsLon = Math.max(1e-5, (bounds.maxLon - bounds.minLon) * 1e-4);
  const epsLat = Math.max(1e-5, (bounds.maxLat - bounds.minLat) * 1e-4);

  const vCount = mesh.vertexCount;
  const vStride = vCount + 1;
  // Flat 4-slot open table per vertex (Voronoi vertices have degree <= 3) avoids 192k Map + 96k Set + 96k tuple allocs.
  const slotOther = new Int32Array(vCount * 4);
  slotOther.fill(-1);
  const slotEdge = new Int32Array(vCount * 4);
  let overflow: Map<number, number> | null = null;

  let cap = Math.max(64, mesh.cellCount * 3 + 256);
  let edgeCount = 0;
  let edgeU = new Int32Array(cap);
  let edgeV = new Int32Array(cap);
  let edgeLeft = new Int32Array(cap);
  let edgeRight = new Int32Array(cap);

  const growEdges = (): void => {
    const nextCap = cap * 2;
    const nu = new Int32Array(nextCap);
    const nv = new Int32Array(nextCap);
    const nl = new Int32Array(nextCap);
    const nr = new Int32Array(nextCap);
    nu.set(edgeU);
    nv.set(edgeV);
    nl.set(edgeLeft);
    nr.set(edgeRight);
    edgeU = nu;
    edgeV = nv;
    edgeLeft = nl;
    edgeRight = nr;
    cap = nextCap;
  };

  const touchesDryLand = new Uint8Array(vCount);
  const sumWaterLon = new Float64Array(vCount);
  const sumWaterLat = new Float64Array(vCount);
  const waterCnt = new Uint16Array(vCount);
  const vids: number[] = [];

  for (let c = 0; c < mesh.cellCount; c++) {
    const s = mesh.cellVertexOffsets[c]!;
    const e = mesh.cellVertexOffsets[c + 1]!;
    if (e - s < 3) continue;

    vids.length = 0;
    for (let i = s; i < e; i++) {
      const vid = mesh.cellVertexIds[i]!;
      if (vids.length === 0 || vids[vids.length - 1] !== vid) {
        vids.push(vid);
      }
    }
    while (vids.length >= 2 && vids[0] === vids[vids.length - 1]) {
      vids.pop();
    }
    if (vids.length < 3) continue;

    let area2 = 0;
    for (let i = 0, len = vids.length, j = len - 1; i < len; j = i++) {
      const vj = vids[j]!;
      const vi = vids[i]!;
      area2 +=
        mesh.vertexLon[vj]! * mesh.vertexLat[vi]! - mesh.vertexLon[vi]! * mesh.vertexLat[vj]!;
    }
    if (area2 < 0) {
      vids.reverse();
    }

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

      const isForward = u < v;
      const uMin = isForward ? u : v;
      const uMax = isForward ? v : u;
      const base = uMin << 2;
      let ei = -1;
      for (let slot = 0; slot < 4; slot++) {
        const other = slotOther[base + slot]!;
        if (other === uMax) {
          ei = slotEdge[base + slot]!;
          break;
        }
        if (other === -1) {
          if (edgeCount === cap) growEdges();
          ei = edgeCount++;
          slotOther[base + slot] = uMax;
          slotEdge[base + slot] = ei;
          edgeU[ei] = uMin;
          edgeV[ei] = uMax;
          edgeLeft[ei] = -1;
          edgeRight[ei] = -1;
          break;
        }
      }
      if (ei === -1) {
        const uKey = uMin * vStride + uMax;
        if (!overflow) overflow = new Map();
        const hit = overflow.get(uKey);
        if (hit !== undefined) {
          ei = hit;
        } else {
          if (edgeCount === cap) growEdges();
          ei = edgeCount++;
          overflow.set(uKey, ei);
          edgeU[ei] = uMin;
          edgeV[ei] = uMax;
          edgeLeft[ei] = -1;
          edgeRight[ei] = -1;
        }
      }
      if (isForward) edgeLeft[ei] = c;
      else edgeRight[ei] = c;

      if (isDryLand || isLake) {
        touchesDryLand[u] = 1;
      } else if (isOcean) {
        sumWaterLon[u] = sumWaterLon[u]! + cLon;
        sumWaterLat[u] = sumWaterLat[u]! + cLat;
        waterCnt[u] = waterCnt[u]! + 1;
      }
    }
  }

  const dispLon = Float64Array.from(mesh.vertexLon);
  const dispLat = Float64Array.from(mesh.vertexLat);
  const onMapBound = new Uint8Array(vCount);

  for (let v = 0; v < vCount; v++) {
    const vx = dispLon[v]!;
    const vy = dispLat[v]!;
    if (isPointOnBounds(vx, vy, bounds, epsLon, epsLat)) {
      onMapBound[v] = 1;
      continue;
    }

    // Push ocean-shoreline vertices slightly outward into adjacent ocean cells (homothetic 36% < 50%
    // so opposite shores can never cross!) to guarantee 100% biome/polity coverage on rounded fractal headlands.
    // Land-to-lake vertices stay unshifted because lake cells inherit continuous shore fill underneath `lakes`.
    const wc = waterCnt[v]!;
    if (touchesDryLand[v] === 1 && wc > 0) {
      const wx = sumWaterLon[v]! / wc;
      const wy = sumWaterLat[v]! / wc;
      dispLon[v] = clamp(vx + (wx - vx) * 0.36, bounds.minLon, bounds.maxLon);
      dispLat[v] = clamp(vy + (wy - vy) * 0.36, bounds.minLat, bounds.maxLat);
    }
  }

  const topo: VoronoiTopology = {
    vStride,
    edgeCount,
    edgeU: edgeU.subarray(0, edgeCount),
    edgeV: edgeV.subarray(0, edgeCount),
    edgeLeft: edgeLeft.subarray(0, edgeCount),
    edgeRight: edgeRight.subarray(0, edgeCount),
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
