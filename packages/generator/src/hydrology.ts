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

function edgeJitterHash(vA: number, vB: number, seed: number): number {
  const lo = Math.min(vA, vB);
  const hi = Math.max(vA, vB);
  let h = (seed ^ Math.imul(lo + 1, 0x9e3779b1) ^ Math.imul(hi + 1, 0x85ebca77)) >>> 0;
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

function extractContourPolygons(
  state: WorldState,
  isInside: (cellId: number) => boolean,
  contourSeed: number,
): Array<Array<[number, number]>> {
  const { meta, mesh } = state;
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const epsLon = (maxLon - minLon) * 1e-4;
  const epsLat = (maxLat - minLat) * 1e-4;

  const nextVertex = new Map<number, number[]>();
  const startEdges: Array<[number, number]> = [];

  for (let c = 0; c < mesh.cellCount; c++) {
    if (!isInside(c)) continue;
    const vStart = mesh.cellVertexOffsets[c]!;
    const vEnd = mesh.cellVertexOffsets[c + 1]!;
    const vCount = vEnd - vStart;
    if (vCount < 3) continue;

    const nStart = mesh.cellNeighborOffsets[c]!;
    const nEnd = mesh.cellNeighborOffsets[c + 1]!;
    const insideNeighborVerts = new Set<string>();
    for (let ni = nStart; ni < nEnd; ni++) {
      const nb = mesh.cellNeighborIds[ni]!;
      if (!isInside(nb)) continue;
      const nvS = mesh.cellVertexOffsets[nb]!;
      const nvE = mesh.cellVertexOffsets[nb + 1]!;
      const nvCount = nvE - nvS;
      for (let k = 0; k < nvCount; k++) {
        const a = mesh.cellVertexIds[nvS + k]!;
        const b = mesh.cellVertexIds[nvS + ((k + 1) % nvCount)]!;
        insideNeighborVerts.add(a < b ? `${a}:${b}` : `${b}:${a}`);
      }
    }

    for (let k = 0; k < vCount; k++) {
      const va = mesh.cellVertexIds[vStart + k]!;
      const vb = mesh.cellVertexIds[vStart + ((k + 1) % vCount)]!;
      const undirected = va < vb ? `${va}:${vb}` : `${vb}:${va}`;
      if (!insideNeighborVerts.has(undirected)) {
        const list = nextVertex.get(va) ?? [];
        list.push(vb);
        nextVertex.set(va, list);
        startEdges.push([va, vb]);
      }
    }
  }

  const used = new Set<string>();
  const rings: Array<Array<[number, number]>> = [];

  for (const [sA, sB] of startEdges) {
    const firstKey = `${sA}->${sB}`;
    if (used.has(firstKey)) continue;

    const ringIds: number[] = [sA, sB];
    used.add(firstKey);
    let curr = sB;
    let guard = 0;

    while (curr !== sA && guard++ < mesh.vertexCount + 5) {
      const candidates = nextVertex.get(curr);
      if (!candidates) break;
      const nxt = candidates.find((cand) => !used.has(`${curr}->${cand}`));
      if (nxt === undefined) break;
      used.add(`${curr}->${nxt}`);
      ringIds.push(nxt);
      curr = nxt;
    }

    if (ringIds.length >= 4 && curr === sA) {
      const uniqueIds = ringIds.slice(0, -1);
      // Subdivide interior edges with deterministic organic midpoint displacement
      let pts: Array<[number, number]> = [];
      for (let i = 0; i < uniqueIds.length; i++) {
        const v0 = uniqueIds[i]!;
        const v1 = uniqueIds[(i + 1) % uniqueIds.length]!;
        const x0 = mesh.vertexLon[v0]!;
        const y0 = mesh.vertexLat[v0]!;
        const x1 = mesh.vertexLon[v1]!;
        const y1 = mesh.vertexLat[v1]!;
        pts.push([x0, y0]);

        const b0 = isOnMapBoundary(x0, y0, minLon, minLat, maxLon, maxLat, epsLon, epsLat);
        const b1 = isOnMapBoundary(x1, y1, minLon, minLat, maxLon, maxLat, epsLon, epsLat);
        if (!b0 || !b1) {
          const dx = x1 - x0;
          const dy = y1 - y0;
          const jit = edgeJitterHash(v0, v1, contourSeed) * 0.24;
          const mx = Math.min(maxLon, Math.max(minLon, (x0 + x1) * 0.5 - dy * jit));
          const my = Math.min(maxLat, Math.max(minLat, (y0 + y1) * 0.5 + dx * jit));
          pts.push([mx, my]);
        }
      }

      // 2 passes of Chaikin corner-cutting (preserving exact map-boundary corners)
      for (let pass = 0; pass < 2; pass++) {
        const nextPts: Array<[number, number]> = [];
        const len = pts.length;
        for (let i = 0; i < len; i++) {
          const p0 = pts[i]!;
          const p1 = pts[(i + 1) % len]!;
          const b0 = isOnMapBoundary(p0[0], p0[1], minLon, minLat, maxLon, maxLat, epsLon, epsLat);
          const b1 = isOnMapBoundary(p1[0], p1[1], minLon, minLat, maxLon, maxLat, epsLon, epsLat);
          if (b0 && b1) {
            nextPts.push(p0);
          } else {
            nextPts.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
            nextPts.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
          }
        }
        pts = nextPts;
      }

      if (pts.length >= 3) {
        pts.push([pts[0]![0], pts[0]![1]]);
        rings.push(pts);
      }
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
  // and raise all minor noise pits directly to `filled[c]` as smooth alluvial plains!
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
    // Fallback if all shared-edge neighbors tied (only on degenerate boundary corners)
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

  // 5. Extract dendritic river polylines strictly on dry land (waterbodyId === -1)
  const fluxThreshold = Math.min(26, Math.max(9.5, 13.5 * Math.pow(n / 4000, -0.22)));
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
  // Trace highest-elevation mountain mainstems first so tributaries join cleanly at confluence cells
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
        // Lake termination: stop immediately at the exact shared Voronoi shoreline midpoint!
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
        // Ocean termination: stop immediately at the exact shared Voronoi coastline midpoint!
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
        // Tributary confluence: append `nxt`'s exact dry-land cell center for zero-gap join and stop!
        chain.push(nxt);
        mouthWid = 0;
        terminalPt = null;
        break;
      }

      cur = nxt;
    }

    if (chain.length < 2 || (chain.length === 2 && terminalPt === null)) continue;

    const coords: number[] = [];
    const discharges: number[] = [];
    let runningDischarge = 0;

    for (let i = 0; i < chain.length; i++) {
      const cid = chain[i]!;
      const lon = mesh.cellLon[cid]!;
      const lat = mesh.cellLat[cid]!;
      runningDischarge = Math.max(runningDischarge, cells.runoffFlux[cid]!);
      coords.push(lon, lat);
      discharges.push(runningDischarge);

      if (i < chain.length - 1) {
        const nid = chain[i + 1]!;
        const nLon = mesh.cellLon[nid]!;
        const nLat = mesh.cellLat[nid]!;
        const edge = getSharedVoronoiEdge(mesh, cid, nid);

        let midLon: number;
        let midLat: number;
        if (edge) {
          // Meander along the shared Voronoi edge between the two dry-land cells
          const t = 0.5 + (rng.next() - 0.5) * 0.34;
          const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * t;
          const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * t;
          // Blend slightly toward cell-pair midpoint for smooth flow while verifying dry-land Voronoi ownership
          const candLon = ex * 0.7 + (lon + nLon) * 0.5 * 0.3;
          const candLat = ey * 0.7 + (lat + nLat) * 0.5 * 0.3;
          const owner = findNearestCell(mesh, candLon, candLat, cid);
          if (cells.waterbodyId[owner] === -1 && cells.elevationMeters[owner]! >= 0) {
            midLon = candLon;
            midLat = candLat;
          } else {
            // Guaranteed inside dry-land Voronoi cell `cid` by convexity
            midLon = edge.midpoint[0] * 0.94 + lon * 0.06;
            midLat = edge.midpoint[1] * 0.94 + lat * 0.06;
          }
        } else {
          const candLon = (lon + nLon) * 0.5;
          const candLat = (lat + nLat) * 0.5;
          const owner = findNearestCell(mesh, candLon, candLat, cid);
          if (cells.waterbodyId[owner] === -1 && cells.elevationMeters[owner]! >= 0) {
            midLon = candLon;
            midLat = candLat;
          } else {
            continue;
          }
        }

        const nextDis = Math.max(
          runningDischarge,
          (runningDischarge + cells.runoffFlux[nid]!) * 0.5,
        );
        runningDischarge = nextDis;
        coords.push(midLon, midLat);
        discharges.push(runningDischarge);
      }
    }

    if (terminalPt !== null) {
      runningDischarge = Math.max(runningDischarge, terminalFlux);
      coords.push(terminalPt[0], terminalPt[1]);
      discharges.push(runningDischarge);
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
