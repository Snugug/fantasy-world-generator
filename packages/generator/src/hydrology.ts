import {
  createPrng,
  deriveSeed,
  haversineMeters,
  PIN_ELEVATION,
  type River,
  type Waterbody,
  type WorldState,
} from '@fantasy-maps/core';
import { generateClimate } from './climate.js';
import { MinHeap } from './min-heap.js';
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
  // First round sharp 120° Voronoi cell corners before fractal + Catmull-Rom interpolation
  let cur = roundChainCorners(pts, closed, minLon, minLat, maxLon, maxLat);
  const scales = [0.2, 0.085];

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
      const curved = sampleCentripetalCatmullRom(displaced, 3, true);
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
        const curved = sampleCentripetalCatmullRom(displaced, 3, false);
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

export function generateHydrology(state: WorldState): void {
  const { meta, mesh, cells } = state;
  const hydroSeed = deriveSeed(meta.worldSeed, 'stage:hydrology');
  const rng = createPrng(hydroSeed);
  const n = mesh.cellCount;

  cells.waterbodyId.fill(-1);
  cells.runoffFlux.fill(0);

  // 1. Flood-fill boundary-connected ocean (waterbodyId = 0)
  floodFillOcean(state);

  const waterbodies: Waterbody[] = [
    { id: 0, kind: 'ocean', surfaceElevationMeters: 0, polygonRings: [] },
  ];

  // 2. Exact Priority-Flood minimal spill surface `filled[c]`
  const filled = new Float32Array(n);
  const visited = new Uint8Array(n);
  const heap = new MinHeap();

  let oceanSeedCount = 0;
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] === 0) {
      filled[c] = cells.elevationMeters[c]!;
      visited[c] = 1;
      heap.push(c, filled[c]!);
      oceanSeedCount++;
    }
  }
  if (oceanSeedCount === 0) {
    for (let c = 0; c < n; c++) {
      if (mesh.cellBoundaryFlags[c] === 1) {
        filled[c] = cells.elevationMeters[c]!;
        visited[c] = 1;
        heap.push(c, filled[c]!);
      }
    }
  }

  while (heap.size > 0) {
    const item = heap.pop()!;
    const c = item.id;
    const hCur = filled[c]!;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (visited[nb]) continue;
      visited[nb] = 1;
      const hNb = Math.max(cells.elevationMeters[nb]!, hCur + 0.01);
      filled[nb] = hNb;
      heap.push(nb, hNb);
    }
  }

  // 3. FMG Depression Resolution: group depressed cells, keep <= 6 genuine deep basins (>= 4 cells, >= 65m depth),
  // and raise all minor noise pits directly to `filled[c]` as smooth alluvial plains
  const isDepressed = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== 0 && filled[c]! - cells.elevationMeters[c]! > 0.5) {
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

  const majorBasins = basins
    .filter((b) => b.cellIds.length >= 4 && b.maxDepth >= 65)
    .sort((a, b) => b.cellIds.length * b.maxDepth - a.cellIds.length * a.maxDepth)
    .slice(0, 6);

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
  for (let i = 0; i < majorBasins.length; i++) {
    const b = majorBasins[i]!;
    const wid = i + 1;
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

  // Find single lowest rim pour-point `(pourLakeCell, pourExteriorCell)` for each lake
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
        if (filled[nb]! < bestExtElev) {
          bestExtElev = filled[nb]!;
          bestLakeC = lc;
          bestExtC = nb;
        }
      }
    }
    lake.pourLakeCell = bestLakeC;
    lake.pourExteriorCell = bestExtC;
  }

  // 4. Downhill routing & lake water balance (inflow vs evaporation)
  const downhill = new Int32Array(n);
  downhill.fill(-1);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== -1) continue;
    const s = mesh.cellNeighborOffsets[c]!;
    const e = mesh.cellNeighborOffsets[c + 1]!;
    let bestNb = -1;
    let bestH = filled[c]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (filled[nb]! < bestH && getSharedVoronoiEdge(mesh, c, nb) !== null) {
        bestH = filled[nb]!;
        bestNb = nb;
      }
    }
    if (bestNb < 0) {
      for (let i = s; i < e; i++) {
        const nb = mesh.cellNeighborIds[i]!;
        if (filled[nb]! < bestH) {
          bestH = filled[nb]!;
          bestNb = nb;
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
  const hasUpstream = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (cells.waterbodyId[c] !== -1 || cells.elevationMeters[c]! < 0) continue;
    if (cells.runoffFlux[c]! < fluxThreshold) continue;
    const dst = downhill[c]!;
    if (dst >= 0 && cells.waterbodyId[dst] === -1 && cells.runoffFlux[dst]! >= fluxThreshold) {
      hasUpstream[dst] = 1;
    }
  }

  const sources: number[] = [];
  for (let c = 0; c < n; c++) {
    if (
      cells.waterbodyId[c] === -1 &&
      cells.elevationMeters[c]! >= 0 &&
      cells.runoffFlux[c]! >= fluxThreshold &&
      hasUpstream[c] === 0
    ) {
      sources.push(c);
    }
  }
  sources.sort((a, b) => filled[b]! - filled[a]!);

  const rivers: River[] = state.rivers.filter((r) => r.pinned);
  const visitedRiverCell = new Uint8Array(n);
  let nextRiverId = rivers.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  for (const src of sources) {
    if (cells.waterbodyId[src] !== -1 || cells.elevationMeters[src]! < 0) continue;

    const chain: number[] = [];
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
      chain.push(cur);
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

      if (visitedRiverCell[nxt] === 1) {
        // Tributary confluence: append `nxt`'s exact dry-land cell center for zero-gap join and stop
        chain.push(nxt);
        mouthWid = 0;
        terminalPt = null;
        break;
      }

      cur = nxt;
    }

    if (chain.length < 2 || (chain.length === 2 && terminalPt === null)) continue;

    // Build meandering control points along the dry-land cell chain
    const controlPts: Array<Point2D> = [];
    const controlHints: number[] = [];
    const controlFlux: number[] = [];
    let runningDischarge = 0;
    const phaseSign = rng.next() < 0.5 ? 1 : -1;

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
        // Wider meanders on flat alluvial plains (< 250m), tighter on steep mountain slopes
        const meanderAmp = elev < 250 ? 0.28 : elev < 750 ? 0.17 : 0.08;
        const side = (i % 2 === 0 ? 1 : -1) * phaseSign;

        let midPt: Point2D | null = null;
        if (edge) {
          const t = clamp(0.5 + side * meanderAmp * (0.65 + 0.35 * rng.next()), 0.16, 0.84);
          const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
          const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
          const candLon = ex * 0.76 + (lon + nLon) * 0.5 * 0.24;
          const candLat = ey * 0.76 + (lat + nLat) * 0.5 * 0.24;
          if (isDryLandAtFloat32(state, candLon, candLat, cid)) {
            midPt = [candLon, candLat];
          } else {
            const safeLon = edge.midpoint[0] * 0.92 + lon * 0.08;
            const safeLat = edge.midpoint[1] * 0.92 + lat * 0.08;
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
      runningDischarge = Math.max(runningDischarge, terminalFlux);
      controlPts.push([terminalPt[0], terminalPt[1]]);
      controlHints.push(chain[chain.length - 1]!);
      controlFlux.push(runningDischarge);
    }

    if (controlPts.length < 2) continue;

    // Sample centripetal Catmull-Rom (4 subdivisions per control span) with strict per-span dry-land guard
    const spans = sampleCentripetalCatmullRomSpans(controlPts, 4);
    const coords: number[] = [Math.fround(controlPts[0]![0]), Math.fround(controlPts[0]![1])];
    const discharges: number[] = [controlFlux[0]!];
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
          coords.push(Math.fround(span[s]![0]), Math.fround(span[s]![1]));
          discharges.push(curMaxDis);
        }
      } else if (!isMouthSpan) {
        // Fallback to verified dry-land control knot
        curMaxDis = Math.max(curMaxDis, f1);
        coords.push(Math.fround(controlPts[k + 1]![0]), Math.fround(controlPts[k + 1]![1]));
        discharges.push(curMaxDis);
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
            coords.push(Math.fround(lx), Math.fround(ly));
            discharges.push(curMaxDis);
          }
        }
        curMaxDis = Math.max(curMaxDis, f1);
        coords.push(Math.fround(pB[0]), Math.fround(pB[1]));
        discharges.push(curMaxDis);
      }
    }

    if (coords.length < 4) continue;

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
