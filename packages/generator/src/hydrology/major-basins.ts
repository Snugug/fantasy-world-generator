import { MinHeap } from '../min-heap.js';
import { createNoise2D } from '../noise.js';
import { floodFillOcean } from './extract-contour-polygons.js';
import { clamp } from './fractal-displace-chain.js';
import type { GenerateHydrologyArgs } from './generate-hydrology-args.js';
import { createPrng, deriveSeed, PIN_ELEVATION, type Waterbody } from '@fantasy-maps/core';

export interface BasinComponent {
  cellIds: number[];
  maxDepth: number;
  surfaceElev: number;
  minFilled: number;
}
export interface LakeRecord {
  wid: number;
  cellIds: number[];
  surfaceElev: number;
  minFilled: number;
  pourLakeCell: number;
  pourExteriorCell: number;
  kind: 'freshwater-lake' | 'saltwater-lake';
}
/** Part of `generateHydrology`: `meta`, `mesh`, `cells`, `hydroSeed`, `rng`, `reliefNoise` and what goes with them. */
export function hydrologyMajorBasins(args: GenerateHydrologyArgs) {
  const { state } = args;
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
  return { cells, filled, floodParent, hydroSeed, lakeRecords, mesh, meta, n, rng, waterbodies };
}

export type HydrologyMajorBasins = ReturnType<typeof hydrologyMajorBasins>;
