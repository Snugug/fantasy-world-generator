import {
  createPrng,
  deriveSeed,
  haversineMeters,
  PIN_ELEVATION,
  type MeshGraph,
  type River,
  type Waterbody,
  type WorldState,
} from '@fantasy-maps/core';
import { generateClimate } from './climate.js';
import { MinHeap } from './min-heap.js';
import { createNoise2D } from './noise.js';
import {
  sampleCentripetalCatmullRom,
  sampleCentripetalCatmullRomSpans,
  type Point2D,
} from './spline.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

const SYLLABLES_A = [
  'Al',
  'Bel',
  'Cor',
  'Dan',
  'El',
  'Fae',
  'Gar',
  'Hal',
  'Is',
  'Kel',
  'Lor',
  'Mor',
  'Nar',
  'Or',
  'Pel',
  'Rhi',
  'Sil',
  'Tor',
  'Val',
  'Wyr',
];
const SYLLABLES_B = ['uin', 'ar', 'en', 'is', 'on', 'ia', 'eth', 'or', 'an', 'ir', 'os', 'yn'];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function edgeJitterHash(x0: number, y0: number, x1: number, y1: number, seed: number): number {
  const qx0 = Math.round(x0 * 100_000) | 0;
  const qy0 = Math.round(y0 * 100_000) | 0;
  const qx1 = Math.round(x1 * 100_000) | 0;
  const qy1 = Math.round(y1 * 100_000) | 0;
  const loX = Math.min(qx0, qx1);
  const hiX = Math.max(qx0, qx1);
  const loY = Math.min(qy0, qy1);
  const hiY = Math.max(qy0, qy1);
  let h =
    (seed ^
      Math.imul(loX ^ 0x5bd1e995, 0x9e3779b1) ^
      Math.imul(hiX ^ 0x27d4eb2d, 0x85ebca77) ^
      Math.imul(loY + 17, 0xc2b2ae35) ^
      Math.imul(hiY + 31, 0x165667b1)) >>>
    0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  return (h >>> 0) / 4294967296 - 0.5;
}

function isOnMapBoundary(
  lon: number,
  lat: number,
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
  epsLon: number,
  epsLat: number,
): boolean {
  return (
    Math.abs(lon - minLon) <= epsLon ||
    Math.abs(lon - maxLon) <= epsLon ||
    Math.abs(lat - minLat) <= epsLat ||
    Math.abs(lat - maxLat) <= epsLat
  );
}

function roundChainCorners(
  pts: ReadonlyArray<Point2D>,
  closed: boolean,
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): Array<Point2D> {
  const n = pts.length;
  if (n < 3) return pts.map((p) => [p[0], p[1]]);

  if (closed) {
    const out: Array<Point2D> = [];
    for (let i = 0; i < n; i++) {
      const p0 = pts[i]!;
      const p1 = pts[(i + 1) % n]!;
      out.push([
        clamp(p0[0] * 0.75 + p1[0] * 0.25, minLon, maxLon),
        clamp(p0[1] * 0.75 + p1[1] * 0.25, minLat, maxLat),
      ]);
      out.push([
        clamp(p0[0] * 0.25 + p1[0] * 0.75, minLon, maxLon),
        clamp(p0[1] * 0.25 + p1[1] * 0.75, minLat, maxLat),
      ]);
    }
    return out;
  }

  // Open chain: preserve exact boundary anchor endpoints pts[0] and pts[n - 1]
  const out: Array<Point2D> = [[pts[0]![0], pts[0]![1]]];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[i]!;
    const p1 = pts[i + 1]!;
    if (i > 0) {
      out.push([
        clamp(p0[0] * 0.75 + p1[0] * 0.25, minLon, maxLon),
        clamp(p0[1] * 0.75 + p1[1] * 0.25, minLat, maxLat),
      ]);
    }
    if (i < n - 2) {
      out.push([
        clamp(p0[0] * 0.25 + p1[0] * 0.75, minLon, maxLon),
        clamp(p0[1] * 0.25 + p1[1] * 0.75, minLat, maxLat),
      ]);
    }
  }
  out.push([pts[n - 1]![0], pts[n - 1]![1]]);
  return out;
}

function fractalDisplaceChain(
  pts: ReadonlyArray<Point2D>,
  closed: boolean,
  seed: number,
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
): Array<Point2D> {
  // 2 passes of Chaikin corner-cutting on Voronoi coastal chains before subtle fractal + Catmull-Rom
  let cur = roundChainCorners(pts, closed, minLon, minLat, maxLon, maxLat);
  cur = roundChainCorners(cur, closed, minLon, minLat, maxLon, maxLat);
  const scales = [0.095, 0.035];

  for (let pass = 0; pass < scales.length; pass++) {
    const scale = scales[pass]!;
    const passSeed = (seed + pass * 0x9e3779b9) >>> 0;
    const next: Array<Point2D> = [];
    const segCount = closed ? cur.length : cur.length - 1;

    for (let i = 0; i < segCount; i++) {
      const p0 = cur[i]!;
      const p1 = cur[(i + 1) % cur.length]!;
      next.push(p0);

      const dx = p1[0] - p0[0];
      const dy = p1[1] - p0[1];
      const jit = edgeJitterHash(p0[0], p0[1], p1[0], p1[1], passSeed) * scale;
      const mx = clamp((p0[0] + p1[0]) * 0.5 - dy * jit, minLon, maxLon);
      const my = clamp((p0[1] + p1[1]) * 0.5 + dx * jit, minLat, maxLat);
      next.push([mx, my]);
    }

    if (!closed && cur.length > 0) {
      next.push(cur[cur.length - 1]!);
    }

    // Gentle vertex relaxation so midpoint displacement blends into smooth headlands & coves
    const relaxed: Array<Point2D> = new Array(next.length);
    for (let i = 0; i < next.length; i++) {
      if (!closed && (i === 0 || i === next.length - 1)) {
        relaxed[i] = [next[i]![0], next[i]![1]];
        continue;
      }
      const prev = next[(i - 1 + next.length) % next.length]!;
      const c = next[i]!;
      const nxt = next[(i + 1) % next.length]!;
      relaxed[i] = [
        clamp(prev[0] * 0.16 + c[0] * 0.68 + nxt[0] * 0.16, minLon, maxLon),
        clamp(prev[1] * 0.16 + c[1] * 0.68 + nxt[1] * 0.16, minLat, maxLat),
      ];
    }
    cur = relaxed;
  }

  return cur;
}

function extractContourPolygons(
  state: WorldState,
  isInside: (cellId: number) => boolean,
  contourSeed: number,
): Array<Array<[number, number]>> {
  const { meta, mesh } = state;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const epsLon = (maxLon - minLon) * 1e-4;
  const epsLat = (maxLat - minLat) * 1e-4;
  const vStride = Math.max(134_217_728, mesh.vertexCount + 16);

  const nextVertex = new Map<number, number[]>();
  const startEdges: Array<[number, number]> = [];
  const insideNeighborEdges = new Set<number>();

  for (let c = 0; c < mesh.cellCount; c++) {
    if (!isInside(c)) continue;
    const vStart = mesh.cellVertexOffsets[c]!;
    const vEnd = mesh.cellVertexOffsets[c + 1]!;
    const vCount = vEnd - vStart;
    if (vCount < 3) continue;

    insideNeighborEdges.clear();
    const nStart = mesh.cellNeighborOffsets[c]!;
    const nEnd = mesh.cellNeighborOffsets[c + 1]!;
    for (let ni = nStart; ni < nEnd; ni++) {
      const nb = mesh.cellNeighborIds[ni]!;
      if (!isInside(nb)) continue;
      const nvS = mesh.cellVertexOffsets[nb]!;
      const nvE = mesh.cellVertexOffsets[nb + 1]!;
      const nvCount = nvE - nvS;
      for (let k = 0; k < nvCount; k++) {
        const a = mesh.cellVertexIds[nvS + k]!;
        const b = mesh.cellVertexIds[nvS + ((k + 1) % nvCount)]!;
        insideNeighborEdges.add(a < b ? a * vStride + b : b * vStride + a);
      }
    }

    for (let k = 0; k < vCount; k++) {
      const va = mesh.cellVertexIds[vStart + k]!;
      const vb = mesh.cellVertexIds[vStart + ((k + 1) % vCount)]!;
      const undirected = va < vb ? va * vStride + vb : vb * vStride + va;
      if (!insideNeighborEdges.has(undirected)) {
        const list = nextVertex.get(va);
        if (list) list.push(vb);
        else nextVertex.set(va, [vb]);
        startEdges.push([va, vb]);
      }
    }
  }

  const used = new Set<number>();
  const rings: Array<Array<[number, number]>> = [];

  for (const [sA, sB] of startEdges) {
    const firstKey = sA * vStride + sB;
    if (used.has(firstKey)) continue;

    const ringIds: number[] = [sA, sB];
    used.add(firstKey);
    let curr = sB;
    let guard = 0;

    while (curr !== sA && guard++ < mesh.vertexCount + 5) {
      const candidates = nextVertex.get(curr);
      if (!candidates) break;
      let nxt: number | undefined;
      for (let i = 0; i < candidates.length; i++) {
        const cand = candidates[i]!;
        if (!used.has(curr * vStride + cand)) {
          nxt = cand;
          break;
        }
      }
      if (nxt === undefined) break;
      used.add(curr * vStride + nxt);
      ringIds.push(nxt);
      curr = nxt;
    }

    if (ringIds.length < 4 || curr !== sA) continue;

    const uniqueIds = ringIds.slice(0, -1);
    const m = uniqueIds.length;
    const rawPts: Array<Point2D> = new Array(m);
    const onBound: boolean[] = new Array(m);

    for (let i = 0; i < m; i++) {
      const vid = uniqueIds[i]!;
      const x = clamp(mesh.vertexLon[vid]!, minLon, maxLon);
      const y = clamp(mesh.vertexLat[vid]!, minLat, maxLat);
      rawPts[i] = [x, y];
      onBound[i] = isOnMapBoundary(x, y, minLon, minLat, maxLon, maxLat, epsLon, epsLat);
    }

    const isBoundEdge: boolean[] = new Array(m);
    let hasBoundEdge = false;
    let hasInteriorEdge = false;
    for (let i = 0; i < m; i++) {
      const bEdge = onBound[i]! && onBound[(i + 1) % m]!;
      isBoundEdge[i] = bEdge;
      if (bEdge) hasBoundEdge = true;
      else hasInteriorEdge = true;
    }

    if (!hasBoundEdge) {
      // Purely interior island, continent, or lake: closed fractal + closed Catmull-Rom spline
      const displaced = fractalDisplaceChain(
        rawPts,
        true,
        contourSeed,
        minLon,
        minLat,
        maxLon,
        maxLat,
      );
      const curved = sampleCentripetalCatmullRom(displaced, 2, true);
      for (let i = 0; i < curved.length - 1; i++) {
        curved[i]![0] = clamp(curved[i]![0], minLon, maxLon);
        curved[i]![1] = clamp(curved[i]![1], minLat, maxLat);
      }
      if (curved.length >= 4) {
        curved[curved.length - 1] = [curved[0]![0], curved[0]![1]];
        rings.push(curved);
      }
      continue;
    }

    if (!hasInteriorEdge) {
      const closedBox = rawPts.map((p): [number, number] => [p[0], p[1]]);
      closedBox.push([closedBox[0]![0], closedBox[0]![1]]);
      rings.push(closedBox);
      continue;
    }

    // Mixed boundary-touching landmass: rotate start to a run transition so every interior shore
    // chain has exact boundary endpoints while boundary frame segments remain perfectly straight!
    let startIdx = 0;
    for (let i = 0; i < m; i++) {
      const prevEdge = isBoundEdge[(i - 1 + m) % m]!;
      const curEdge = isBoundEdge[i]!;
      if (prevEdge !== curEdge) {
        startIdx = i;
        break;
      }
    }

    const outPts: Array<Point2D> = [];
    let offset = 0;
    while (offset < m) {
      const edgeIdx = (startIdx + offset) % m;
      const runIsBoundary = isBoundEdge[edgeIdx]!;
      const runChain: Array<Point2D> = [rawPts[edgeIdx]!];
      while (offset < m && isBoundEdge[(startIdx + offset) % m] === runIsBoundary) {
        const nextV = (startIdx + offset + 1) % m;
        runChain.push(rawPts[nextV]!);
        offset++;
      }

      if (runIsBoundary) {
        // Straight map-frame segment: emit exact clamped boundary vertices (excluding last, emitted by next run)
        for (let k = 0; k < runChain.length - 1; k++) {
          outPts.push([runChain[k]![0], runChain[k]![1]]);
        }
      } else {
        // Interior shore run anchored on boundary endpoints: 2-pass fractal + open Catmull-Rom spline
        const displaced = fractalDisplaceChain(
          runChain,
          false,
          contourSeed,
          minLon,
          minLat,
          maxLon,
          maxLat,
        );
        const curved = sampleCentripetalCatmullRom(displaced, 2, false);
        for (let k = 0; k < curved.length - 1; k++) {
          if (k === 0) {
            outPts.push([runChain[0]![0], runChain[0]![1]]);
          } else {
            outPts.push([
              clamp(curved[k]![0], minLon, maxLon),
              clamp(curved[k]![1], minLat, maxLat),
            ]);
          }
        }
      }
    }

    if (outPts.length >= 3) {
      outPts.push([outPts[0]![0], outPts[0]![1]]);
      rings.push(outPts);
    }
  }

  return rings;
}

function floodFillOcean(state: WorldState): void {
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const queue: number[] = [];

  for (let c = 0; c < n; c++) {
    if (mesh.cellBoundaryFlags[c] === 1 && cells.elevationMeters[c]! < 0) {
      cells.waterbodyId[c] = 0;
      queue.push(c);
    }
  }

  // Fallback if no negative-elevation cell touches the map boundary: pick largest < 0 component
  if (queue.length === 0) {
    const visited = new Uint8Array(n);
    let largestComp: number[] = [];
    for (let c = 0; c < n; c++) {
      if (cells.elevationMeters[c]! < 0 && !visited[c]) {
        const comp: number[] = [];
        const bfs = [c];
        visited[c] = 1;
        let head = 0;
        while (head < bfs.length) {
          const cur = bfs[head++]!;
          comp.push(cur);
          const s = mesh.cellNeighborOffsets[cur]!;
          const e = mesh.cellNeighborOffsets[cur + 1]!;
          for (let i = s; i < e; i++) {
            const nb = mesh.cellNeighborIds[i]!;
            if (cells.elevationMeters[nb]! < 0 && !visited[nb]) {
              visited[nb] = 1;
              bfs.push(nb);
            }
          }
        }
        if (comp.length > largestComp.length) largestComp = comp;
      }
    }
    for (const c of largestComp) {
      cells.waterbodyId[c] = 0;
      queue.push(c);
    }
  } else {
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.elevationMeters[nb]! < 0 && cells.waterbodyId[nb] !== 0) {
          cells.waterbodyId[nb] = 0;
          queue.push(nb);
        }
      }
    }
  }

  // Disconnected interior < 0 depressions are inland basins (not disconnected ocean!)
  for (let c = 0; c < n; c++) {
    if (cells.elevationMeters[c]! < 0 && cells.waterbodyId[c] !== 0) {
      if ((cells.pinnedMask[c]! & PIN_ELEVATION) === 0) {
        cells.elevationMeters[c] = Math.max(2, 6 + cells.elevationMeters[c]! * 0.004);
      }
    }
  }
}

function isDryLandAtFloat32(
  state: WorldState,
  lon: number,
  lat: number,
  hintCell: number,
): boolean {
  const fx = Math.fround(lon);
  const fy = Math.fround(lat);
  const owner = findNearestCell(state.mesh, fx, fy, hintCell);
  return state.cells.waterbodyId[owner] === -1 && state.cells.elevationMeters[owner]! >= 0;
}

function cleanRiverCellChain(
  mesh: MeshGraph,
  rawChain: number[],
  inRiverCount: Uint8Array,
  previouslyVisited: Uint8Array,
  visitedRiverCell: Uint8Array,
): number[] {
  // 1. Excise any repeated cell cycles
  const chain: number[] = [];
  const indexByCell = new Map<number, number>();
  for (const cid of rawChain) {
    const prevIdx = indexByCell.get(cid);
    if (prevIdx !== undefined) {
      for (let k = prevIdx + 1; k < chain.length; k++) {
        const dropped = chain[k]!;
        indexByCell.delete(dropped);
        if (previouslyVisited[dropped] === 0) visitedRiverCell[dropped] = 0;
      }
      chain.length = prevIdx + 1;
    } else {
      indexByCell.set(cid, chain.length);
      chain.push(cid);
    }
  }

  // 2. Shortcut acute 1-cell Voronoi triangle detours (dot < -0.15) unless confluence cell
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    let i = 1;
    while (i < chain.length - 1) {
      const prev = chain[i - 1]!;
      const curr = chain[i]!;
      const next = chain[i + 1]!;
      if (inRiverCount[curr]! < 2 && getSharedVoronoiEdge(mesh, prev, next) !== null) {
        const ux = mesh.cellLon[curr]! - mesh.cellLon[prev]!;
        const uy = mesh.cellLat[curr]! - mesh.cellLat[prev]!;
        const vx = mesh.cellLon[next]! - mesh.cellLon[curr]!;
        const vy = mesh.cellLat[next]! - mesh.cellLat[curr]!;
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu > 1e-7 && lv > 1e-7) {
          const dot = (ux * vx + uy * vy) / (lu * lv);
          if (dot < -0.15) {
            chain.splice(i, 1);
            if (previouslyVisited[curr] === 0) visitedRiverCell[curr] = 0;
            changed = true;
            continue;
          }
        }
      }
      i++;
    }
    if (!changed) break;
  }

  return chain;
}

function computeSegmentIntersectionParam(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): number | null {
  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) <= 1e-12) return null;
  const qpX = cx - ax;
  const qpY = cy - ay;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t > -1e-7 && t < 1 + 1e-7 && u > -1e-7 && u < 1 + 1e-7) {
    return clamp(t, 0, 1);
  }
  return null;
}

function sanitizeRiverPolyline(
  state: WorldState,
  coords: number[],
  discharges: number[],
  hintCell: number,
): { coords: number[]; discharges: number[] } {
  const pts: Array<[number, number]> = [];
  const flux: number[] = [];
  for (let i = 0; i < discharges.length; i++) {
    const x = coords[i * 2]!;
    const y = coords[i * 2 + 1]!;
    if (pts.length > 0) {
      const prev = pts[pts.length - 1]!;
      if (Math.hypot(x - prev[0], y - prev[1]) < 1e-7) {
        flux[flux.length - 1] = Math.max(flux[flux.length - 1]!, discharges[i]!);
        continue;
      }
    }
    pts.push([x, y]);
    flux.push(discharges[i]!);
  }

  // 1. Excise any 2D self-intersecting loops
  for (let pass = 0; pass < 4; pass++) {
    let excised = false;
    for (let i = 0; i < pts.length - 3 && !excised; i++) {
      for (let j = i + 2; j < pts.length - 1; j++) {
        const t = computeSegmentIntersectionParam(
          pts[i]![0],
          pts[i]![1],
          pts[i + 1]![0],
          pts[i + 1]![1],
          pts[j]![0],
          pts[j]![1],
          pts[j + 1]![0],
          pts[j + 1]![1],
        );
        if (t !== null) {
          const ix = Math.fround(pts[i]![0] + (pts[i + 1]![0] - pts[i]![0]) * t);
          const iy = Math.fround(pts[i]![1] + (pts[i + 1]![1] - pts[i]![1]) * t);
          if (isDryLandAtFloat32(state, ix, iy, hintCell)) {
            pts.splice(i + 1, j - i, [ix, iy]);
            flux.splice(i + 1, j - i, flux[j]!);
          } else {
            pts.splice(i + 1, j - i);
            flux.splice(i + 1, j - i);
          }
          excised = true;
          break;
        }
      }
    }
    if (!excised) break;
  }

  // 2. Remove sharp backward reversal folds (dot <= -0.82)
  for (let pass = 0; pass < 4; pass++) {
    let folded = false;
    let i = 1;
    while (i < pts.length - 1) {
      const ux = pts[i]![0] - pts[i - 1]![0];
      const uy = pts[i]![1] - pts[i - 1]![1];
      const vx = pts[i + 1]![0] - pts[i]![0];
      const vy = pts[i + 1]![1] - pts[i]![1];
      const lu = Math.hypot(ux, uy);
      const lv = Math.hypot(vx, vy);
      if (lu < 1e-7 || (lv > 1e-7 && (ux * vx + uy * vy) / (lu * lv) <= -0.82)) {
        pts.splice(i, 1);
        flux.splice(i, 1);
        folded = true;
        continue;
      }
      i++;
    }
    if (!folded) break;
  }

  // Ensure monotonic discharge and >= 5 vertices when valid dry-land span exists
  for (let i = 1; i < flux.length; i++) {
    if (flux[i]! < flux[i - 1]!) flux[i] = flux[i - 1]!;
  }

  while (pts.length >= 2 && pts.length < 5) {
    let inserted = false;
    for (let i = 0; i < pts.length - 1; i++) {
      const mx = Math.fround((pts[i]![0] + pts[i + 1]![0]) * 0.5);
      const my = Math.fround((pts[i]![1] + pts[i + 1]![1]) * 0.5);
      if (isDryLandAtFloat32(state, mx, my, hintCell)) {
        pts.splice(i + 1, 0, [mx, my]);
        flux.splice(i + 1, 0, (flux[i]! + flux[i + 1]!) * 0.5);
        inserted = true;
        break;
      }
    }
    if (!inserted) break;
  }

  const outCoords: number[] = [];
  for (const [x, y] of pts) outCoords.push(x, y);
  return { coords: outCoords, discharges: flux };
}

export function generateHydrology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const hydroSeed = deriveSeed(meta.worldSeed, 'stage:hydrology');
  const rng = createPrng(hydroSeed);
  const reliefNoise = createNoise2D(deriveSeed(hydroSeed, 'micro-relief'));
  const n = mesh.cellCount;

  cells.waterbodyId.fill(-1);
  cells.runoffFlux.fill(0);

  // 1. Flood-fill boundary-connected ocean (waterbodyId = 0)
  floodFillOcean(state);

  const waterbodies: Waterbody[] = [
    { id: 0, kind: 'ocean', surfaceElevationMeters: 0, polygonRings: [] },
  ];

  // 2. Barnes (2014) Two-Queue Priority-Flood (`openHeap` + `pitQueue`) with 0..0.35m 2D FBM micro-relief
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = Math.max(1e-6, maxLon - minLon);
  const spanLat = Math.max(1e-6, maxLat - minLat);

  const workElev = new Float64Array(n);
  const normX = new Float32Array(n);
  const normY = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    const nx = (mesh.cellLon[c]! - minLon) / spanLon;
    const ny = (mesh.cellLat[c]! - minLat) / spanLat;
    normX[c] = nx;
    normY[c] = ny;
    if (cells.waterbodyId[c] === 0) {
      workElev[c] = cells.elevationMeters[c]!;
    } else {
      const fbmTie = (reliefNoise.fbm(nx * 3.4 + 2.1, ny * 3.4 - 1.7, 3) * 0.5 + 0.5) * 0.35;
      workElev[c] = cells.elevationMeters[c]! + fbmTie;
    }
  }

  const filled = new Float64Array(n);
  const floodParent = new Int32Array(n);
  floodParent.fill(-1);
  const visited = new Uint8Array(n);
  const openHeap = new MinHeap();
  const pitQueue = new Int32Array(n);
  let pitHead = 0;
  let pitTail = 0;

  let oceanSeedCount = 0;
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] === 0) {
      const tie = (reliefNoise.fbm(normX[c]! * 4.7 - 3.1, normY[c]! * 4.7 + 2.9, 2) + 1) * 1e-4;
      filled[c] = workElev[c]! + tie;
      visited[c] = 1;
      openHeap.push(c, filled[c]!);
      oceanSeedCount++;
    }
  }

  let endorheicSinkCells: number[] = [];
  let endorheicSinkSurface = 0;

  if (oceanSeedCount === 0) {
    let minBoundaryElev = Infinity;
    let minInteriorElev = Infinity;
    let minInteriorCell = -1;

    for (let c = 0; c < n; c++) {
      const w = workElev[c]!;
      if (mesh.cellBoundaryFlags[c] === 1) {
        if (w < minBoundaryElev) minBoundaryElev = w;
        const tie = (reliefNoise.fbm(normX[c]! * 4.7 - 3.1, normY[c]! * 4.7 + 2.9, 2) + 1) * 1e-4;
        filled[c] = w + tie;
        visited[c] = 1;
        openHeap.push(c, filled[c]!);
      } else if (w < minInteriorElev) {
        minInteriorElev = w;
        minInteriorCell = c;
      }
    }

    // Closed continental basin (e.g. Taklamakan / Tarim Basin): seed a compact Lop-Nur terminal
    // salt lake at the lowest interior sink so mountain rivers drain inward across dry desert plains
    // instead of drowning the entire interior up to a 3,000m perimeter mountain rim!
    if (minInteriorCell >= 0 && minInteriorElev + 250 < minBoundaryElev) {
      const targetSinkCount = clamp(Math.round(n * 0.0085), 6, 280);
      const sinkHeap = new MinHeap();
      const sinkSeen = new Uint8Array(n);
      sinkSeen[minInteriorCell] = 1;
      sinkHeap.push(minInteriorCell, workElev[minInteriorCell]!);

      while (endorheicSinkCells.length < targetSinkCount && sinkHeap.size > 0) {
        const cur = sinkHeap.pop()!.id;
        if (mesh.cellBoundaryFlags[cur] === 1) continue;
        endorheicSinkCells.push(cur);
        if (workElev[cur]! > endorheicSinkSurface) {
          endorheicSinkSurface = workElev[cur]!;
        }
        const s = mesh.cellNeighborOffsets[cur]!;
        const e = mesh.cellNeighborOffsets[cur + 1]!;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (!sinkSeen[nb] && mesh.cellBoundaryFlags[nb] === 0) {
            sinkSeen[nb] = 1;
            sinkHeap.push(nb, workElev[nb]!);
          }
        }
      }

      for (const sc of endorheicSinkCells) {
        const tie = (reliefNoise.fbm(normX[sc]! * 4.7 - 3.1, normY[sc]! * 4.7 + 2.9, 2) + 1) * 1e-4;
        filled[sc] = endorheicSinkSurface + tie;
        visited[sc] = 1;
        openHeap.push(sc, filled[sc]!);
      }
    }
  }

  const nbBuf = new Int32Array(32);
  while (pitHead < pitTail || openHeap.size > 0) {
    const c = pitHead < pitTail ? pitQueue[pitHead++]! : openHeap.pop()!.id;
    const hCur = filled[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;

    // Order neighbors by micro-relief elevation so flat depressions drain toward FBM micro-valleys
    let nbCount = 0;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (visited[nb]) continue;
      if (nbCount < nbBuf.length) {
        nbBuf[nbCount++] = nb;
      } else {
        visited[nb] = 1;
        floodParent[nb] = c;
        if (workElev[nb]! <= hCur) {
          filled[nb] = hCur + 1.5e-4;
          pitQueue[pitTail++] = nb;
        } else {
          filled[nb] = workElev[nb]!;
          openHeap.push(nb, filled[nb]!);
        }
      }
    }

    for (let i = 1; i < nbCount; i++) {
      const v = nbBuf[i]!;
      const kv = workElev[v]!;
      let j = i - 1;
      while (j >= 0 && workElev[nbBuf[j]!]! > kv) {
        nbBuf[j + 1] = nbBuf[j]!;
        j--;
      }
      nbBuf[j + 1] = v;
    }

    for (let i = 0; i < nbCount; i++) {
      const nb = nbBuf[i]!;
      if (visited[nb]) continue;
      visited[nb] = 1;
      floodParent[nb] = c;
      const wNb = workElev[nb]!;
      if (wNb <= hCur) {
        const epsStep =
          1.2e-4 + 6e-5 * (reliefNoise.noise2D(normX[nb]! * 6.3, normY[nb]! * 6.3) + 1);
        filled[nb] = hCur + epsStep;
        pitQueue[pitTail++] = nb;
      } else {
        filled[nb] = wNb;
        openHeap.push(nb, wNb);
      }
    }
  }

  // 3. FMG Depression Resolution: group depressed cells, keep <= 6 genuine deep basins (>= 4 cells, >= 65m depth),
  // and raise all minor noise pits directly to `filled[c]` as smooth alluvial plains
  const isDepressed = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== 0 && filled[c]! - workElev[c]! > 0.5) {
      isDepressed[c] = 1;
    }
  }

  interface BasinComponent {
    cellIds: number[];
    maxDepth: number;
    surfaceElev: number;
    minFilled: number;
  }

  const depVisited = new Uint8Array(n);
  const basins: BasinComponent[] = [];
  for (let c = 0; c < n; c++) {
    if (!isDepressed[c] || depVisited[c]) continue;
    const cellIds: number[] = [];
    const bfs = [c];
    depVisited[c] = 1;
    let maxDepth = 0;
    let surfaceElev = filled[c]!;
    let minFilled = filled[c]!;
    let head = 0;

    while (head < bfs.length) {
      const cur = bfs[head++]!;
      cellIds.push(cur);
      const depth = filled[cur]! - cells.elevationMeters[cur]!;
      if (depth > maxDepth) maxDepth = depth;
      if (filled[cur]! > surfaceElev) surfaceElev = filled[cur]!;
      if (filled[cur]! < minFilled) minFilled = filled[cur]!;

      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (isDepressed[nb] && !depVisited[nb]) {
          depVisited[nb] = 1;
          bfs.push(nb);
        }
      }
    }
    basins.push({ cellIds, maxDepth, surfaceElev, minFilled });
  }

  const maxAllowedLakeCells = Math.max(16, Math.floor(n * 0.08));
  const majorBasins = basins
    .filter(
      (b) =>
        b.cellIds.length >= 4 &&
        b.cellIds.length <= maxAllowedLakeCells &&
        b.maxDepth >= 65,
    )
    .sort((a, b) => b.cellIds.length * b.maxDepth - a.cellIds.length * a.maxDepth)
    .slice(0, endorheicSinkCells.length > 0 ? 5 : 6);

  const keptSet = new Set<BasinComponent>(majorBasins);
  for (const basin of basins) {
    if (keptSet.has(basin)) continue;
    for (const cid of basin.cellIds) {
      if ((cells.pinnedMask[cid]! & PIN_ELEVATION) === 0) {
        cells.elevationMeters[cid] = filled[cid]!;
      }
    }
  }

  interface LakeRecord {
    wid: number;
    cellIds: number[];
    surfaceElev: number;
    minFilled: number;
    pourLakeCell: number;
    pourExteriorCell: number;
    kind: 'freshwater-lake' | 'saltwater-lake';
  }

  const lakeRecords: LakeRecord[] = [];
  if (endorheicSinkCells.length > 0) {
    const wid = 1;
    for (const cid of endorheicSinkCells) {
      cells.waterbodyId[cid] = wid;
    }
    lakeRecords.push({
      wid,
      cellIds: endorheicSinkCells,
      surfaceElev: endorheicSinkSurface,
      minFilled: endorheicSinkSurface,
      pourLakeCell: -1,
      pourExteriorCell: -1,
      kind: 'saltwater-lake',
    });
  }
  for (let i = 0; i < majorBasins.length; i++) {
    const b = majorBasins[i]!;
    const wid = lakeRecords.length + 1;
    for (const cid of b.cellIds) {
      cells.waterbodyId[cid] = wid;
    }
    lakeRecords.push({
      wid,
      cellIds: b.cellIds,
      surfaceElev: b.surfaceElev,
      minFilled: b.minFilled,
      pourLakeCell: -1,
      pourExteriorCell: -1,
      kind: 'freshwater-lake',
    });
  }

  // Find true lowest spill sill `(pourLakeCell, pourExteriorCell)` for each lake
  for (const lake of lakeRecords) {
    let bestExtElev = Infinity;
    let bestLakeC = -1;
    let bestExtC = -1;
    for (const lc of lake.cellIds) {
      const s = mesh.cellNeighborOffsets[lc]!;
      const e = mesh.cellNeighborOffsets[lc + 1]!;
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (cells.waterbodyId[nb] === lake.wid) continue;
        if (!getSharedVoronoiEdge(mesh, lc, nb)) continue;
        const candElev = filled[nb]! - (floodParent[lc] === nb ? 1e-3 : 0);
        if (candElev < bestExtElev) {
          bestExtElev = candElev;
          bestLakeC = lc;
          bestExtC = nb;
        }
      }
    }
    lake.pourLakeCell = bestLakeC;
    lake.pourExteriorCell = bestExtC;
  }

  // 4. Steepest-gradient downhill routing (strictly decreasing `filled`, guaranteed DAG) & lake water balance
  const downhill = new Int32Array(n);
  downhill.fill(-1);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== -1) continue;
    const hC = filled[c]!;
    const lonC = mesh.cellLon[c]!;
    const latC = mesh.cellLat[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let bestNb = -1;
    let bestSlope = -1;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (filled[nb]! < hC && getSharedVoronoiEdge(mesh, c, nb) !== null) {
        const drop = hC - filled[nb]!;
        const d = Math.max(1e-5, Math.hypot(mesh.cellLon[nb]! - lonC, mesh.cellLat[nb]! - latC));
        const slope = drop / d;
        if (slope > bestSlope) {
          bestSlope = slope;
          bestNb = nb;
        }
      }
    }
    if (bestNb < 0) {
      const fp = floodParent[c]!;
      if (fp >= 0 && filled[fp]! < hC) {
        bestNb = fp;
      } else {
        let bestH = hC;
        for (let i = s; i < e; i++) {
          const nb = mesh.cellNeighborIds[i]!;
          if (filled[nb]! < bestH) {
            bestH = filled[nb]!;
            bestNb = nb;
          }
        }
      }
    }
    downhill[c] = bestNb;
  }

  const areaScale = 4000 / Math.max(400, n);
  const cellRunoff = (c: number): number =>
    Math.max(0.06, cells.precipMm[c]! * 0.0048 * areaScale);

  type DrainItem =
    | { kind: 'cell'; id: number; key: number }
    | { kind: 'lake'; lake: LakeRecord; key: number };

  const drainOrder: DrainItem[] = [];
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] === -1) {
      drainOrder.push({ kind: 'cell', id: c, key: filled[c]! });
    }
  }
  for (const lake of lakeRecords) {
    drainOrder.push({ kind: 'lake', lake, key: lake.minFilled });
  }
  drainOrder.sort((a, b) => b.key - a.key);

  const lakeInflow = new Float64Array(lakeRecords.length + 1);
  const lakeOutletStartPt = new Map<number, Point2D>();
  for (const item of drainOrder) {
    if (item.kind === 'cell') {
      const c = item.id;
      cells.runoffFlux[c] = cells.runoffFlux[c]! + cellRunoff(c);
      const dst = downhill[c]!;
      if (dst >= 0) {
        const dstWid = cells.waterbodyId[dst]!;
        if (dstWid === -1) {
          cells.runoffFlux[dst] = cells.runoffFlux[dst]! + cells.runoffFlux[c]!;
        } else if (dstWid >= 1) {
          lakeInflow[dstWid] = lakeInflow[dstWid]! + cells.runoffFlux[c]!;
        }
      }
    } else {
      const lake = item.lake;
      let tempSum = 0;
      for (const lc of lake.cellIds) {
        lakeInflow[lake.wid] = lakeInflow[lake.wid]! + cellRunoff(lc);
        tempSum += cells.tempMeanC[lc]!;
      }
      const meanTemp = tempSum / Math.max(1, lake.cellIds.length);
      const evapPerCell = Math.max(0.25, (14 + Math.max(0, meanTemp)) * 0.14) * areaScale;
      const totalEvap = lake.cellIds.length * evapPerCell;
      const inflow = lakeInflow[lake.wid]!;

      for (const lc of lake.cellIds) {
        cells.runoffFlux[lc] = inflow;
      }

      if (inflow <= totalEvap || lake.pourExteriorCell < 0) {
        lake.kind = 'saltwater-lake';
      } else {
        lake.kind = 'freshwater-lake';
        const netOutflow = inflow - totalEvap;
        const outCell = lake.pourExteriorCell;
        const outWid = cells.waterbodyId[outCell]!;
        if (outWid === -1) {
          cells.runoffFlux[outCell] = cells.runoffFlux[outCell]! + netOutflow;
          if (lake.pourLakeCell >= 0) {
            const sillEdge = getSharedVoronoiEdge(mesh, lake.pourLakeCell, outCell);
            if (sillEdge) {
              const candLon = sillEdge.midpoint[0] * 0.88 + mesh.cellLon[outCell]! * 0.12;
              const candLat = sillEdge.midpoint[1] * 0.88 + mesh.cellLat[outCell]! * 0.12;
              if (isDryLandAtFloat32(state, candLon, candLat, outCell)) {
                lakeOutletStartPt.set(outCell, [candLon, candLat]);
              }
            }
          }
        } else if (outWid >= 1) {
          lakeInflow[outWid] = lakeInflow[outWid]! + netOutflow;
        }
      }
    }
  }

  for (const lake of lakeRecords) {
    waterbodies.push({
      id: lake.wid,
      kind: lake.kind,
      surfaceElevationMeters: lake.surfaceElev,
      polygonRings: extractContourPolygons(
        state,
        (id) => cells.waterbodyId[id] === lake.wid,
        deriveSeed(hydroSeed, `lake:${lake.wid}`),
      ),
    });
  }

  // 5. Extract meandering Catmull-Rom spline river polylines strictly on dry land (waterbodyId === -1)
  const fluxThreshold = Math.min(26, Math.max(11.5, 13.5 * Math.pow(n / 4000, -0.10)));
  const inRiverCount = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== -1 || cells.elevationMeters[c]! < 0) continue;
    if (cells.runoffFlux[c]! < fluxThreshold) continue;
    const dst = downhill[c]!;
    if (dst >= 0 && cells.waterbodyId[dst] === -1 && cells.runoffFlux[dst]! >= fluxThreshold) {
      inRiverCount[dst] = Math.min(255, inRiverCount[dst]! + 1);
    }
  }

  const sources: number[] = [];
  for (let c = 0; c < n; c++) {
    if (
      cells.waterbodyId[c] === -1 &&
      cells.elevationMeters[c]! >= 0 &&
      cells.runoffFlux[c]! >= fluxThreshold &&
      inRiverCount[c] === 0
    ) {
      sources.push(c);
    }
  }
  sources.sort((a, b) => filled[b]! - filled[a]!);

  const rivers: River[] = state.rivers.filter((r) => r.pinned);
  const visitedRiverCell = new Uint8Array(n);
  const previouslyVisited = new Uint8Array(n);
  let nextRiverId = rivers.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  for (const src of sources) {
    if (cells.waterbodyId[src] !== -1 || cells.elevationMeters[src]! < 0) continue;

    previouslyVisited.set(visitedRiverCell);
    const rawChain: number[] = [];
    let cur = src;
    let mouthWid = 0;
    let terminalPt: [number, number] | null = null;
    let terminalFlux = cells.runoffFlux[src]!;
    let guard = 0;

    while (
      cur >= 0 &&
      cells.waterbodyId[cur] === -1 &&
      cells.elevationMeters[cur]! >= 0 &&
      guard++ < n
    ) {
      rawChain.push(cur);
      visitedRiverCell[cur] = 1;

      const nxt = downhill[cur]!;
      if (nxt < 0) break;

      const nxtWid = cells.waterbodyId[nxt]!;
      if (nxtWid >= 1) {
        // Lake termination: stop at the shared Voronoi shoreline midpoint
        mouthWid = nxtWid;
        const edge = getSharedVoronoiEdge(mesh, cur, nxt);
        terminalPt = edge
          ? edge.midpoint
          : [
              (mesh.cellLon[cur]! + mesh.cellLon[nxt]!) * 0.5,
              (mesh.cellLat[cur]! + mesh.cellLat[nxt]!) * 0.5,
            ];
        terminalFlux = cells.runoffFlux[cur]!;
        break;
      }

      if (nxtWid === 0 || cells.elevationMeters[nxt]! < 0) {
        // Ocean termination: stop at the shared Voronoi coastline midpoint
        mouthWid = 0;
        const edge = getSharedVoronoiEdge(mesh, cur, nxt);
        terminalPt = edge
          ? edge.midpoint
          : [
              (mesh.cellLon[cur]! + mesh.cellLon[nxt]!) * 0.5,
              (mesh.cellLat[cur]! + mesh.cellLat[nxt]!) * 0.5,
            ];
        terminalFlux = cells.runoffFlux[cur]!;
        break;
      }

      if (previouslyVisited[nxt] === 1) {
        // Tributary confluence: append `nxt`'s exact dry-land cell center for zero-gap join and stop
        rawChain.push(nxt);
        mouthWid = 0;
        terminalPt = null;
        break;
      }

      cur = nxt;
    }

    const chain = cleanRiverCellChain(
      mesh,
      rawChain,
      inRiverCount,
      previouslyVisited,
      visitedRiverCell,
    );

    if (chain.length < 2 || (chain.length === 2 && terminalPt === null)) continue;

    // Build meandering control points along the cleaned dry-land cell chain with sharp-turn damping
    const controlPts: Array<Point2D> = [];
    const controlHints: number[] = [];
    const controlFlux: number[] = [];
    let runningDischarge = 0;
    const phaseSign = rng.next() < 0.5 ? 1 : -1;

    const sillStart = lakeOutletStartPt.get(chain[0]!);
    if (sillStart) {
      runningDischarge = cells.runoffFlux[chain[0]!]!;
      controlPts.push(sillStart);
      controlHints.push(chain[0]!);
      controlFlux.push(runningDischarge);
    }

    const turnCosAtNode = (idx: number): number => {
      if (idx <= 0) return 1.0;
      const pPrev: Point2D = [mesh.cellLon[chain[idx - 1]!]!, mesh.cellLat[chain[idx - 1]!]!];
      const pCur: Point2D = [mesh.cellLon[chain[idx]!]!, mesh.cellLat[chain[idx]!]!];
      const pNext: Point2D | null =
        idx + 1 < chain.length
          ? [mesh.cellLon[chain[idx + 1]!]!, mesh.cellLat[chain[idx + 1]!]!]
          : terminalPt;
      if (!pNext) return 1.0;
      const ux = pCur[0] - pPrev[0];
      const uy = pCur[1] - pPrev[1];
      const vx = pNext[0] - pCur[0];
      const vy = pNext[1] - pCur[1];
      const lu = Math.hypot(ux, uy);
      const lv = Math.hypot(vx, vy);
      if (lu < 1e-7 || lv < 1e-7) return 1.0;
      return clamp((ux * vx + uy * vy) / (lu * lv), -1, 1);
    };

    for (let i = 0; i < chain.length; i++) {
      const cid = chain[i]!;
      const lon = mesh.cellLon[cid]!;
      const lat = mesh.cellLat[cid]!;
      runningDischarge = Math.max(runningDischarge, cells.runoffFlux[cid]!);
      controlPts.push([lon, lat]);
      controlHints.push(cid);
      controlFlux.push(runningDischarge);

      if (i < chain.length - 1) {
        const nid = chain[i + 1]!;
        const nLon = mesh.cellLon[nid]!;
        const nLat = mesh.cellLat[nid]!;
        const edge = getSharedVoronoiEdge(mesh, cid, nid);
        const elev = cells.elevationMeters[cid]!;
        const baseMeanderAmp = elev < 250 ? 0.28 : elev < 750 ? 0.17 : 0.08;
        const cosTurn = Math.min(turnCosAtNode(i), turnCosAtNode(i + 1));
        const turnDamp = clamp((1 + cosTurn) * 0.5, 0.1, 1.0);
        const meanderAmp = baseMeanderAmp * turnDamp;
        const side = (i % 2 === 0 ? 1 : -1) * phaseSign;

        let midPt: Point2D | null = null;
        if (edge) {
          const t = clamp(0.5 + side * meanderAmp * (0.65 + 0.35 * rng.next()), 0.18, 0.82);
          const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
          const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
          const candLon = ex * 0.72 + (lon + nLon) * 0.5 * 0.28;
          const candLat = ey * 0.72 + (lat + nLat) * 0.5 * 0.28;
          const segDx = nLon - lon;
          const segDy = nLat - lat;
          const fwd1 = (candLon - lon) * segDx + (candLat - lat) * segDy;
          const fwd2 = (nLon - candLon) * segDx + (nLat - candLat) * segDy;
          if (fwd1 > 0 && fwd2 > 0 && isDryLandAtFloat32(state, candLon, candLat, cid)) {
            midPt = [candLon, candLat];
          } else {
            const safeLon = edge.midpoint[0] * 0.85 + (lon + nLon) * 0.5 * 0.15;
            const safeLat = edge.midpoint[1] * 0.85 + (lat + nLat) * 0.5 * 0.15;
            if (isDryLandAtFloat32(state, safeLon, safeLat, cid)) {
              midPt = [safeLon, safeLat];
            }
          }
        } else {
          const candLon = (lon + nLon) * 0.5;
          const candLat = (lat + nLat) * 0.5;
          if (isDryLandAtFloat32(state, candLon, candLat, cid)) {
            midPt = [candLon, candLat];
          }
        }

        if (midPt !== null) {
          runningDischarge = Math.max(
            runningDischarge,
            (runningDischarge + cells.runoffFlux[nid]!) * 0.5,
          );
          controlPts.push(midPt);
          controlHints.push(cid);
          controlFlux.push(runningDischarge);
        }
      }
    }

    if (terminalPt !== null) {
      // Prevent backward hook at shoreline if terminalPt is behind the last cell center
      if (controlPts.length >= 2) {
        const pPrev = controlPts[controlPts.length - 2]!;
        const pLast = controlPts[controlPts.length - 1]!;
        const ux = pLast[0] - pPrev[0];
        const uy = pLast[1] - pPrev[1];
        const vx = terminalPt[0] - pLast[0];
        const vy = terminalPt[1] - pLast[1];
        const lu = Math.hypot(ux, uy);
        const lv = Math.hypot(vx, vy);
        if (lu > 1e-7 && lv > 1e-7 && (ux * vx + uy * vy) / (lu * lv) < -0.35) {
          controlPts.pop();
          controlHints.pop();
          controlFlux.pop();
        }
      }
      runningDischarge = Math.max(runningDischarge, terminalFlux);
      controlPts.push([terminalPt[0], terminalPt[1]]);
      controlHints.push(chain[chain.length - 1]!);
      controlFlux.push(runningDischarge);
    }

    if (controlPts.length < 2) continue;

    // Sample centripetal Catmull-Rom (4 subdivisions per control span) with strict per-span dry-land guard
    const spans = sampleCentripetalCatmullRomSpans(controlPts, 4);
    const rawCoords: number[] = [Math.fround(controlPts[0]![0]), Math.fround(controlPts[0]![1])];
    const rawDischarges: number[] = [controlFlux[0]!];
    let curMaxDis = controlFlux[0]!;

    for (let k = 0; k < spans.length; k++) {
      const span = spans[k]!;
      const hint = controlHints[k]!;
      const f0 = controlFlux[k]!;
      const f1 = Math.max(f0, controlFlux[k + 1]!);
      const isMouthSpan = terminalPt !== null && k === spans.length - 1;

      let spanDry = true;
      const checkEnd = isMouthSpan ? span.length - 2 : span.length - 1;
      for (let s = 1; s <= checkEnd; s++) {
        if (!isDryLandAtFloat32(state, span[s]![0], span[s]![1], hint)) {
          spanDry = false;
          break;
        }
      }

      if (spanDry) {
        for (let s = 1; s < span.length; s++) {
          const u = s / (span.length - 1);
          curMaxDis = Math.max(curMaxDis, f0 + (f1 - f0) * u);
          rawCoords.push(Math.fround(span[s]![0]), Math.fround(span[s]![1]));
          rawDischarges.push(curMaxDis);
        }
      } else if (!isMouthSpan) {
        // Fallback to verified dry-land control knot
        curMaxDis = Math.max(curMaxDis, f1);
        rawCoords.push(Math.fround(controlPts[k + 1]![0]), Math.fround(controlPts[k + 1]![1]));
        rawDischarges.push(curMaxDis);
      } else {
        // Safe linear subdivision inside last dry-land Voronoi cell up to shoreline `terminalPt`
        const pA = controlPts[k]!;
        const pB = controlPts[k + 1]!;
        for (let s = 1; s <= 3; s++) {
          const u = (s / 4) * 0.9; // strictly inside dry-land Voronoi cell `hint`
          const lx = pA[0] + (pB[0] - pA[0]) * u;
          const ly = pA[1] + (pB[1] - pA[1]) * u;
          if (isDryLandAtFloat32(state, lx, ly, hint)) {
            curMaxDis = Math.max(curMaxDis, f0 + (f1 - f0) * u);
            rawCoords.push(Math.fround(lx), Math.fround(ly));
            rawDischarges.push(curMaxDis);
          }
        }
        curMaxDis = Math.max(curMaxDis, f1);
        rawCoords.push(Math.fround(pB[0]), Math.fround(pB[1]));
        rawDischarges.push(curMaxDis);
      }
    }

    const sanitized = sanitizeRiverPolyline(state, rawCoords, rawDischarges, chain[0]!);
    const coords = sanitized.coords;
    const discharges = sanitized.discharges;

    if (discharges.length < 5) continue;

    let pathLenMeters = 0;
    for (let i = 0; i < coords.length - 2; i += 2) {
      pathLenMeters += haversineMeters(
        coords[i]!,
        coords[i + 1]!,
        coords[i + 2]!,
        coords[i + 3]!,
        meta.planetRadiusMeters,
      );
    }
    if (pathLenMeters < 5000) continue;

    rivers.push({
      id: nextRiverId++,
      name: `${rng.pick(SYLLABLES_A)}${rng.pick(SYLLABLES_B)} River`,
      coordinates: Float32Array.from(coords),
      dischargeAtVertex: Float32Array.from(discharges),
      mouthWaterbodyId: mouthWid,
      pinned: false,
    });
  }

  state.waterbodies = waterbodies;
  state.rivers = rivers;
  state.landmassPolygons = extractContourPolygons(
    state,
    (id) => cells.waterbodyId[id] !== 0,
    deriveSeed(hydroSeed, 'landmass'),
  );
}

export function generateClimateAndHydrology(state: WorldState): void {
  generateClimate(state);
  generateHydrology(state);
}
