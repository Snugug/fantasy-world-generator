import {
  CULTURE_PALETTE,
  LANGUAGE_PALETTE,
  RELIGION_PALETTE,
  VICTORIAN_RAIL_PARAMS,
  deriveSeed,
  goodsTrainLengthFor,
  railStretchCapacities,
  type GeoBounds,
  type RailService,
  type Route,
  type WorldState,
} from '@fantasy-maps/core';

/** scalarB tag on open-line passing loop / intermediate refuge features in the `rails` source (mirrored in renderer default-shaders.ts). */
export const PASSING_LOOP_SCALAR_B = -2;

type Point2D = [number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function flatCoordsToLine(coords: Float32Array): Array<Point2D> {
  const pts: Array<Point2D> = [];
  for (let i = 0; i < coords.length; i += 2) {
    pts.push([coords[i]!, coords[i + 1]!]);
  }
  return pts;
}

function signedLonLatArea(ring: ReadonlyArray<Point2D>): number {
  let area = 0;
  for (let i = 0, len = ring.length, j = len - 1; i < len; j = i++) {
    area += ring[j]![0] * ring[i]![1] - ring[i]![0] * ring[j]![1];
  }
  return area * 0.5;
}

function pointInRing(px: number, py: number, ring: ReadonlyArray<Point2D>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function normalizeClosedRing(raw: ReadonlyArray<Point2D>, wantCcw: boolean): Array<Point2D> {
  const ring: Array<Point2D> = raw.map((p) => [p[0], p[1]]);
  if (ring.length >= 2) {
    const first = ring[0]!;
    const last = ring[ring.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
  }
  const area = signedLonLatArea(ring);
  if ((area > 0) !== wantCcw) {
    ring.reverse();
  }
  return ring;
}

export function groupRingsIntoPolygons(
  rings: ReadonlyArray<ReadonlyArray<Point2D>>,
): Array<Array<Array<Point2D>>> {
  interface RingInfo {
    ring: ReadonlyArray<Point2D>;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    absArea: number;
  }

  const infos: RingInfo[] = [];
  for (const ring of rings) {
    if (ring.length < 4) continue;
    const absArea = Math.abs(signedLonLatArea(ring));
    if (absArea < 1e-14) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    infos.push({ ring, minX, minY, maxX, maxY, absArea });
  }

  if (infos.length === 0) return [];
  if (infos.length === 1) return [[normalizeClosedRing(infos[0]!.ring, true)]];

  const contains = (outerIdx: number, innerIdx: number): boolean => {
    const outer = infos[outerIdx]!;
    const inner = infos[innerIdx]!;
    if (outer.absArea <= inner.absArea) return false;
    if (
      inner.minX < outer.minX ||
      inner.maxX > outer.maxX ||
      inner.minY < outer.minY ||
      inner.maxY > outer.maxY
    ) {
      return false;
    }
    const openLen = Math.max(1, inner.ring.length - 1);
    const i0 = 0;
    const i1 = Math.floor(openLen / 3);
    const i2 = Math.floor((2 * openLen) / 3);
    let votes = 0;
    if (pointInRing(inner.ring[i0]![0], inner.ring[i0]![1], outer.ring)) votes++;
    if (pointInRing(inner.ring[i1]![0], inner.ring[i1]![1], outer.ring)) votes++;
    if (pointInRing(inner.ring[i2]![0], inner.ring[i2]![1], outer.ring)) votes++;
    return votes >= 2;
  };

  const depths = new Int32Array(infos.length);
  for (let i = 0; i < infos.length; i++) {
    let d = 0;
    for (let j = 0; j < infos.length; j++) {
      if (i !== j && contains(j, i)) d++;
    }
    depths[i] = d;
  }

  const outerPolyByIdx = new Map<number, Array<Array<Point2D>>>();
  const polygons: Array<Array<Array<Point2D>>> = [];

  for (let i = 0; i < infos.length; i++) {
    if (depths[i]! % 2 === 0) {
      const poly: Array<Array<Point2D>> = [normalizeClosedRing(infos[i]!.ring, true)];
      outerPolyByIdx.set(i, poly);
      polygons.push(poly);
    }
  }

  for (let i = 0; i < infos.length; i++) {
    if (depths[i]! % 2 === 1) {
      let bestOuter = -1;
      let bestArea = Infinity;
      for (let j = 0; j < infos.length; j++) {
        if (depths[j]! % 2 === 0 && contains(j, i) && infos[j]!.absArea < bestArea) {
          bestArea = infos[j]!.absArea;
          bestOuter = j;
        }
      }
      if (bestOuter >= 0) {
        outerPolyByIdx.get(bestOuter)!.push(normalizeClosedRing(infos[i]!.ring, false));
      } else {
        polygons.push([normalizeClosedRing(infos[i]!.ring, true)]);
      }
    }
  }

  return polygons;
}

function isPointOnBounds(
  lon: number,
  lat: number,
  bounds: GeoBounds,
  epsLon: number,
  epsLat: number,
): boolean {
  return (
    Math.abs(lon - bounds.minLon) <= epsLon ||
    Math.abs(lon - bounds.maxLon) <= epsLon ||
    Math.abs(lat - bounds.minLat) <= epsLat ||
    Math.abs(lat - bounds.maxLat) <= epsLat
  );
}

function onSameBoundEdge(
  p0: Readonly<Point2D>,
  p1: Readonly<Point2D>,
  bounds: GeoBounds,
  epsLon: number,
  epsLat: number,
): boolean {
  return (
    (Math.abs(p0[0] - bounds.minLon) <= epsLon && Math.abs(p1[0] - bounds.minLon) <= epsLon) ||
    (Math.abs(p0[0] - bounds.maxLon) <= epsLon && Math.abs(p1[0] - bounds.maxLon) <= epsLon) ||
    (Math.abs(p0[1] - bounds.minLat) <= epsLat && Math.abs(p1[1] - bounds.minLat) <= epsLat) ||
    (Math.abs(p0[1] - bounds.maxLat) <= epsLat && Math.abs(p1[1] - bounds.maxLat) <= epsLat)
  );
}

function appendInteriorCoastlineArcs(
  ring: ReadonlyArray<Point2D>,
  bounds: GeoBounds,
  epsLon: number,
  epsLat: number,
  category: number,
  outFeatures: GeoJSON.Feature[],
): void {
  if (ring.length < 2) return;
  let m = ring.length;
  if (
    m >= 2 &&
    Math.abs(ring[0]![0] - ring[m - 1]![0]) <= 1e-12 &&
    Math.abs(ring[0]![1] - ring[m - 1]![1]) <= 1e-12
  ) {
    m -= 1;
  }
  if (m < 2) return;

  const isBoundEdge = new Uint8Array(m);
  let hasBound = false;
  let hasInterior = false;
  for (let i = 0; i < m; i++) {
    const p0 = ring[i]!;
    const p1 = ring[(i + 1) % m]!;
    if (onSameBoundEdge(p0, p1, bounds, epsLon, epsLat)) {
      isBoundEdge[i] = 1;
      hasBound = true;
    } else {
      hasInterior = true;
    }
  }

  if (!hasInterior) return;

  if (!hasBound) {
    const closedCoords: Array<Point2D> = new Array(m + 1);
    for (let i = 0; i < m; i++) {
      closedCoords[i] = [ring[i]![0], ring[i]![1]];
    }
    closedCoords[m] = [ring[0]![0], ring[0]![1]];
    outFeatures.push({
      type: 'Feature',
      id: outFeatures.length + 1,
      properties: { category, scalarA: 1, scalarB: 0 },
      geometry: { type: 'LineString', coordinates: closedCoords },
    });
    return;
  }

  // Rotate start to a boundary edge so no interior shoreline arc wraps across the start index
  let startIdx = 0;
  for (let i = 0; i < m; i++) {
    if (isBoundEdge[i] === 1) {
      startIdx = i;
      break;
    }
  }

  let offset = 0;
  while (offset < m) {
    const idx = (startIdx + offset) % m;
    if (isBoundEdge[idx] === 1) {
      offset++;
      continue;
    }

    const arc: Array<Point2D> = [[ring[idx]![0], ring[idx]![1]]];
    while (offset < m && isBoundEdge[(startIdx + offset) % m] === 0) {
      const nextPt = ring[(startIdx + offset + 1) % m]!;
      arc.push([nextPt[0], nextPt[1]]);
      offset++;
    }

    if (arc.length >= 2) {
      outFeatures.push({
        type: 'Feature',
        id: outFeatures.length + 1,
        properties: { category, scalarA: 1, scalarB: 0 },
        geometry: { type: 'LineString', coordinates: arc },
      });
    }
  }
}

export interface VoronoiTopology {
  vStride: number;
  halfEdgeOwner: Map<number, number>;
  undirectedPairs: Array<[number, number]>;
  dispLon: Float64Array;
  dispLat: Float64Array;
  onMapBound: Uint8Array;
}

export function buildVoronoiTopology(state: WorldState): VoronoiTopology {
  const { meta, mesh, cells } = state;
  const { bounds } = meta;
  const epsLon = Math.max(1e-5, (bounds.maxLon - bounds.minLon) * 1e-4);
  const epsLat = Math.max(1e-5, (bounds.maxLat - bounds.minLat) * 1e-4);

  const vCount = mesh.vertexCount;
  const vStride = vCount + 1;
  const halfEdgeOwner = new Map<number, number>();
  const undirectedSeen = new Set<number>();
  const undirectedPairs: Array<[number, number]> = [];

  const touchesDryLand = new Uint8Array(vCount);
  const sumWaterLon = new Float64Array(vCount);
  const sumWaterLat = new Float64Array(vCount);
  const waterCnt = new Uint16Array(vCount);

  for (let c = 0; c < mesh.cellCount; c++) {
    const s = mesh.cellVertexOffsets[c]!;
    const e = mesh.cellVertexOffsets[c + 1]!;
    if (e - s < 3) continue;

    const vids: number[] = [];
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

    const isDryLand = cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1;
    const cLon = mesh.cellLon[c]!;
    const cLat = mesh.cellLat[c]!;

    const kLen = vids.length;
    for (let k = 0; k < kLen; k++) {
      const u = vids[k]!;
      const v = vids[(k + 1) % kLen]!;
      if (u === v) continue;

      halfEdgeOwner.set(u * vStride + v, c);
      const uMin = u < v ? u : v;
      const uMax = u < v ? v : u;
      const uKey = uMin * vStride + uMax;
      if (!undirectedSeen.has(uKey)) {
        undirectedSeen.add(uKey);
        undirectedPairs.push([uMin, uMax]);
      }

      if (isDryLand) {
        touchesDryLand[u] = 1;
      } else {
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

    // Push coastal/lake-shore vertices slightly outward into adjacent water cells (homothetic 36% < 50%
    // so opposite shores can never cross!) to guarantee 100% biome/polity coverage on rounded fractal headlands.
    const wc = waterCnt[v]!;
    if (touchesDryLand[v] === 1 && wc > 0) {
      const wx = sumWaterLon[v]! / wc;
      const wy = sumWaterLat[v]! / wc;
      dispLon[v] = clamp(vx + (wx - vx) * 0.36, bounds.minLon, bounds.maxLon);
      dispLat[v] = clamp(vy + (wy - vy) * 0.36, bounds.minLat, bounds.maxLat);
    }
  }

  return { vStride, halfEdgeOwner, undirectedPairs, dispLon, dispLat, onMapBound };
}

function vertexPairHash(va: number, vb: number, subIdx: number, seed: number): number {
  const lo = va < vb ? va : vb;
  const hi = va < vb ? vb : va;
  let h =
    (seed ^
      Math.imul(lo + 1, 0x9e3779b1) ^
      Math.imul(hi + 1, 0x85ebca77) ^
      Math.imul(subIdx + 17, 0xc2b2ae35)) >>>
    0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296 - 0.5;
}

function chaikinOpenKeepEndpoints(points: ReadonlyArray<Point2D>, passes: number): Array<Point2D> {
  if (points.length <= 2 || passes <= 0) {
    return points.map((p) => [p[0], p[1]]);
  }
  let cur: Array<Point2D> = points.map((p) => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const next: Array<Point2D> = [[cur[0]![0], cur[0]![1]]];
    for (let i = 0; i < cur.length - 1; i++) {
      const p0 = cur[i]!;
      const p1 = cur[i + 1]!;
      if (i > 0) {
        next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      }
      if (i < cur.length - 2) {
        next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
    }
    next.push([cur[cur.length - 1]![0], cur[cur.length - 1]![1]]);
    cur = next;
  }
  return cur;
}

function chaikinClosedLoop(points: ReadonlyArray<Point2D>, passes: number): Array<Point2D> {
  let m = points.length;
  if (
    m >= 2 &&
    Math.abs(points[0]![0] - points[m - 1]![0]) <= 1e-12 &&
    Math.abs(points[0]![1] - points[m - 1]![1]) <= 1e-12
  ) {
    m -= 1;
  }
  if (m < 3 || passes <= 0) {
    const copy: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
    if (copy.length > 0) copy.push([copy[0]![0], copy[0]![1]]);
    return copy;
  }

  let cur: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const next: Array<Point2D> = [];
    const len = cur.length;
    for (let i = 0; i < len; i++) {
      const p0 = cur[i]!;
      const p1 = cur[(i + 1) % len]!;
      next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
    }
    cur = next;
  }
  cur.push([cur[0]![0], cur[0]![1]]);
  return cur;
}

interface BoundaryEdge {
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

interface SmoothedChain {
  startVid: number;
  endVid: number;
  regLeft: number;
  regRight: number;
  isSmoothable: boolean;
  isLandBorder: boolean;
  isClosedLoop: boolean;
  pts: Array<Point2D>;
}

function smoothCanonicalInteriorChain(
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

function extractSmoothedRegionGraph(
  state: WorldState,
  topo: VoronoiTopology,
  regionOfCell: (cellId: number) => number,
  layerSeed: number,
): {
  polygonsByRegion: Map<number, Array<Array<Array<Point2D>>>>;
  chains: SmoothedChain[];
} {
  const { cells } = state;
  const { vStride, halfEdgeOwner, undirectedPairs, dispLon, dispLat, onMapBound } = topo;

  const edges: BoundaryEdge[] = [];
  const adj = new Map<number, number[]>();
  const addAdj = (vid: number, eIdx: number): void => {
    const list = adj.get(vid);
    if (list) list.push(eIdx);
    else adj.set(vid, [eIdx]);
  };

  for (let i = 0; i < undirectedPairs.length; i++) {
    const [uMin, uMax] = undirectedPairs[i]!;
    const cLeft = halfEdgeOwner.get(uMin * vStride + uMax) ?? -1;
    const cRight = halfEdgeOwner.get(uMax * vStride + uMin) ?? -1;
    const regL = cLeft >= 0 ? regionOfCell(cLeft) : 0;
    const regR = cRight >= 0 ? regionOfCell(cRight) : 0;
    if (regL === regR) continue;

    const dryL = cLeft >= 0 && cells.elevationMeters[cLeft]! >= 0 && cells.waterbodyId[cLeft] === -1;
    const dryR =
      cRight >= 0 && cells.elevationMeters[cRight]! >= 0 && cells.waterbodyId[cRight] === -1;
    const isSmoothable = dryL && dryR;
    const isLandBorder =
      cLeft >= 0 &&
      cRight >= 0 &&
      cells.elevationMeters[cLeft]! >= 0 &&
      cells.elevationMeters[cRight]! >= 0;

    const eIdx = edges.length;
    edges.push({
      uMin,
      uMax,
      cLeft,
      cRight,
      regL,
      regR,
      minReg: regL < regR ? regL : regR,
      maxReg: regL < regR ? regR : regL,
      isSmoothable,
      isLandBorder,
    });
    addAdj(uMin, eIdx);
    addAdj(uMax, eIdx);
  }

  const junctionVertices = new Set<number>();
  for (const [vid, inc] of adj.entries()) {
    if (inc.length !== 2) {
      junctionVertices.add(vid);
      continue;
    }
    const e0 = edges[inc[0]!]!;
    const e1 = edges[inc[1]!]!;
    if (
      e0.minReg !== e1.minReg ||
      e0.maxReg !== e1.maxReg ||
      e0.isSmoothable !== e1.isSmoothable ||
      e0.isLandBorder !== e1.isLandBorder ||
      (e0.isSmoothable && onMapBound[vid] === 1)
    ) {
      junctionVertices.add(vid);
    }
  }

  const visitedEdge = new Uint8Array(edges.length);
  const chains: SmoothedChain[] = [];

  const recordChain = (
    rawVids: number[],
    rawEdges: BoundaryEdge[],
    isClosedLoop: boolean,
  ): void => {
    const e0 = rawEdges[0]!;
    const v0 = rawVids[0]!;
    const v1 = rawVids[1]!;
    const forwardFirst = v0 === e0.uMin && v1 === e0.uMax;
    const regLeft = forwardFirst ? e0.regL : e0.regR;
    const regRight = forwardFirst ? e0.regR : e0.regL;
    const { isSmoothable, isLandBorder } = e0;

    let pts: Array<Point2D>;
    if (!isSmoothable) {
      pts = rawVids.map((v): Point2D => [dispLon[v]!, dispLat[v]!]);
    } else if (isClosedLoop) {
      // Canonicalize closed loop start & direction for 100% determinism
      const openLen = rawVids.length - 1;
      let minPos = 0;
      for (let i = 1; i < openLen; i++) {
        if (rawVids[i]! < rawVids[minPos]!) minPos = i;
      }
      const nextVid = rawVids[(minPos + 1) % openLen]!;
      const prevVid = rawVids[(minPos - 1 + openLen) % openLen]!;
      const needRev = nextVid > prevVid;

      const cVids: number[] = [];
      const cEdges: BoundaryEdge[] = [];
      if (!needRev) {
        for (let i = 0; i < openLen; i++) {
          cVids.push(rawVids[(minPos + i) % openLen]!);
          cEdges.push(rawEdges[(minPos + i) % openLen]!);
        }
      } else {
        for (let i = 0; i < openLen; i++) {
          const idx = (minPos - i + openLen) % openLen;
          cVids.push(rawVids[idx]!);
          cEdges.push(rawEdges[(idx - 1 + openLen) % openLen]!);
        }
      }
      cVids.push(cVids[0]!);

      const smoothed = smoothCanonicalInteriorChain(state, topo, cVids, cEdges, true, layerSeed);
      if (needRev) smoothed.reverse();
      pts = smoothed;
    } else {
      const endVid = rawVids[rawVids.length - 1]!;
      const needRev =
        v0 > endVid ||
        (v0 === endVid && rawVids.length >= 3 && rawVids[1]! > rawVids[rawVids.length - 2]!);

      const cVids = needRev ? rawVids.slice().reverse() : rawVids;
      const cEdges = needRev ? rawEdges.slice().reverse() : rawEdges;
      const smoothed = smoothCanonicalInteriorChain(state, topo, cVids, cEdges, false, layerSeed);
      if (needRev) smoothed.reverse();
      pts = smoothed;
    }

    chains.push({
      startVid: rawVids[0]!,
      endVid: rawVids[rawVids.length - 1]!,
      regLeft,
      regRight,
      isSmoothable,
      isLandBorder,
      isClosedLoop,
      pts,
    });
  };

  const sortedJunctions = Array.from(junctionVertices).sort((a, b) => a - b);
  for (const startV of sortedJunctions) {
    const inc = adj.get(startV);
    if (!inc) continue;
    for (const firstEdgeIdx of inc) {
      if (visitedEdge[firstEdgeIdx]) continue;
      visitedEdge[firstEdgeIdx] = 1;

      const eFirst = edges[firstEdgeIdx]!;
      let curV = eFirst.uMin === startV ? eFirst.uMax : eFirst.uMin;
      const chainVids = [startV, curV];
      const chainEdges = [eFirst];

      while (!junctionVertices.has(curV)) {
        const curInc = adj.get(curV)!;
        const nextEdgeIdx = visitedEdge[curInc[0]!] ? curInc[1] : curInc[0];
        if (nextEdgeIdx === undefined || visitedEdge[nextEdgeIdx]) break;
        visitedEdge[nextEdgeIdx] = 1;
        const eNext = edges[nextEdgeIdx]!;
        curV = eNext.uMin === curV ? eNext.uMax : eNext.uMin;
        chainVids.push(curV);
        chainEdges.push(eNext);
      }

      recordChain(chainVids, chainEdges, false);
    }
  }

  // Remaining unvisited edges form pure degree-2 closed loops
  for (let eIdx = 0; eIdx < edges.length; eIdx++) {
    if (visitedEdge[eIdx]) continue;
    visitedEdge[eIdx] = 1;

    const eFirst = edges[eIdx]!;
    const startV = eFirst.uMin;
    let curV = eFirst.uMax;
    const chainVids = [startV, curV];
    const chainEdges = [eFirst];

    while (curV !== startV) {
      const curInc = adj.get(curV);
      if (!curInc) break;
      let nextEdgeIdx: number | undefined;
      for (const cand of curInc) {
        if (!visitedEdge[cand]) {
          nextEdgeIdx = cand;
          break;
        }
      }
      if (nextEdgeIdx === undefined) break;
      visitedEdge[nextEdgeIdx] = 1;
      const eNext = edges[nextEdgeIdx]!;
      curV = eNext.uMin === curV ? eNext.uMax : eNext.uMin;
      chainVids.push(curV);
      chainEdges.push(eNext);
    }

    if (curV === startV && chainVids.length >= 4) {
      recordChain(chainVids, chainEdges, true);
    }
  }

  // Assemble directed half-chains per active region (reg > 0) into closed polygon rings
  interface DirectedHalfChain {
    startVid: number;
    endVid: number;
    pts: ReadonlyArray<Point2D>;
    dirOut: number;
    dirBack: number;
    used: boolean;
  }

  const ringsByRegion = new Map<number, Array<Array<Point2D>>>();
  const halfChainsByRegion = new Map<number, DirectedHalfChain[]>();

  const addRegionRing = (reg: number, ring: Array<Point2D>): void => {
    const list = ringsByRegion.get(reg);
    if (list) list.push(ring);
    else ringsByRegion.set(reg, [ring]);
  };

  const addHalfChain = (
    reg: number,
    startVid: number,
    endVid: number,
    pts: ReadonlyArray<Point2D>,
  ): void => {
    if (pts.length < 2) return;
    const p0 = pts[0]!;
    const p1 = pts[1]!;
    const pPrev = pts[pts.length - 2]!;
    const pEnd = pts[pts.length - 1]!;
    const hc: DirectedHalfChain = {
      startVid,
      endVid,
      pts,
      dirOut: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]),
      dirBack: Math.atan2(pPrev[1] - pEnd[1], pPrev[0] - pEnd[0]),
      used: false,
    };
    const list = halfChainsByRegion.get(reg);
    if (list) list.push(hc);
    else halfChainsByRegion.set(reg, [hc]);
  };

  for (const ch of chains) {
    if (ch.isClosedLoop) {
      if (ch.regLeft > 0) {
        addRegionRing(
          ch.regLeft,
          ch.pts.map((p): Point2D => [p[0], p[1]]),
        );
      }
      if (ch.regRight > 0) {
        addRegionRing(
          ch.regRight,
          ch.pts
            .slice()
            .reverse()
            .map((p): Point2D => [p[0], p[1]]),
        );
      }
    } else {
      if (ch.regLeft > 0) {
        addHalfChain(ch.regLeft, ch.startVid, ch.endVid, ch.pts);
      }
      if (ch.regRight > 0) {
        addHalfChain(ch.regRight, ch.endVid, ch.startVid, ch.pts.slice().reverse());
      }
    }
  }

  const TWO_PI = Math.PI * 2;
  for (const [reg, hcList] of halfChainsByRegion.entries()) {
    const outByVertex = new Map<number, DirectedHalfChain[]>();
    for (const hc of hcList) {
      const bucket = outByVertex.get(hc.startVid);
      if (bucket) bucket.push(hc);
      else outByVertex.set(hc.startVid, [hc]);
    }

    for (const startHc of hcList) {
      if (startHc.used) continue;
      startHc.used = true;

      const ringPts: Array<Point2D> = startHc.pts.map((p): Point2D => [p[0], p[1]]);
      let curHc = startHc;
      let guard = 0;

      while (curHc.endVid !== startHc.startVid && guard++ <= hcList.length + 2) {
        const candidates = outByVertex.get(curHc.endVid);
        if (!candidates) break;

        let bestCand: DirectedHalfChain | undefined;
        let bestTurn = Infinity;
        for (const cand of candidates) {
          if (cand.used) continue;
          let cwTurn = (curHc.dirBack - cand.dirOut) % TWO_PI;
          if (cwTurn <= 1e-9) cwTurn += TWO_PI;
          if (cwTurn < bestTurn) {
            bestTurn = cwTurn;
            bestCand = cand;
          }
        }

        if (!bestCand) break;
        bestCand.used = true;
        for (let k = 1; k < bestCand.pts.length; k++) {
          const p = bestCand.pts[k]!;
          ringPts.push([p[0], p[1]]);
        }
        curHc = bestCand;
      }

      if (curHc.endVid === startHc.startVid && ringPts.length >= 4) {
        ringPts[ringPts.length - 1] = [ringPts[0]![0], ringPts[0]![1]];
        addRegionRing(reg, ringPts);
      }
    }
  }

  const polygonsByRegion = new Map<number, Array<Array<Array<Point2D>>>>();
  for (const [reg, rings] of ringsByRegion.entries()) {
    const grouped = groupRingsIntoPolygons(rings);
    if (grouped.length > 0) {
      polygonsByRegion.set(reg, grouped);
    }
  }

  return { polygonsByRegion, chains };
}

/** Computes the exact interior label anchor [lon, lat] for each polity, matching rendered country labels. */
export function computePolityLabelAnchors(state: WorldState): Map<number, [number, number]> {
  const { mesh, cells, polities, settlements } = state;
  const anchors = new Map<number, [number, number]>();
  if (polities.length === 0 || mesh.cellCount === 0) return anchors;

  const n = mesh.cellCount;
  const borderDist = new Int16Array(n);
  borderDist.fill(-1);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  const sumLon = new Map<number, number>();
  const sumLat = new Map<number, number>();
  const cellCounts = new Map<number, number>();

  for (let c = 0; c < n; c++) {
    const pid = cells.polityId[c]!;
    if (pid === 0 || cells.elevationMeters[c]! < 0) continue;

    sumLon.set(pid, (sumLon.get(pid) ?? 0) + mesh.cellLon[c]!);
    sumLat.set(pid, (sumLat.get(pid) ?? 0) + mesh.cellLat[c]!);
    cellCounts.set(pid, (cellCounts.get(pid) ?? 0) + 1);

    let isBorder = mesh.cellBoundaryFlags[c] === 1;
    if (!isBorder) {
      const ns = mesh.cellNeighborOffsets[c]!;
      const ne = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.polityId[nb] !== pid || cells.elevationMeters[nb]! < 0) {
          isBorder = true;
          break;
        }
      }
    }
    if (isBorder) {
      borderDist[c] = 1;
      queue[qTail++] = c;
    }
  }

  while (qHead < qTail) {
    const cur = queue[qHead++]!;
    const pid = cells.polityId[cur]!;
    const nextDist = borderDist[cur]! + 1;
    const ns = mesh.cellNeighborOffsets[cur]!;
    const ne = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (borderDist[nb] === -1 && cells.polityId[nb] === pid && cells.elevationMeters[nb]! >= 0) {
        borderDist[nb] = nextDist;
        queue[qTail++] = nb;
      }
    }
  }

  const capitalById = new Map<number, { lon: number; lat: number }>();
  for (const s of settlements) {
    capitalById.set(s.id, { lon: s.lon, lat: s.lat });
  }

  const bestCellByPolity = new Map<number, { cellId: number; score: number }>();
  for (let c = 0; c < n; c++) {
    const pid = cells.polityId[c]!;
    if (pid === 0 || cells.elevationMeters[c]! < 0) continue;
    const cnt = cellCounts.get(pid) ?? 1;
    const meanLon = (sumLon.get(pid) ?? mesh.cellLon[c]!) / cnt;
    const meanLat = (sumLat.get(pid) ?? mesh.cellLat[c]!) / cnt;
    const distFromCentroid = Math.hypot(mesh.cellLon[c]! - meanLon, mesh.cellLat[c]! - meanLat);
    const depth = Math.max(1, borderDist[c]!);

    const polity = polities.find((p) => p.id === pid);
    const cap = polity ? capitalById.get(polity.capitalSettlementId) : undefined;
    const capDist = cap ? Math.hypot(mesh.cellLon[c]! - cap.lon, mesh.cellLat[c]! - cap.lat) : 99;
    const capPenalty = capDist < 0.55 ? (0.55 - capDist) * 2.2 : 0;

    const score = depth * 1.4 - distFromCentroid * 0.65 - capPenalty;
    const prev = bestCellByPolity.get(pid);
    if (!prev || score > prev.score) {
      bestCellByPolity.set(pid, { cellId: c, score });
    }
  }

  for (const p of polities) {
    const best = bestCellByPolity.get(p.id);
    if (!best) continue;
    anchors.set(p.id, [mesh.cellLon[best.cellId]!, mesh.cellLat[best.cellId]!]);
  }
  return anchors;
}

function buildPolityRealmLabels(state: WorldState): GeoJSON.Feature[] {
  const anchors = computePolityLabelAnchors(state);
  const out: GeoJSON.Feature[] = [];
  for (const p of state.polities) {
    const coords = anchors.get(p.id);
    if (!coords) continue;
    out.push({
      type: 'Feature',
      id: 100_000 + p.id,
      properties: {
        name: p.name,
        category: 5,
        priority: 100,
        minZoom: 0,
      },
      geometry: {
        type: 'Point',
        coordinates: coords,
      },
    });
  }

  return out;
}

export interface WorldGeoJsonCollections {
  'map-ocean': GeoJSON.FeatureCollection;
  landmass: GeoJSON.FeatureCollection;
  coastlines: GeoJSON.FeatureCollection;
  lakes: GeoJSON.FeatureCollection;
  biomes: GeoJSON.FeatureCollection;
  polities: GeoJSON.FeatureCollection;
  borders: GeoJSON.FeatureCollection;
  rivers: GeoJSON.FeatureCollection;
  routes: GeoJSON.FeatureCollection;
  rails: GeoJSON.FeatureCollection;
  'rail-services': GeoJSON.FeatureCollection;
  airships: GeoJSON.FeatureCollection;
  teleportation: GeoJSON.FeatureCollection;
  'map-frame': GeoJSON.FeatureCollection;
  'country-labels': GeoJSON.FeatureCollection;
  'city-labels': GeoJSON.FeatureCollection;
  'mines-quarries': GeoJSON.FeatureCollection;
  'rural-sites': GeoJSON.FeatureCollection;
  [key: string]: GeoJSON.FeatureCollection;
}

export function buildWorldGeoJsonSources(
  state: WorldState,
): WorldGeoJsonCollections {
  const { meta, mesh, cells } = state;
  const { bounds } = meta;
  const { minLon, minLat, maxLon, maxLat } = bounds;
  const epsLon = Math.max(1e-5, (maxLon - minLon) * 1e-4);
  const epsLat = Math.max(1e-5, (maxLat - minLat) * 1e-4);

  const frameRing: Array<Point2D> = [
    [minLon, minLat],
    [maxLon, minLat],
    [maxLon, maxLat],
    [minLon, maxLat],
    [minLon, minLat],
  ];

  const mapOceanFeatures: GeoJSON.Feature[] = [
    {
      type: 'Feature',
      id: 1,
      properties: { category: 0, scalarA: 0, scalarB: 0 },
      geometry: { type: 'Polygon', coordinates: [frameRing] },
    },
  ];

  const mapFrameFeatures: GeoJSON.Feature[] = [
    {
      type: 'Feature',
      id: 1,
      properties: { category: 1, scalarA: 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: frameRing.map((p): Point2D => [p[0], p[1]]),
      },
    },
  ];

  const groupedLandmass = groupRingsIntoPolygons(state.landmassPolygons);
  const landmassFeatures: GeoJSON.Feature[] = groupedLandmass.map((polyRings, idx) => ({
    type: 'Feature',
    id: idx + 1,
    properties: { category: 1, scalarA: 1, scalarB: 0 },
    geometry: { type: 'Polygon', coordinates: polyRings },
  }));

  const coastlineFeatures: GeoJSON.Feature[] = [];
  for (const ring of state.landmassPolygons) {
    appendInteriorCoastlineArcs(ring, bounds, epsLon, epsLat, 1, coastlineFeatures);
  }
  for (const w of state.waterbodies) {
    if (w.kind === 'ocean') continue;
    for (const ring of w.polygonRings) {
      appendInteriorCoastlineArcs(ring, bounds, epsLon, epsLat, 2, coastlineFeatures);
    }
  }

  const lakeFeatures: GeoJSON.Feature[] = state.waterbodies
    .filter((w) => w.kind !== 'ocean')
    .flatMap((w) =>
      groupRingsIntoPolygons(w.polygonRings).map((polyRings) => ({
        type: 'Feature' as const,
        id: w.id,
        properties: { category: 2, scalarA: w.surfaceElevationMeters, scalarB: 0 },
        geometry: { type: 'Polygon' as const, coordinates: polyRings },
      })),
    );

  // Shared Voronoi topological dissolution & chain smoothing for biomes, polities, and borders
  const topo = buildVoronoiTopology(state);

  const biomePrecipSum = new Float64Array(32);
  const biomeTempSum = new Float64Array(32);
  const biomeCellCount = new Uint32Array(32);
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1) {
      const b = cells.biomeId[c]!;
      biomePrecipSum[b] = biomePrecipSum[b]! + cells.precipMm[c]!;
      biomeTempSum[b] = biomeTempSum[b]! + cells.tempMeanC[c]!;
      biomeCellCount[b] = biomeCellCount[b]! + 1;
    }
  }

  const biomeGraph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) =>
      cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? cells.biomeId[c]! + 1 : 0,
    deriveSeed(meta.worldSeed, 'tiles:biomes'),
  );

  const biomeFeatures: GeoJSON.Feature[] = [];
  const sortedBiomeRegs = Array.from(biomeGraph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const reg of sortedBiomeRegs) {
    const biomeId = reg - 1;
    const cnt = Math.max(1, biomeCellCount[biomeId]!);
    const meanPrecip = biomePrecipSum[biomeId]! / cnt;
    const meanTemp = biomeTempSum[biomeId]! / cnt;
    for (const polyRings of biomeGraph.polygonsByRegion.get(reg)!) {
      biomeFeatures.push({
        type: 'Feature',
        id: biomeFeatures.length + 1,
        properties: { category: biomeId, scalarA: meanPrecip, scalarB: meanTemp },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  const polityGraph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? cells.polityId[c]! : 0),
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );

  const polityFeatures: GeoJSON.Feature[] = [];
  const sortedPolityRegs = Array.from(polityGraph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const pid of sortedPolityRegs) {
    for (const polyRings of polityGraph.polygonsByRegion.get(pid)!) {
      polityFeatures.push({
        type: 'Feature',
        id: pid,
        properties: { category: pid, scalarA: 1, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  const borderFeatures: GeoJSON.Feature[] = [];
  for (const ch of polityGraph.chains) {
    if (!ch.isLandBorder) continue;
    if (ch.regLeft === 0 && ch.regRight === 0) continue;
    if (ch.pts.length < 2) continue;
    const pidA = ch.regLeft > 0 ? ch.regLeft : ch.regRight;
    const isInterPolity = ch.regLeft > 0 && ch.regRight > 0;
    borderFeatures.push({
      type: 'Feature',
      id: borderFeatures.length + 1,
      properties: { category: pidA, scalarA: isInterPolity ? 2 : 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
      },
    });
  }

  const maxRiverReachVertices = 6;
  const riverReachStep = 4; // 4 original vertices + up to 2 segment-midpoint joins = <= 6 vertices per reach
  const riverFeatures: GeoJSON.Feature[] = [];
  const planetRadiusM = state.meta.planetRadiusMeters;
  const mouthExtendLatDeg = (380 / planetRadiusM) * (180 / Math.PI);
  for (const r of state.rivers) {
    const rawPts = flatCoordsToLine(r.coordinates);
    if (rawPts.length < 2) continue;
    // Extrapolate ocean/lake river mouths ~380m downstream along final tangent; hardware landmass
    // stencil (`test-mask`) clips the river razor-flush into the ocean/lake with zero dry-land gap!
    const pts: Array<Point2D> = rawPts.map((p): Point2D => [p[0], p[1]]);
    if (r.mouthWaterbodyId >= 0) {
      const pPrev = pts[pts.length - 2]!;
      const pLast = pts[pts.length - 1]!;
      const cosLat = Math.max(0.15, Math.cos((pLast[1] * Math.PI) / 180));
      const dLonM = (pLast[0] - pPrev[0]) * cosLat;
      const dLatM = pLast[1] - pPrev[1];
      const segNorm = Math.hypot(dLonM, dLatM);
      if (segNorm > 1e-9) {
        pts[pts.length - 1] = [
          pLast[0] + (dLonM / segNorm) * (mouthExtendLatDeg / cosLat),
          pLast[1] + (dLatM / segNorm) * mouthExtendLatDeg,
        ];
      }
    }
    if (pts.length <= maxRiverReachVertices) {
      const scalarB = r.dischargeAtVertex[0] ?? 0.6;
      const scalarA = r.dischargeAtVertex[pts.length - 1] ?? scalarB;
      riverFeatures.push({
        type: 'Feature',
        id: r.id,
        properties: { category: 1, scalarA, scalarB, isTaperedRiver: 1, name: r.name },
        geometry: { type: 'LineString', coordinates: pts },
      });
      continue;
    }
    // Split multi-reach rivers at straight segment MIDPOINTS instead of bend vertices so every
    // river bend gets a seamless mitered join (zero triangular pie-slice cracks on curves!)
    for (let startIdx = 0; startIdx < pts.length - 1; startIdx += riverReachStep) {
      const endIdx = Math.min(pts.length - 1, startIdx + riverReachStep);
      const isFirst = startIdx === 0;
      const isLast = endIdx === pts.length - 1;
      const coords: Array<Point2D> = [];
      let scalarB: number;
      let scalarA: number;
      if (isFirst) {
        coords.push(pts[0]!);
        scalarB = r.dischargeAtVertex[0] ?? 0.6;
      } else {
        const pPrev = pts[startIdx - 1]!;
        const pCur = pts[startIdx]!;
        coords.push([(pPrev[0] + pCur[0]) * 0.5, (pPrev[1] + pCur[1]) * 0.5]);
        const qPrev = r.dischargeAtVertex[startIdx - 1] ?? 0.6;
        const qCur = r.dischargeAtVertex[startIdx] ?? qPrev;
        scalarB = (qPrev + qCur) * 0.5;
      }
      const midStart = isFirst ? 1 : startIdx;
      const midEnd = isLast ? endIdx : endIdx - 1;
      for (let k = midStart; k <= midEnd; k++) {
        coords.push(pts[k]!);
      }
      if (isLast) {
        scalarA = r.dischargeAtVertex[endIdx] ?? scalarB;
      } else {
        const pPrev = pts[endIdx - 1]!;
        const pCur = pts[endIdx]!;
        coords.push([(pPrev[0] + pCur[0]) * 0.5, (pPrev[1] + pCur[1]) * 0.5]);
        const qPrev = r.dischargeAtVertex[endIdx - 1] ?? scalarB;
        const qCur = r.dischargeAtVertex[endIdx] ?? qPrev;
        scalarA = (qPrev + qCur) * 0.5;
      }
      if (coords.length < 2) continue;
      riverFeatures.push({
        type: 'Feature',
        id: r.id,
        properties: {
          category: 1,
          scalarA,
          scalarB,
          isTaperedRiver: 1,
          name: r.name,
        },
        geometry: {
          type: 'LineString',
          coordinates: coords,
        },
      });
    }
  }

  const quantPt = (p: Point2D): string =>
    `${Math.round(p[0] * 1e5)}:${Math.round(p[1] * 1e5)}`;

  // Deduplicate shared physical land-road segments in surface-priority order
  // (King's Road `paved-road` 3 -> `unpaved-road` 2 -> `trail` 1) so shared paved highways
  // render once without overlapping dashed unpaved lines on top!
  const seenLandSegments = new Set<string>();
  const seenSeaSegments = new Set<string>();
  const routeFeatures: GeoJSON.Feature[] = [];
  const allSurfaceRoutes = state.ruralRoutes?.length
    ? [...state.routes, ...state.ruralRoutes]
    : state.routes;
  const landSeaRiverRoutes = allSurfaceRoutes
    .filter((r) => r.medium === 'land' || r.medium === 'sea' || r.medium === 'river')
    .map((r) => {
      const surfaceCat =
        r.medium === 'sea' || r.medium === 'river'
          ? 4
          : r.surface === 'paved-road'
            ? 3
            : r.surface === 'unpaved-road'
              ? 2
              : 1;
      return { r, surfaceCat };
    })
    .sort((a, b) => b.surfaceCat - a.surfaceCat || a.r.id - b.r.id);

  for (const { r, surfaceCat } of landSeaRiverRoutes) {
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const scalarA = r.traffic.trade + r.traffic.administrative;
    const isMaritime = r.medium === 'sea' || r.medium === 'river';
    const seenSet = isMaritime ? seenSeaSegments : seenLandSegments;
    // scalarB distinguishes river routes (2) from ocean sea lanes (1) and land roads (0)
    const scalarB = r.medium === 'river' ? 2 : r.medium === 'sea' ? 1 : 0;

    let run: Array<Point2D> = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const ka = quantPt(a);
      const kb = quantPt(b);
      if (ka === kb) continue;
      const segKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenSet.has(segKey)) {
        if (run.length >= 2) {
          routeFeatures.push({
            type: 'Feature',
            id: r.id,
            properties: { category: surfaceCat, scalarA, scalarB },
            geometry: { type: 'LineString', coordinates: run },
          });
        }
        run = [];
      } else {
        seenSet.add(segKey);
        if (run.length === 0) {
          run.push(a, b);
        } else {
          run.push(b);
        }
      }
    }
    if (run.length >= 2) {
      routeFeatures.push({
        type: 'Feature',
        id: r.id,
        properties: { category: surfaceCat, scalarA, scalarB },
        geometry: { type: 'LineString', coordinates: run },
      });
    }
  }

  const seenRailSegments = new Set<string>();
  const railFeatures: GeoJSON.Feature[] = [];
  for (const r of state.routes) {
    if (r.medium !== 'rail') continue;
    const pts = flatCoordsToLine(r.coordinates);
    if (pts.length < 2) continue;
    const scalarA = r.traffic.trade + r.traffic.administrative;
    // Segment i (point i to point i + 1) is underground when a span [a, b] has a <= i < b.
    // Portals are the span end points a and b.
    const tunnelSeg = new Uint8Array(pts.length);
    const portal = new Uint8Array(pts.length);
    for (const [a, b] of r.tunnelSpans ?? []) {
      const lo = Math.max(0, Math.min(a, b));
      const hi = Math.min(pts.length - 1, Math.max(a, b));
      if (hi <= lo) continue;
      for (let i = lo; i < hi; i++) tunnelSeg[i] = 1;
      portal[lo] = 1;
      portal[hi] = 1;
    }
    let run: Array<Point2D> = [];
    let runTunnel = 0;
    let runStartIdx = 0;
    let runEndIdx = 0;
    const flush = () => {
      if (run.length >= 2) {
        railFeatures.push({
          type: 'Feature',
          id: r.id,
          properties: runTunnel
            ? {
                category: 5,
                scalarA,
                scalarB: 1,
                tunnel: 1,
                portalStart: portal[runStartIdx]!,
                portalEnd: portal[runEndIdx]!,
              }
            : { category: 5, scalarA, scalarB: 0 },
          geometry: { type: 'LineString', coordinates: run },
        });
      }
      run = [];
    };

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const ka = quantPt(a);
      const kb = quantPt(b);
      if (ka === kb) continue;
      const segKey = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      if (seenRailSegments.has(segKey)) {
        flush();
      } else {
        seenRailSegments.add(segKey);
        const segTunnel = tunnelSeg[i]!;
        if (run.length > 0 && segTunnel !== runTunnel) flush();
        if (run.length === 0) {
          run.push(a, b);
          runTunnel = segTunnel;
          runStartIdx = i;
        } else {
          run.push(b);
        }
        runEndIdx = i + 1;
      }
    }
    flush();
  }

  // Open-line passing loops (single track) and intermediate refuges (double track) from railStretchCapacities.
  // Drawn as single 2.7 m tracks (scalarB = PASSING_LOOP_SCALAR_B) visible from track-detail zoom.
  {
    const capacities = railStretchCapacities(state);
    const radiusM = meta.planetRadiusMeters;
    const mPerDegLat = (radiusM * Math.PI) / 180;
    const trackSpacingM = VICTORIAN_RAIL_PARAMS.trackSpacingM;
    const openTrackCentreM = trackSpacingM * 0.5;
    const divM = 30;
    const goodsLenM = goodsTrainLengthFor(VICTORIAN_RAIL_PARAMS);
    const minStationClearM = 1_200;
    let loopSeq = 0;

    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      const cap = capacities.get(r.id);
      if (!cap || cap.holdingAlongM.length === 0) continue;
      const pts = flatCoordsToLine(r.coordinates);
      if (pts.length < 2) continue;

      const cumM = new Float64Array(pts.length);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const midLatRad = ((a[1] + b[1]) * 0.5 * Math.PI) / 180;
        const mPerDegLon = Math.max(1e-3, mPerDegLat * Math.cos(midLatRad));
        cumM[i] = cumM[i - 1]! + Math.hypot((b[0] - a[0]) * mPerDegLon, (b[1] - a[1]) * mPerDegLat);
      }
      const totalM = cumM[pts.length - 1]!;
      const standM = cap.singleTrack ? Math.min(200, goodsLenM) : goodsLenM;
      const halfSpanM = standM * 0.5 + divM;
      if (totalM < 2 * minStationClearM + 2 * halfSpanM) continue;

      const blockedSeg = new Uint8Array(pts.length);
      for (const [a, b] of r.tunnelSpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
      }
      for (const [a, b] of r.sharedSpans ?? []) {
        const lo = Math.max(0, Math.min(a, b));
        const hi = Math.min(pts.length - 1, Math.max(a, b));
        for (let i = lo; i < hi; i++) blockedSeg[i] = 1;
      }

      const sampleAt = (sM: number): { lon: number; lat: number; nx: number; ny: number; mPerDegLon: number; blocked: boolean } => {
        const s = clamp(sM, 0, totalM);
        let lo = 0;
        let hi = pts.length - 2;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (cumM[mid]! <= s) lo = mid;
          else hi = mid - 1;
        }
        const segLen = Math.max(1e-6, cumM[lo + 1]! - cumM[lo]!);
        const t = clamp((s - cumM[lo]!) / segLen, 0, 1);
        const a = pts[lo]!;
        const b = pts[lo + 1]!;
        const lon = a[0] + (b[0] - a[0]) * t;
        const lat = a[1] + (b[1] - a[1]) * t;
        const mPerDegLon = Math.max(1e-3, mPerDegLat * Math.cos((lat * Math.PI) / 180));
        const dxM = (b[0] - a[0]) * mPerDegLon;
        const dyM = (b[1] - a[1]) * mPerDegLat;
        const lenM = Math.max(1e-6, Math.hypot(dxM, dyM));
        // Left unit normal in local east/north metres.
        const nx = -dyM / lenM;
        const ny = dxM / lenM;
        return { lon, lat, nx, ny, mPerDegLon, blocked: blockedSeg[lo] === 1 };
      };

      const scalarA = r.traffic.trade + r.traffic.administrative;
      const offsets: ReadonlyArray<readonly [number, number]> = cap.singleTrack
        ? [[0, trackSpacingM]]
        : [
            [openTrackCentreM, trackSpacingM],
            [-openTrackCentreM, -trackSpacingM],
          ];

      for (const centerM of cap.holdingAlongM) {
        if (centerM - halfSpanM < minStationClearM || centerM + halfSpanM > totalM - minStationClearM) continue;
        const s0 = centerM - halfSpanM;
        const s1 = centerM + halfSpanM;
        const steps = Math.max(8, Math.ceil((2 * halfSpanM) / 45));
        const samples: Array<{ u: number; p: ReturnType<typeof sampleAt> }> = [];
        let blocked = false;
        for (let k = 0; k <= steps; k++) {
          const frac = k / steps;
          const u = frac * 2 * halfSpanM;
          const p = sampleAt(s0 + u);
          if (p.blocked) {
            blocked = true;
            break;
          }
          samples.push({ u, p });
        }
        if (blocked || samples.length < 4) continue;
        // Include exact end samples at s0, s0 + divM, s1 - divM, s1 for crisp turnout knees.
        const keyOffsets = [0, divM * 0.5, divM, 2 * halfSpanM - divM, 2 * halfSpanM - divM * 0.5, 2 * halfSpanM];
        const allU = Array.from(new Set([...samples.map((x) => x.u), ...keyOffsets])).sort((a, b) => a - b);
        const evaluated = allU.map((u) => ({ u, p: sampleAt(s0 + u) }));
        if (evaluated.some((x) => x.p.blocked)) continue;
        const totalSpan = s1 - s0;

        for (const [baseOff, latOff] of offsets) {
          const coords: Point2D[] = [];
          for (const { u, p } of evaluated) {
            let blend = 1;
            if (u < divM) {
              blend = 0.5 * (1 - Math.cos((Math.PI * u) / divM));
            } else if (u > totalSpan - divM) {
              blend = 0.5 * (1 - Math.cos((Math.PI * (totalSpan - u)) / divM));
            }
            const offM = baseOff + latOff * blend;
            coords.push([p.lon + (p.nx * offM) / p.mPerDegLon, p.lat + (p.ny * offM) / mPerDegLat]);
          }
          loopSeq++;
          railFeatures.push({
            type: 'Feature',
            id: -(100_000 + loopSeq),
            properties: {
              category: 5,
              scalarA,
              scalarB: PASSING_LOOP_SCALAR_B,
              passingLoop: 1,
              singleTrack: cap.singleTrack ? 1 : 0,
              routeId: r.id,
            },
            geometry: { type: 'LineString', coordinates: coords },
          });
        }
      }
    }
  }

  // Train services: one piece per service per stretch it runs over, with the service's index (its
  // colour) and its slot among the services sharing that stretch (drawn side by side).
  const railServiceFeatures: GeoJSON.Feature[] = [];
  /** Which way a positive slot moves a service line: +1 to the left of its drawn direction, -1 to the right. */
  const BRANCH_LEFT_SLOT_SIGN = 1;
  {
    // Passenger and goods services are both drawn (goods as a chain of wagons, category 9), over the same track.
    const services = state.railServices ?? [];
    // A line's short workings are drawn as the line (rail-service-patterns.ts rule 1): where one runs
    // a station beyond the line's end, the line is drawn on over that stretch in its own colour.
    const pathsOf = (sv: RailService): Array<{ stationIds: number[]; routeIds: number[] }> => [sv, ...(sv.shortWorkings ?? [])];
    const byRoute = new Map<number, number[]>();
    for (const sv of services)
      for (const id of new Set(pathsOf(sv).flatMap((p) => p.routeIds))) (byRoute.get(id) ?? byRoute.set(id, []).get(id)!).push(sv.id);
    const routeById = new Map(state.routes.map((r) => [r.id, r]));
    // Colours: services that share a station or a stretch never share a colour (greedy, most
    // entangled first), so every service can be followed through the ten-colour palette.
    const meets = new Map<number, Set<number>>(services.map((sv) => [sv.id, new Set<number>()]));
    const atStation = new Map<number, number[]>();
    for (const sv of services)
      for (const st of new Set(pathsOf(sv).flatMap((p) => p.stationIds))) (atStation.get(st) ?? atStation.set(st, []).get(st)!).push(sv.id);
    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      for (const st of [r.fromSettlementId, r.toSettlementId]) {
        const list = atStation.get(st);
        if (list) for (const id of byRoute.get(r.id) ?? []) if (!list.includes(id)) list.push(id);
      }
    }
    // Services meet where they share a station, and where they call at the two ends of one stretch
    // of track (lines a stretch apart lie side by side on the map and need telling apart too).
    const groups: number[][] = [...atStation.values(), ...byRoute.values()];
    for (const r of state.routes) {
      if (r.medium !== 'rail') continue;
      groups.push([...new Set([...(atStation.get(r.fromSettlementId) ?? []), ...(atStation.get(r.toSettlementId) ?? [])])]);
    }
    for (const group of groups) for (const a of group) for (const b of group) if (a !== b) meets.get(a)?.add(b);
    // The palette as the renderer draws it (default-shaders.ts, service lines), to pick for each
    // service the free colour least like those of the services it meets (owner, 2026-11-19:
    // neighbouring lines must be easy to tell apart).
    const PALETTE: ReadonlyArray<readonly [number, number, number]> = [
      [0.85, 0.11, 0.11], [0.96, 0.52, 0.04], [0.85, 0.72, 0.0], [0.13, 0.59, 0.2], [0.62, 0.85, 0.1],
      [0.89, 0.13, 0.62], [0.58, 0.29, 0.84], [0.08, 0.08, 0.08], [0.99, 0.6, 0.72], [0.0, 0.8, 0.8],
    ];
    const apart = (a: number, b: number): number => Math.hypot(PALETTE[a]![0] - PALETTE[b]![0], PALETTE[a]![1] - PALETTE[b]![1], PALETTE[a]![2] - PALETTE[b]![2]);
    const colour = new Map<number, number>();
    // Passenger services are coloured first, among themselves, so goods services never change their
    // colours; goods services then take colours apart from every service they meet, passenger or
    // goods. One palette for both: a goods line is told from a passenger one by its look (drawn as a
    // chain of wagons, default-shaders.ts), and from the lines beside it by its colour.
    const isGoods = (sv: RailService): boolean => sv.kind === 'goods';
    const goodsIds = new Set(services.filter(isGoods).map((sv) => sv.id));
    // Expresses (category 10, `express: 1`) are coloured after the all-stations lines, so adding
    // one never recolours a line, and before goods.
    const isExpress = (sv: RailService): boolean => sv.pattern === 'express';
    const expressIds = new Set(services.filter(isExpress).map((sv) => sv.id));
    const rank = (sv: RailService): number => (isGoods(sv) ? 2 : isExpress(sv) ? 1 : 0);
    // How entangled a service is: a passenger service counts only the passenger services it meets.
    const tangle = (sv: RailService): number =>
      isGoods(sv) ? meets.get(sv.id)!.size : [...meets.get(sv.id)!].filter((o) => !goodsIds.has(o)).length;
    const colourOrder = [...services].sort(
      (x, y) => rank(x) - rank(y) || tangle(y) - tangle(x) || x.id - y.id,
    );
    for (const sv of colourOrder) {
      const near = [...meets.get(sv.id)!].map((o) => colour.get(o)).filter((c): c is number => c !== undefined);
      const used = new Array<number>(PALETTE.length).fill(0);
      for (const c of colour.values()) used[c]!++;
      // Free colours first; of those, the one furthest from every neighbour's, then the least used.
      let best = -1;
      let bestKey: [number, number, number] = [0, 0, 0];
      for (let k = 0; k < PALETTE.length; k++) {
        const free = near.includes(k) ? 0 : 1;
        const gap = near.length > 0 ? Math.min(...near.map((c) => apart(k, c))) : 1;
        const key: [number, number, number] = [free, gap, -used[k]!];
        if (best === -1 || key[0] > bestKey[0] || (key[0] === bestKey[0] && (key[1] > bestKey[1] + 1e-9 || (Math.abs(key[1] - bestKey[1]) <= 1e-9 && key[2] > bestKey[2])))) {
          best = k;
          bestKey = key;
        }
      }
      colour.set(sv.id, best);
    }
    // Lanes: services on a stretch are drawn side by side in one order (by service id) along the
    // whole of a line (owner, 2026-11-19), so each stretch is drawn in the direction the services
    // through it run: stretches a service runs from one onto the next point the same way.
    const flip = new Map<number, boolean>();
    const links = new Map<number, Array<{ to: number; odd: boolean }>>();
    for (const path of services.flatMap(pathsOf)) {
      for (let k = 0; k + 1 < path.routeIds.length; k++) {
        const a = routeById.get(path.routeIds[k]!);
        const b = routeById.get(path.routeIds[k + 1]!);
        if (!a || !b) continue;
        const v = [a.fromSettlementId, a.toSettlementId].find((x) => x === b.fromSettlementId || x === b.toSettlementId);
        if (v === undefined) continue;
        // a runs into v and b out of v when drawn: a flipped xor b flipped must make up for how they are stored.
        const odd = (a.toSettlementId === v) !== (b.fromSettlementId === v);
        (links.get(a.id) ?? links.set(a.id, []).get(a.id)!).push({ to: b.id, odd });
        (links.get(b.id) ?? links.set(b.id, []).get(b.id)!).push({ to: a.id, odd });
      }
    }
    for (const start of [...byRoute.keys()].sort((x, y) => x - y)) {
      if (flip.has(start)) continue;
      flip.set(start, false);
      const queue = [start];
      while (queue.length > 0) {
        const r = queue.shift()!;
        for (const { to, odd } of links.get(r) ?? []) {
          if (flip.has(to)) continue;
          flip.set(to, flip.get(r)! !== odd);
          queue.push(to);
        }
      }
    }
    // A triangle's chord stretch runs on its two lines' track either side of the chord (its
    // sharedSpans). There its services take lanes beside those of the line whose track it is, in
    // that line's direction, so lines sharing track show side by side (owner, 2026-11-19); only
    // the chord's own curve is drawn as its own.
    const pairKey = (a: number, b: number): string => (a < b ? `${a}:${b}` : `${b}:${a}`);
    const railByPair = new Map<string, number>();
    for (const r of state.routes) if (r.medium === 'rail' && !(r.sharedSpans && r.sharedSpans.length)) railByPair.set(pairKey(r.fromSettlementId, r.toSettlementId), r.id);
    const cellToSettlement = new Map(state.settlements.map((st) => [st.cellId, st.id]));
    /** For each line route: the chord services riding on it, with the chord's points that lie on it. */
    const riders = new Map<number, Array<{ sv: number; pts: Point2D[] }>>();
    const ownPart = new Map<number, Point2D[]>();
    for (const [id, svs] of byRoute) {
      const r = routeById.get(id);
      if (!r || !r.sharedSpans || r.sharedSpans.length < 2) continue;
      let junction = -1;
      for (let i = 1; i + 1 < r.cellPath.length && junction < 0; i++) {
        const st = cellToSettlement.get(r.cellPath[i]!);
        if (st !== undefined && railByPair.has(pairKey(r.fromSettlementId, st)) && railByPair.has(pairKey(st, r.toSettlementId))) junction = st;
      }
      if (junction < 0) continue;
      const all = flatCoordsToLine(r.coordinates);
      const [s0, s1] = [...r.sharedSpans].sort((x, y) => x[0] - y[0]);
      const legs: Array<[number, Point2D[]]> = [
        [railByPair.get(pairKey(r.fromSettlementId, junction))!, all.slice(s0![0], s0![1] + 1)],
        [railByPair.get(pairKey(junction, r.toSettlementId))!, all.slice(s1![0], s1![1] + 1)],
      ];
      for (const [leg, legPts] of legs) for (const sv of svs) (riders.get(leg) ?? riders.set(leg, []).get(leg)!).push({ sv, pts: legPts });
      ownPart.set(id, all.slice(s0![1], s1![0] + 1));
    }
    // A branch through a junction in open country runs on another line's track at one end (or both)
    // out to its junction (its sharedSpans touch its ends; no station joins them). There too its
    // services take lanes beside those of the line whose track it is (owner, 2026-11-21).
    const railFrom = new Map<number, Route[]>();
    for (const r of state.routes) {
      if (r.medium !== 'rail' || (r.sharedSpans && r.sharedSpans.length)) continue;
      for (const st of [r.fromSettlementId, r.toSettlementId]) (railFrom.get(st) ?? railFrom.set(st, []).get(st)!).push(r);
    }
    /** The line route leaving station `st` by the same first cell as `cells` (read from `st`). */
    const trunkFrom = (st: number, cells: ArrayLike<number>, fromStart: boolean): Route | undefined => {
      const n = cells.length;
      const second = fromStart ? cells[1] : cells[n - 2];
      return (railFrom.get(st) ?? []).find((t) => {
        const m = t.cellPath.length;
        return t.fromSettlementId === st ? t.cellPath[1] === second : t.cellPath[m - 2] === second;
      });
    };
    /** Branches drawn whole at one lane: route id → the trunk they share track with, their side of it, and whether they run the trunk's way. */
    const branches = new Map<number, { trunk: number; side: number; shared: Point2D[] }>();
    for (const [id, svs] of byRoute) {
      const r = routeById.get(id);
      if (!r || !r.sharedSpans || r.sharedSpans.length !== 1 || ownPart.has(id)) continue;
      void svs;
      const all = flatCoordsToLine(r.coordinates);
      const last = all.length - 1;
      const [a0, b0] = r.sharedSpans[0]!;
      const a = Math.min(a0, b0);
      const b = Math.max(a0, b0);
      const atStart = a === 0;
      if (!atStart && b !== last) continue;
      const trunk = trunkFrom(atStart ? r.fromSettlementId : r.toSettlementId, r.cellPath, atStart);
      if (!trunk || b - a < 1) continue;
      // Which side of the track the branch leaves by: the turn from the track's way at the junction
      // (running out from the station) to the branch's way on, a few points beyond.
      const shared = all.slice(a, b + 1);
      const j = atStart ? b : a;
      const before = atStart ? all[Math.max(0, j - 1)]! : all[Math.min(last, j + 1)]!;
      const after = atStart ? all[Math.min(last, j + 3)]! : all[Math.max(0, j - 3)]!;
      const here = all[j]!;
      const cross = (here[0] - before[0]) * (after[1] - here[1]) - (here[1] - before[1]) * (after[0] - here[0]);
      // side is +1 (left of the way out from the station) or -1, in the shared run's own order station → junction.
      branches.set(id, { trunk: trunk.id, side: cross >= 0 ? 1 : -1, shared: atStart ? shared : [...shared].reverse() });
    }
    /** For each trunk: the branch services riding it, their side (in the trunk's drawn direction). */
    const branchRiders = new Map<number, Array<{ sv: number; side: number; route: number }>>();
    const sameWay = (pts: Point2D[], along: Point2D[]): Point2D[] => {
      // Orient `pts` (a run of `along`'s points) the way `along` runs.
      const first = along.findIndex((p) => p[0] === pts[0]![0] && p[1] === pts[0]![1]);
      const last = along.findIndex((p) => p[0] === pts[pts.length - 1]![0] && p[1] === pts[pts.length - 1]![1]);
      return first >= 0 && last >= 0 && first > last ? [...pts].reverse() : pts;
    };
    const emit = (sv: number, slot: number, coords: Point2D[], lanes: number, band: number, route: number): void => {
      if (coords.length < 2) return;
      // Goods services are category 9 (drawn as a chain of wagons) and tagged `goods: 1`; expresses
      // category 10 (a double line: two bands of the colour with a light rule between) with `express: 1`.
      // `lanes`: how many services share the stretch (slots run from -(lanes - 1) / 2 to (lanes - 1) / 2),
      // `route`: the stretch of track it is drawn along; and `band`: its place among them by service id, its band across each running track at street
      // zoom (line-buffer.ts serviceLaneCode; the stations' tracks order theirs the same way,
      // generator station-layout.ts `assignStationServices`).
      const goods = goodsIds.has(sv);
      const express = expressIds.has(sv);
      railServiceFeatures.push({
        type: 'Feature',
        id: sv,
        properties: goods
          ? { category: 9, scalarA: colour.get(sv) ?? sv, scalarB: slot, serviceId: sv, lanes, band, route, goods: 1 }
          : express
            ? { category: 10, scalarA: colour.get(sv) ?? sv, scalarB: slot, serviceId: sv, lanes, band, route, express: 1 }
            : { category: 8, scalarA: colour.get(sv) ?? sv, scalarB: slot, serviceId: sv, lanes, band, route },
        geometry: { type: 'LineString', coordinates: coords },
      });
    };
    // Each trunk's drawn points (in its drawn direction), for orienting its branches.
    const drawnPts = new Map<number, Point2D[]>();
    for (const id of new Set([...byRoute.keys(), ...riders.keys(), ...[...branches.values()].map((b) => b.trunk)])) {
      const r = routeById.get(id);
      if (!r) continue;
      const pts = ownPart.get(id) ?? flatCoordsToLine(r.coordinates);
      if (flip.get(id)) pts.reverse();
      drawnPts.set(id, pts);
    }
    /** Whether `run` (station → junction) runs the way `along` is drawn. */
    // The run starts at the station, an end of the trunk: it runs the trunk's way when the trunk is drawn from that end.
    const runsSameWay = (run: Point2D[], along: Point2D[]): boolean => {
      const first = along[0]!;
      const last = along[along.length - 1]!;
      const d0 = (first[0] - run[0]![0]) ** 2 + (first[1] - run[0]![1]) ** 2;
      const d1 = (last[0] - run[0]![0]) ** 2 + (last[1] - run[0]![1]) ** 2;
      return d0 <= d1;
    };
    const branchWay = new Map<number, boolean>();
    for (const [id, b] of branches) {
      const along = drawnPts.get(b.trunk);
      if (!along) continue;
      const same = runsSameWay(b.shared, along);
      branchWay.set(id, same);
      for (const sv of byRoute.get(id) ?? []) (branchRiders.get(b.trunk) ?? branchRiders.set(b.trunk, []).get(b.trunk)!).push({ sv, side: same ? b.side : -b.side, route: id });
    }
    const slotOnTrunk = new Map<string, number>();
    const lanesOnTrunk = new Map<string, number>();
    const bandOnTrunk = new Map<string, number>();
    const lineIds = new Set([...byRoute.keys(), ...riders.keys(), ...branchRiders.keys()]);
    for (const id of [...lineIds].sort((a, b) => a - b)) {
      const r = routeById.get(id);
      if (!r || branches.has(id)) continue;
      const pts = drawnPts.get(id) ?? flatCoordsToLine(r.coordinates);
      if (pts.length < 2) continue;
      const own = [...(byRoute.get(id) ?? [])];
      const ride = riders.get(id) ?? [];
      const bRide = branchRiders.get(id) ?? [];
      // Branch services take the lanes on the side their branch leaves by (owner, 2026-11-21: lines
      // meeting outside a station run side by side and line up where they part).
      const left = [...new Set(bRide.filter((x) => x.side > 0).map((x) => x.sv))].sort((a, b) => a - b);
      const right = [...new Set(bRide.filter((x) => x.side <= 0).map((x) => x.sv))].sort((a, b) => a - b);
      const middle = [...new Set([...own, ...ride.map((x) => x.sv)])].filter((sv) => !left.includes(sv) && !right.includes(sv)).sort((a, b) => a - b);
      const lanes = BRANCH_LEFT_SLOT_SIGN > 0 ? [...right, ...middle, ...left] : [...left, ...middle, ...right];
      const slotOf = (sv: number): number => lanes.indexOf(sv) - (lanes.length - 1) / 2;
      for (const x of bRide) slotOnTrunk.set(`${x.route}:${x.sv}`, slotOf(x.sv));
      for (const x of bRide) lanesOnTrunk.set(`${x.route}:${x.sv}`, lanes.length);
      const byId = [...lanes].sort((a, b) => a - b);
      for (const x of bRide) bandOnTrunk.set(`${x.route}:${x.sv}`, byId.indexOf(x.sv));
      if (ownPart.has(id)) {
        own.sort((a, b) => a - b).forEach((sv, k) => emit(sv, k - (own.length - 1) / 2, pts, own.length, k, id));
        continue;
      }
      for (const sv of own) emit(sv, slotOf(sv), pts, lanes.length, byId.indexOf(sv), id);
      for (const x of ride) emit(x.sv, slotOf(x.sv), sameWay(x.pts, pts), lanes.length, byId.indexOf(x.sv), id);
    }
    // A branch is drawn whole, shared run and its own track, at the lane it has on the trunk, so its
    // line runs on unbroken where it leaves the track.
    for (const [id] of branches) {
      const r = routeById.get(id)!;
      const all = flatCoordsToLine(r.coordinates);
      const b = branches.get(id)!;
      const atStart = Math.min(...r.sharedSpans![0]!) === 0;
      // Drawn from the station along the shared run, out past the junction.
      const pts = atStart ? all : [...all].reverse();
      const same = branchWay.get(id) ?? true;
      for (const sv of byRoute.get(id) ?? []) {
        const slot = slotOnTrunk.get(`${id}:${sv}`);
        if (slot === undefined) continue;
        emit(sv, same ? slot : -slot, pts, lanesOnTrunk.get(`${id}:${sv}`) ?? 1, bandOnTrunk.get(`${id}:${sv}`) ?? 0, id);
      }
      void b;
    }
  }

  const airshipFeatures: GeoJSON.Feature[] = state.routes
    .filter((r) => r.medium === 'airship')
    .map((r) => ({
      type: 'Feature',
      id: r.id,
      properties: {
        category: 6,
        scalarA: r.traffic.trade + r.traffic.administrative,
        scalarB: 0,
      },
      geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
    }));

  const teleportHubIds = new Set<number>();
  const teleportationFeatures: GeoJSON.Feature[] = [];
  for (const r of state.routes) {
    if (r.medium !== 'teleportation') continue;
    teleportHubIds.add(r.fromSettlementId);
    teleportHubIds.add(r.toSettlementId);
    teleportationFeatures.push({
      type: 'Feature',
      id: r.id,
      properties: {
        category: 7,
        scalarA: r.traffic.trade + r.traffic.administrative,
        scalarB: 0,
      },
      geometry: { type: 'LineString', coordinates: flatCoordsToLine(r.coordinates) },
    });
  }

  if (teleportHubIds.size > 0) {
    const hubRingSegments = 27; // 27 segments + 1 closing vertex = 28-vertex closed LineString
    const radiusLat = 0.012 * (maxLat - minLat);
    for (const s of state.settlements) {
      if (!teleportHubIds.has(s.id)) continue;
      const cosLat = Math.max(0.15, Math.cos((s.lat * Math.PI) / 180));
      const radiusLon = radiusLat / cosLat;
      const ringCoords: Array<Point2D> = [];
      for (let k = 0; k < hubRingSegments; k++) {
        const theta = (k / hubRingSegments) * Math.PI * 2;
        ringCoords.push([s.lon + radiusLon * Math.cos(theta), s.lat + radiusLat * Math.sin(theta)]);
      }
      ringCoords.push([ringCoords[0]![0], ringCoords[0]![1]]);
      teleportationFeatures.push({
        type: 'Feature',
        id: 200_000 + s.id,
        properties: {
          category: 8,
          scalarA: 1,
          scalarB: 1,
        },
        geometry: { type: 'LineString', coordinates: ringCoords },
      });
    }
  }

  const settlementPoints: GeoJSON.Feature[] = state.settlements.map((s) => {
    const isCapital = s.administrativeTier === 'capital';
    const category = isCapital
      ? 4
      : s.administrativeTier === 'provincial'
        ? 3
        : s.administrativeTier === 'municipal'
          ? 2
          : 1;
    const minZoom = isCapital ? 0 : 4;
    const priority = isCapital
      ? 40
      : 20 + ((Math.imul(s.id, 2654435761) >>> 0) / 4294967296) * 0.99;
    return {
      type: 'Feature',
      id: s.id,
      properties: {
        name: s.name,
        tier: s.administrativeTier,
        population: s.population,
        category,
        minZoom,
        priority,
      },
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
    };
  });

  const polityLabelPoints = buildPolityRealmLabels(state);

  return {
    'map-ocean': { type: 'FeatureCollection', features: mapOceanFeatures },
    landmass: { type: 'FeatureCollection', features: landmassFeatures },
    coastlines: { type: 'FeatureCollection', features: coastlineFeatures },
    lakes: { type: 'FeatureCollection', features: lakeFeatures },
    biomes: { type: 'FeatureCollection', features: biomeFeatures },
    polities: { type: 'FeatureCollection', features: polityFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    rivers: { type: 'FeatureCollection', features: riverFeatures },
    routes: { type: 'FeatureCollection', features: routeFeatures },
    rails: { type: 'FeatureCollection', features: railFeatures },
    'rail-services': { type: 'FeatureCollection', features: railServiceFeatures },
    airships: { type: 'FeatureCollection', features: airshipFeatures },
    teleportation: { type: 'FeatureCollection', features: teleportationFeatures },
    'map-frame': { type: 'FeatureCollection', features: mapFrameFeatures },
    'country-labels': {
      type: 'FeatureCollection',
      features: polityLabelPoints,
    },
    'city-labels': {
      type: 'FeatureCollection',
      features: settlementPoints,
    },
    'mines-quarries': {
      type: 'FeatureCollection',
      features: (state.ruralSites ?? [])
        .filter((s) => s.category === 'mining')
        .map((s) => ({
          type: 'Feature' as const,
          id: 600_000 + s.id,
          properties: {
            name: s.name,
            kind: s.kind,
            category: 43,
            priority: s.kind === 'mine' ? 76 : 68,
            minZoom: 4,
          },
          geometry: {
            type: 'Point' as const,
            coordinates: [s.lon, s.lat],
          },
        })),
    },
    'rural-sites': buildRuralSitesGeoJsonSource(state),
  };
}

/**
 * Lazily builds the land-cell grid outlines overlay (`cells`).
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms and 0 KB while hidden.
 */
export function buildCellsGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  const { mesh, cells } = state;
  const cellFeatures: GeoJSON.Feature[] = [];
  for (let c = 0; c < mesh.cellCount; c++) {
    if (cells.elevationMeters[c]! < 0) continue;
    const ring: Array<[number, number]> = [];
    for (let k = mesh.cellVertexOffsets[c]!; k < mesh.cellVertexOffsets[c + 1]!; k++) {
      const v = mesh.cellVertexIds[k]!;
      ring.push([mesh.vertexLon[v]!, mesh.vertexLat[v]!]);
    }
    if (ring.length < 3) continue;
    ring.push(ring[0]!);
    cellFeatures.push({
      type: 'Feature',
      id: c + 1,
      properties: { category: 0, cell: c },
      geometry: { type: 'LineString', coordinates: ring },
    });
  }
  return { type: 'FeatureCollection', features: cellFeatures };
}

export const buildWorldGeoJson = buildWorldGeoJsonSources;

const OVERLAY_STRIPE_MIN_SHARE = 0.1;

interface ShareOverlayConfig {
  palette: readonly string[];
  entities: ReadonlyArray<{ id: number; colorHex: string }>;
  primaryIdArr: Uint16Array;
  shareOffsets: Uint32Array;
  shareIds: Uint16Array;
  shareWeights: Uint8Array;
  seedKey: string;
  prebuiltTopo?: VoronoiTopology;
}

/**
 * Shared on-demand GeoJSON builder for multi-share hatched map overlays (Religions, Languages,
 * and future Cultures). Packs quantized 4-bit proportional weights (`0..10`) for ALL 16 palette
 * slots simultaneously across `category`, `scalarA`, and `scalarB` (20 + 20 + 24 = 64 exact
 * integer bits in IEEE-754 float32), supporting arbitrarily many overlapping shares per region.
 */
function buildShareOverlayGeoJsonSource(
  state: WorldState,
  config: ShareOverlayConfig,
): GeoJSON.FeatureCollection {
  const { meta, mesh, cells } = state;
  if (config.entities.length === 0 || mesh.cellCount === 0) {
    return { type: 'FeatureCollection', features: [] };
  }

  const paletteLookup = new Map<string, number>();
  for (let i = 0; i < config.palette.length; i++) {
    paletteLookup.set(config.palette[i]!.toLowerCase(), i);
  }
  const slotById = new Map<number, number>();
  for (const e of config.entities) {
    const slot = paletteLookup.get(e.colorHex.toLowerCase()) ?? ((e.id - 1) & 15);
    slotById.set(e.id, slot);
  }

  const n = mesh.cellCount;
  const cellReg = new Int32Array(n);
  const mixToRegId = new Map<string, number>();
  const regPacked: Array<[number, number, number]> = [[0, 0, 0]]; // 1-indexed
  const slotShares = new Float64Array(16);
  const slotQuant = new Uint8Array(16);
  const hasCsr = config.shareOffsets.length === n + 1;

  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const primaryId = config.primaryIdArr[c]!;
    if (primaryId <= 0) continue;

    slotShares.fill(0);
    if (hasCsr) {
      const start = config.shareOffsets[c]!;
      const end = config.shareOffsets[c + 1]!;
      for (let k = start; k < end; k++) {
        const entryId = config.shareIds[k]!;
        const w = config.shareWeights[k]! / 255;
        if (entryId <= 0 || w <= 0) continue;
        const slot = slotById.get(entryId) ?? ((entryId - 1) & 15);
        slotShares[slot] = slotShares[slot]! + w;
      }
    }
    let bestSlot = slotById.get(primaryId) ?? ((primaryId - 1) & 15);
    let bestVal = slotShares[bestSlot]!;
    if (bestVal <= 0) {
      slotShares[bestSlot] = 1;
      bestVal = 1;
    }

    slotQuant.fill(0);
    let anyActive = false;
    for (let s = 0; s < 16; s++) {
      const sh = slotShares[s]!;
      if (sh > bestVal) {
        bestVal = sh;
        bestSlot = s;
      }
      if (sh >= OVERLAY_STRIPE_MIN_SHARE) {
        slotQuant[s] = Math.max(1, Math.min(10, Math.round(sh * 10)));
        anyActive = true;
      }
    }
    if (!anyActive) {
      slotQuant[bestSlot] = 10;
    }

    const w0 =
      slotQuant[0]! |
      (slotQuant[1]! << 4) |
      (slotQuant[2]! << 8) |
      (slotQuant[3]! << 12) |
      (slotQuant[4]! << 16);
    const w1 =
      slotQuant[5]! |
      (slotQuant[6]! << 4) |
      (slotQuant[7]! << 8) |
      (slotQuant[8]! << 12) |
      (slotQuant[9]! << 16);
    const w2 =
      slotQuant[10]! |
      (slotQuant[11]! << 4) |
      (slotQuant[12]! << 8) |
      (slotQuant[13]! << 12) |
      (slotQuant[14]! << 16) |
      (slotQuant[15]! << 20);

    const key = `${w0}:${w1}:${w2}`;
    let regId = mixToRegId.get(key);
    if (regId === undefined) {
      regId = regPacked.length;
      mixToRegId.set(key, regId);
      regPacked.push([w0, w1, w2]);
    }
    cellReg[c] = regId;
  }

  const topo = config.prebuiltTopo ?? buildVoronoiTopology(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => cellReg[c]!,
    deriveSeed(meta.worldSeed, config.seedKey),
  );

  const features: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const reg of sortedRegs) {
    const [w0, w1, w2] = regPacked[reg] ?? [0, 0, 0];
    for (const polyRings of graph.polygonsByRegion.get(reg)!) {
      features.push({
        type: 'Feature',
        id: features.length + 1,
        properties: { category: w0, scalarA: w1, scalarB: w2 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  return { type: 'FeatureCollection', features };
}

/**
 * Standalone on-demand GeoJSON builder for the Religions map overlay.
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildReligionGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  return buildShareOverlayGeoJsonSource(state, {
    palette: RELIGION_PALETTE,
    entities: state.religions,
    primaryIdArr: state.cells.religionId,
    shareOffsets: state.cells.religionShareOffsets,
    shareIds: state.cells.religionShareIds,
    shareWeights: state.cells.religionShareWeights,
    seedKey: 'tiles:religions',
    prebuiltTopo,
  });
}

/**
 * Standalone on-demand GeoJSON builder for the Languages map overlay.
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildLanguageGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  return buildShareOverlayGeoJsonSource(state, {
    palette: LANGUAGE_PALETTE,
    entities: state.languages,
    primaryIdArr: state.cells.languageId,
    shareOffsets: state.cells.languageShareOffsets,
    shareIds: state.cells.languageShareIds,
    shareWeights: state.cells.languageShareWeights,
    seedKey: 'tiles:languages',
    prebuiltTopo,
  });
}

/**
 * Standalone on-demand GeoJSON builder for the Cultures map overlay.
 * Intentionally NOT called by `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildCultureGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  return buildShareOverlayGeoJsonSource(state, {
    palette: CULTURE_PALETTE,
    entities: state.cultures,
    primaryIdArr: state.cells.cultureId,
    shareOffsets: state.cells.cultureShareOffsets,
    shareIds: state.cells.cultureShareIds,
    shareWeights: state.cells.cultureShareWeights,
    seedKey: 'tiles:cultures',
    prebuiltTopo,
  });
}

export interface SubdivisionOverlaySources {
  polygons: GeoJSON.FeatureCollection;
  borders: GeoJSON.FeatureCollection;
  labels: GeoJSON.FeatureCollection;
}

function computeRegionLabelAnchors(
  state: WorldState,
  regionIdArr: Uint16Array,
  avoidPointsByRegion: ReadonlyMap<number, ReadonlyArray<[number, number]>>,
): Map<number, [number, number]> {
  const { meta, mesh, cells } = state;
  const anchors = new Map<number, [number, number]>();
  const n = mesh.cellCount;
  if (n === 0 || regionIdArr.length !== n) return anchors;

  const borderDist = new Int16Array(n);
  borderDist.fill(-1);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;

  const sumLon = new Map<number, number>();
  const sumLat = new Map<number, number>();
  const cellCounts = new Map<number, number>();

  for (let c = 0; c < n; c++) {
    const rid = regionIdArr[c]!;
    if (rid === 0 || cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;

    sumLon.set(rid, (sumLon.get(rid) ?? 0) + mesh.cellLon[c]!);
    sumLat.set(rid, (sumLat.get(rid) ?? 0) + mesh.cellLat[c]!);
    cellCounts.set(rid, (cellCounts.get(rid) ?? 0) + 1);

    let isBorder = mesh.cellBoundaryFlags[c] === 1;
    if (!isBorder) {
      const ns = mesh.cellNeighborOffsets[c]!;
      const ne = mesh.cellNeighborOffsets[c + 1]!;
      for (let i = ns; i < ne; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (
          regionIdArr[nb] !== rid ||
          cells.elevationMeters[nb]! < 0 ||
          cells.waterbodyId[nb] !== -1
        ) {
          isBorder = true;
          break;
        }
      }
    }
    if (isBorder) {
      borderDist[c] = 1;
      queue[qTail++] = c;
    }
  }

  while (qHead < qTail) {
    const cur = queue[qHead++]!;
    const rid = regionIdArr[cur]!;
    const nextDist = borderDist[cur]! + 1;
    const ns = mesh.cellNeighborOffsets[cur]!;
    const ne = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = ns; i < ne; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (
        borderDist[nb] === -1 &&
        regionIdArr[nb] === rid &&
        cells.elevationMeters[nb]! >= 0 &&
        cells.waterbodyId[nb] === -1
      ) {
        borderDist[nb] = nextDist;
        queue[qTail++] = nb;
      }
    }
  }

  const lonSpan = Math.max(1e-3, meta.bounds.maxLon - meta.bounds.minLon);
  const latSpan = Math.max(1e-3, meta.bounds.maxLat - meta.bounds.minLat);
  const avoidRadius = Math.max(0.08, Math.min(lonSpan, latSpan) * 0.028);

  const bestCellByRegion = new Map<number, { cellId: number; score: number }>();
  for (let c = 0; c < n; c++) {
    const rid = regionIdArr[c]!;
    if (rid === 0 || cells.elevationMeters[c]! < 0 || cells.waterbodyId[c] !== -1) continue;
    const cnt = cellCounts.get(rid) ?? 1;
    const cx = mesh.cellLon[c]!;
    const cy = mesh.cellLat[c]!;
    const meanLon = (sumLon.get(rid) ?? cx) / cnt;
    const meanLat = (sumLat.get(rid) ?? cy) / cnt;
    const distFromCentroid = Math.hypot(cx - meanLon, cy - meanLat);
    const depth = Math.max(1, borderDist[c]!);

    let avoidPenalty = 0;
    const avoidPts = avoidPointsByRegion.get(rid);
    if (avoidPts) {
      for (let i = 0; i < avoidPts.length; i++) {
        const pt = avoidPts[i]!;
        const d = Math.hypot(cx - pt[0], cy - pt[1]);
        if (d < avoidRadius) {
          avoidPenalty += ((avoidRadius - d) / avoidRadius) * 1.4;
        }
      }
    }

    const score = depth * 1.4 - distFromCentroid * 0.65 - avoidPenalty;
    const prev = bestCellByRegion.get(rid);
    if (!prev || score > prev.score) {
      bestCellByRegion.set(rid, { cellId: c, score });
    }
  }

  for (const [rid, best] of bestCellByRegion.entries()) {
    anchors.set(rid, [mesh.cellLon[best.cellId]!, mesh.cellLat[best.cellId]!]);
  }
  return anchors;
}

/**
 * Standalone on-demand GeoJSON builder for the Provinces overlay (tonal polygons, strictly internal
 * intra-polity borders, and interior uppercase labels). Intentionally NOT called by
 * `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildProvinceOverlaySources(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): SubdivisionOverlaySources {
  const { meta, mesh, cells } = state;
  const provinces = state.provinces ?? [];
  if (provinces.length === 0 || mesh.cellCount === 0) {
    return {
      polygons: { type: 'FeatureCollection', features: [] },
      borders: { type: 'FeatureCollection', features: [] },
      labels: { type: 'FeatureCollection', features: [] },
    };
  }

  const provById = new Map<number, (typeof provinces)[number]>();
  for (const p of provinces) provById.set(p.id, p);

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? cells.provinceId[c]! : 0),
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );

  const polygonFeatures: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const provId of sortedRegs) {
    const prov = provById.get(provId);
    if (!prov) continue;
    for (const polyRings of graph.polygonsByRegion.get(provId)!) {
      polygonFeatures.push({
        type: 'Feature',
        id: provId,
        properties: { category: prov.polityId, scalarA: prov.tintIndex, scalarB: prov.id },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  // Strictly internal intra-polity borders only (never double-draw national borders)
  const borderFeatures: GeoJSON.Feature[] = [];
  for (const ch of graph.chains) {
    if (!ch.isLandBorder) continue;
    if (ch.regLeft <= 0 || ch.regRight <= 0) continue;
    if (ch.pts.length < 2) continue;
    const pLeft = provById.get(ch.regLeft);
    const pRight = provById.get(ch.regRight);
    if (!pLeft || !pRight || pLeft.polityId !== pRight.polityId) continue;
    borderFeatures.push({
      type: 'Feature',
      id: borderFeatures.length + 1,
      properties: { category: pLeft.polityId, scalarA: 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
      },
    });
  }

  const realmAnchors = computePolityLabelAnchors(state);
  const avoidByProv = new Map<number, Array<[number, number]>>();
  for (const p of provinces) {
    const pts: Array<[number, number]> = [];
    const realmPt = realmAnchors.get(p.polityId);
    if (realmPt) pts.push(realmPt);
    avoidByProv.set(p.id, pts);
  }
  for (const s of state.settlements) {
    const provId = s.provinceId ?? cells.provinceId[s.cellId] ?? 0;
    if (provId > 0) {
      avoidByProv.get(provId)?.push([s.lon, s.lat]);
    }
  }

  const anchors = computeRegionLabelAnchors(state, cells.provinceId, avoidByProv);
  const labelFeatures: GeoJSON.Feature[] = [];
  for (const p of provinces) {
    const coords = anchors.get(p.id);
    if (!coords) continue;
    labelFeatures.push({
      type: 'Feature',
      id: 300_000 + p.id,
      properties: {
        name: p.name,
        category: 6,
        priority: 60,
        minZoom: 4,
      },
      geometry: { type: 'Point', coordinates: coords },
    });
  }

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}

/**
 * Standalone on-demand GeoJSON builder for the Municipalities overlay (tonal polygons, strictly
 * internal intra-province borders, and closer-zoom interior labels). Intentionally NOT called by
 * `buildWorldGeoJsonSources` so cold loads pay 0 ms while hidden.
 */
export function buildMunicipalityOverlaySources(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): SubdivisionOverlaySources {
  const { meta, mesh, cells } = state;
  const municipalities = state.municipalities ?? [];
  const muniArr = cells.municipalityId;
  if (municipalities.length === 0 || mesh.cellCount === 0 || !muniArr) {
    return {
      polygons: { type: 'FeatureCollection', features: [] },
      borders: { type: 'FeatureCollection', features: [] },
      labels: { type: 'FeatureCollection', features: [] },
    };
  }

  const muniById = new Map<number, (typeof municipalities)[number]>();
  for (const m of municipalities) muniById.set(m.id, m);

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const graph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? muniArr[c]! : 0),
    deriveSeed(meta.worldSeed, 'tiles:polities'),
  );

  const polygonFeatures: GeoJSON.Feature[] = [];
  const sortedRegs = Array.from(graph.polygonsByRegion.keys()).sort((a, b) => a - b);
  for (const muniId of sortedRegs) {
    const muni = muniById.get(muniId);
    if (!muni) continue;
    for (const polyRings of graph.polygonsByRegion.get(muniId)!) {
      polygonFeatures.push({
        type: 'Feature',
        id: muniId,
        properties: { category: muni.polityId, scalarA: muni.tintIndex, scalarB: muni.id },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }

  // Strictly internal intra-province borders only (never double-draw national or provincial borders)
  const borderFeatures: GeoJSON.Feature[] = [];
  for (const ch of graph.chains) {
    if (!ch.isLandBorder) continue;
    if (ch.regLeft <= 0 || ch.regRight <= 0) continue;
    if (ch.pts.length < 2) continue;
    const mLeft = muniById.get(ch.regLeft);
    const mRight = muniById.get(ch.regRight);
    if (!mLeft || !mRight || mLeft.provinceId !== mRight.provinceId) continue;
    borderFeatures.push({
      type: 'Feature',
      id: borderFeatures.length + 1,
      properties: { category: mLeft.polityId, scalarA: 1, scalarB: 0 },
      geometry: {
        type: 'LineString',
        coordinates: ch.pts.map((p): Point2D => [p[0], p[1]]),
      },
    });
  }

  const avoidByMuni = new Map<number, Array<[number, number]>>();
  for (const m of municipalities) avoidByMuni.set(m.id, []);
  for (const s of state.settlements) {
    const muniId = s.municipalityId ?? muniArr[s.cellId] ?? 0;
    if (muniId > 0) {
      avoidByMuni.get(muniId)?.push([s.lon, s.lat]);
    }
  }

  const anchors = computeRegionLabelAnchors(state, muniArr, avoidByMuni);
  const labelFeatures: GeoJSON.Feature[] = [];
  for (const m of municipalities) {
    const coords = anchors.get(m.id);
    if (!coords) continue;
    labelFeatures.push({
      type: 'Feature',
      id: 400_000 + m.id,
      properties: {
        name: m.name,
        category: 7,
        priority: 15,
        minZoom: 6,
      },
      geometry: { type: 'Point', coordinates: coords },
    });
  }

  return {
    polygons: { type: 'FeatureCollection', features: polygonFeatures },
    borders: { type: 'FeatureCollection', features: borderFeatures },
    labels: { type: 'FeatureCollection', features: labelFeatures },
  };
}

/**
 * Lazily builds the Volcanoes point GeoJSON source (0 ms overhead when the Volcanoes overlay is off).
 * Categories: `30` = dormant volcano, `31` = active volcano.
 */
export function buildVolcanoesGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  if (!state.volcanoes || state.volcanoes.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = state.volcanoes.map((v) => ({
    type: 'Feature',
    id: v.id,
    properties: {
      name: v.name,
      kind: v.kind,
      activity: v.activity,
      tectonicSetting: v.tectonicSetting,
      elevationMeters: v.elevationMeters,
      category: v.activity === 'active' ? 31 : 30,
      priority: v.activity === 'active' ? 100 + v.elevationMeters * 0.01 : 50 + v.elevationMeters * 0.01,
      minZoom: 0,
    },
    geometry: {
      type: 'Point',
      coordinates: [v.lon, v.lat],
    },
  }));
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the Seismic Zones dissolved polygon GeoJSON source (0 ms overhead when off).
 * Categories: `1` = moderate (65..124), `2` = high (125..189), `3` = severe (190..255).
 */
export function buildSeismicZonesGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  const { meta, mesh, cells } = state;
  if (mesh.cellCount === 0 || !cells.seismicHazard || cells.seismicHazard.length !== mesh.cellCount) {
    return { type: 'FeatureCollection', features: [] };
  }

  let anySeismic = false;
  const bandByCell = new Int32Array(mesh.cellCount);
  for (let c = 0; c < mesh.cellCount; c++) {
    const h = cells.seismicHazard[c]!;
    if (h >= 190) {
      bandByCell[c] = 3;
      anySeismic = true;
    } else if (h >= 125) {
      bandByCell[c] = 2;
      anySeismic = true;
    } else if (h >= 65) {
      bandByCell[c] = 1;
      anySeismic = true;
    }
  }
  if (!anySeismic) {
    return { type: 'FeatureCollection', features: [] };
  }

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const seisGraph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => bandByCell[c]!,
    deriveSeed(meta.worldSeed, 'tiles:seismic-zones'),
  );

  const features: GeoJSON.Feature[] = [];
  for (const band of [1, 2, 3]) {
    const polys = seisGraph.polygonsByRegion.get(band);
    if (!polys) continue;
    for (const polyRings of polys) {
      features.push({
        type: 'Feature',
        id: features.length + 1,
        properties: { category: band, scalarA: band / 3, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the active Fault Lines GeoJSON source from `state.tectonicBoundaries`
 * (0 ms overhead when Seismic Zones overlay is off).
 */
export function buildFaultLinesGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  if (!state.tectonicBoundaries || state.tectonicBoundaries.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const features: GeoJSON.Feature[] = [];
  for (const b of state.tectonicBoundaries) {
    if (b.intensity < 0.25) continue;
    const pts = flatCoordsToLine(b.coordinates);
    if (pts.length < 2) continue;
    const cat =
      b.kind === 'convergent-subduction'
        ? 1
        : b.kind === 'convergent-collision'
          ? 2
          : b.kind === 'transform'
            ? 3
            : 4;
    features.push({
      type: 'Feature',
      id: b.id,
      properties: {
        kind: b.kind,
        category: cat,
        scalarA: b.intensity,
        scalarB: 0,
      },
      geometry: {
        type: 'LineString',
        coordinates: pts,
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the dissolved Rural Land Use polygon GeoJSON source (0 ms overhead when off).
 * Categories match `RURAL_LAND_USE_CODE` (`1..8`).
 */
export function buildLandUseGeoJsonSource(
  state: WorldState,
  prebuiltTopo?: VoronoiTopology,
): GeoJSON.FeatureCollection {
  const { meta, mesh, cells } = state;
  const lu = cells.ruralLandUse;
  if (mesh.cellCount === 0 || !lu || lu.length !== mesh.cellCount) {
    return { type: 'FeatureCollection', features: [] };
  }

  let anyUse = false;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (lu[c]! > 0) {
      anyUse = true;
      break;
    }
  }
  if (!anyUse) {
    return { type: 'FeatureCollection', features: [] };
  }

  const topo = prebuiltTopo ?? buildVoronoiTopology(state);
  const luGraph = extractSmoothedRegionGraph(
    state,
    topo,
    (c) => (cells.elevationMeters[c]! >= 0 && cells.waterbodyId[c] === -1 ? lu[c]! : 0),
    deriveSeed(meta.worldSeed, 'tiles:land-use'),
  );

  const features: GeoJSON.Feature[] = [];
  for (let code = 1; code <= 8; code++) {
    const polys = luGraph.polygonsByRegion.get(code);
    if (!polys) continue;
    for (const polyRings of polys) {
      features.push({
        type: 'Feature',
        id: features.length + 1,
        properties: { category: code, scalarA: code / 8, scalarB: 0 },
        geometry: { type: 'Polygon', coordinates: polyRings },
      });
    }
  }
  return { type: 'FeatureCollection', features };
}

/**
 * Lazily builds the Countryside Rural Sites point GeoJSON source (0 ms overhead when off).
 * Categories: `40` agriculture, `41` orchard, `42` livestock, `43` mining/quarry/salt, `44` industry.
 */
export function buildRuralSitesGeoJsonSource(state: WorldState): GeoJSON.FeatureCollection {
  const sites = state.ruralSites;
  if (!sites || sites.length === 0) {
    return { type: 'FeatureCollection', features: [] };
  }
  const catOf = (cat: string): number => {
    switch (cat) {
      case 'agriculture':
        return 40;
      case 'orchard':
        return 41;
      case 'livestock':
        return 42;
      case 'mining':
        return 43;
      default:
        return 44;
    }
  };
  const features: GeoJSON.Feature[] = sites
    .filter((s) => s.category !== 'mining')
    .map((s) => {
    const cat = catOf(s.category);
    const isIndustrial = s.category === 'industry';
    return {
      type: 'Feature',
      id: 600_000 + s.id,
      properties: {
        name: s.name,
        kind: s.kind,
        category: cat,
        priority: isIndustrial ? 65 : 45,
        minZoom: isIndustrial ? 4 : 5,
      },
      geometry: {
        type: 'Point',
        coordinates: [s.lon, s.lat],
      },
    };
  });
  return { type: 'FeatureCollection', features };
}
