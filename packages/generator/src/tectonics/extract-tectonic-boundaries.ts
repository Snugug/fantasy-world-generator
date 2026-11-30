// `evalPlatePartition`, `propagateBoundaryField`, `BoundaryEdgeSeg`, `extractTectonicBoundaries`, `findSharedVoronoiVertices`, `TectonicHeightmapTarget`.
import { MinHeap } from '../min-heap.js';
import { chaikinSmoothOpen, type Point2D } from '../spline.js';
import { clamp, type InternalPlate, sampleGrid, type WarpGrid } from './build-warp-grid.js';
import type { MeshGraph, TectonicBoundary, TectonicBoundaryKind } from '@fantasy-maps/core';

export function evalPlatePartition(
  x: number,
  y: number,
  plates: readonly InternalPlate[],
  warp: WarpGrid,
): { bestIdx: number; bestDist: number; secondDist: number } {
  const wx = x + sampleGrid(warp.dx, warp, x, y);
  const wy = y + sampleGrid(warp.dy, warp, x, y);

  let bestIdx = 0;
  let bestDist = Infinity;
  let secondDist = Infinity;

  for (let p = 0; p < plates.length; p++) {
    const seeds = plates[p]!.seeds;
    let pDist = Infinity;
    for (let s = 0; s < seeds.length; s++) {
      const sd = seeds[s]!;
      const d = Math.hypot(wx - sd.x, wy - sd.y) / sd.weight;
      if (d < pDist) pDist = d;
    }
    if (pDist < bestDist) {
      secondDist = bestDist;
      bestDist = pDist;
      bestIdx = p;
    } else if (pDist < secondDist) {
      secondDist = pDist;
    }
  }
  return { bestIdx, bestDist, secondDist };
}

export function propagateBoundaryField(
  mesh: MeshGraph,
  cellX: Float32Array,
  cellY: Float32Array,
  seedCells: readonly number[],
  seedIntensity: readonly number[],
  maxDist: number,
  allowedMask?: Uint8Array,
): { dist: Float32Array; intensity: Float32Array } {
  const n = mesh.cellCount;
  const dist = new Float32Array(n);
  dist.fill(maxDist + 1);
  const intensity = new Float32Array(n);

  if (seedCells.length === 0) return { dist, intensity };

  const heap = new MinHeap();
  for (let i = 0; i < seedCells.length; i++) {
    const c = seedCells[i]!;
    const inten = seedIntensity[i]!;
    if (allowedMask && allowedMask[c] === 0) continue;
    if (dist[c]! > 0 || inten > intensity[c]!) {
      dist[c] = 0;
      intensity[c] = Math.max(intensity[c]!, inten);
      heap.push(c, 0);
    }
  }

  while (heap.size > 0) {
    const poppedKey = heap.peekKey();
    const u = heap.popId();
    const du = dist[u]!;
    if (poppedKey > du + 1e-6 || du >= maxDist) continue;
    const ux = cellX[u]!;
    const uy = cellY[u]!;
    const intenU = intensity[u]!;
    const s = mesh.cellNeighborOffsets[u]!;
    const e = mesh.cellNeighborOffsets[u + 1]!;
    for (let i = s; i < e; i++) {
      const v = mesh.cellNeighborIds[i]!;
      if (allowedMask && allowedMask[v] === 0) continue;
      const step = Math.hypot(cellX[v]! - ux, cellY[v]! - uy);
      const nd = du + step;
      if (nd < dist[v]! && nd <= maxDist) {
        dist[v] = nd;
        intensity[v] = intenU;
        heap.push(v, nd);
      }
    }
  }

  return { dist, intensity };
}

export interface BoundaryEdgeSeg {
  va: number;
  vb: number;
  plateAId: number;
  plateBId: number;
  kind: TectonicBoundaryKind;
  intensity: number;
  overridingPlateId: number | null;
}

export function extractTectonicBoundaries(
  mesh: MeshGraph,
  edgeSegs: readonly BoundaryEdgeSeg[],
): TectonicBoundary[] {
  if (edgeSegs.length === 0) return [];

  const groups = new Map<
    string,
    {
      plateAId: number;
      plateBId: number;
      kind: TectonicBoundaryKind;
      overridingPlateId: number | null;
      segs: BoundaryEdgeSeg[];
    }
  >();

  for (const seg of edgeSegs) {
    const a = Math.min(seg.plateAId, seg.plateBId);
    const b = Math.max(seg.plateAId, seg.plateBId);
    const key = `${a}:${b}:${seg.kind}:${seg.overridingPlateId ?? 0}`;
    let grp = groups.get(key);
    if (!grp) {
      grp = {
        plateAId: a,
        plateBId: b,
        kind: seg.kind,
        overridingPlateId: seg.overridingPlateId,
        segs: [],
      };
      groups.set(key, grp);
    }
    grp.segs.push(seg);
  }

  const out: TectonicBoundary[] = [];
  const sortedKeys = Array.from(groups.keys()).sort();

  for (const key of sortedKeys) {
    const grp = groups.get(key)!;
    const adj = new Map<number, Array<{ to: number; segIdx: number }>>();
    for (let i = 0; i < grp.segs.length; i++) {
      const seg = grp.segs[i]!;
      let listA = adj.get(seg.va);
      if (!listA) adj.set(seg.va, (listA = []));
      listA.push({ to: seg.vb, segIdx: i });
      let listB = adj.get(seg.vb);
      if (!listB) adj.set(seg.vb, (listB = []));
      listB.push({ to: seg.va, segIdx: i });
    }

    const usedSeg = new Uint8Array(grp.segs.length);
    const vertices = Array.from(adj.keys()).sort((a, b) => a - b);
    const orderedStarts = [
      ...vertices.filter((v) => (adj.get(v)?.length ?? 0) !== 2),
      ...vertices.filter((v) => (adj.get(v)?.length ?? 0) === 2),
    ];

    for (const startV of orderedStarts) {
      const inc = adj.get(startV)!;
      for (const firstEdge of inc) {
        if (usedSeg[firstEdge.segIdx]) continue;

        const chainVerts: number[] = [startV];
        let intenSum = 0;
        let segCount = 0;
        let cur = startV;
        let nextEdge: { to: number; segIdx: number } | undefined = firstEdge;

        while (nextEdge && !usedSeg[nextEdge.segIdx]) {
          usedSeg[nextEdge.segIdx] = 1;
          intenSum += grp.segs[nextEdge.segIdx]!.intensity;
          segCount++;
          cur = nextEdge.to;
          chainVerts.push(cur);

          const nextList = adj.get(cur);
          if (!nextList || nextList.length > 2) break;
          nextEdge = nextList.find((e) => !usedSeg[e.segIdx]);
        }

        if (chainVerts.length < 3) continue;

        const rawPts: Point2D[] = chainVerts.map((v) => [mesh.vertexLon[v]!, mesh.vertexLat[v]!]);
        const smoothed = rawPts.length >= 4 ? chaikinSmoothOpen(rawPts, 1) : rawPts;
        const coords = new Float32Array(smoothed.length * 2);
        for (let i = 0; i < smoothed.length; i++) {
          coords[i * 2] = smoothed[i]![0];
          coords[i * 2 + 1] = smoothed[i]![1];
        }

        out.push({
          id: out.length + 1,
          plateAId: grp.plateAId,
          plateBId: grp.plateBId,
          kind: grp.kind,
          intensity: clamp(intenSum / Math.max(1, segCount), 0.1, 1.0),
          overridingPlateId: grp.overridingPlateId,
          coordinates: coords,
        });
      }
    }
  }

  return out;
}

export function findSharedVoronoiVertices(mesh: MeshGraph, a: number, b: number): [number, number] | null {
  const sA = mesh.cellVertexOffsets[a]!;
  const eA = mesh.cellVertexOffsets[a + 1]!;
  const sB = mesh.cellVertexOffsets[b]!;
  const eB = mesh.cellVertexOffsets[b + 1]!;
  let v0 = -1;
  for (let i = sA; i < eA; i++) {
    const va = mesh.cellVertexIds[i]!;
    for (let j = sB; j < eB; j++) {
      if (mesh.cellVertexIds[j] === va) {
        if (v0 < 0) v0 = va;
        else if (va !== v0) return [v0, va];
      }
    }
  }
  return null;
}

export interface TectonicHeightmapTarget {
  readonly h: Float32Array;
  readonly rawNx: Float32Array;
  readonly rawNy: Float32Array;
  applyCoastalDetail(amplitude?: number): void;
  smooth(fr?: number): void;
  mask(power: number): void;
}
