// `extractContourPolygons`, `floodFillOcean`.
import { type Point2D, sampleCentripetalCatmullRom } from '../spline.js';
import { clamp, fractalDisplaceChain, isOnMapBoundary } from './fractal-displace-chain.js';
import { PIN_ELEVATION, type WorldState } from '@fantasy-maps/core';

export function extractContourPolygons(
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

export function floodFillOcean(state: WorldState): void {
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
