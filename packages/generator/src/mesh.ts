import { Delaunay } from 'd3-delaunay';
import {
  createPrng,
  deriveSeed,
  type LandmassTemplate,
  type MeshGraph,
  type WorldMeta,
} from '@fantasy-maps/core';

export function evaluateTemplateMask(
  nx: number,
  ny: number,
  template: LandmassTemplate,
  fbmVal: number,
): number {
  const dx = (nx - 0.5) * 2;
  const dy = (ny - 0.5) * 2;
  const dist = Math.hypot(dx, dy);

  switch (template) {
    case 'continent':
      return 0.52 - 0.82 * dist * dist + 0.65 * fbmVal;
    case 'archipelago':
      return 0.12 - 0.55 * dist * dist + 0.95 * fbmVal;
    case 'inland-sea':
      return (
        0.42 -
        0.95 * Math.exp(-dist * dist * 4.5) -
        0.35 * Math.pow(Math.max(Math.abs(dx), Math.abs(dy)), 4) +
        0.55 * fbmVal
      );
    case 'peninsula':
      return 0.45 - 0.7 * Math.abs(dy + 0.25 * dx) - 0.35 * Math.max(0, dx - 0.3) + 0.55 * fbmVal;
    case 'isthmus': {
      const band = Math.abs(dy - 0.35 * Math.sin(dx * 2.2));
      return 0.38 - 1.15 * band + 0.5 * fbmVal;
    }
  }
}

function computePolygonCentroid(poly: Array<[number, number]>): [number, number] {
  const n = poly.length - 1;
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = poly[i]!;
    const [x1, y1] = poly[(i + 1) % n]!;
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area2) > 1e-12) {
    const inv = 1 / (3 * area2);
    return [cx * inv, cy * inv];
  }
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += poly[i]![0];
    sy += poly[i]![1];
  }
  return [sx / n, sy / n];
}

export function buildMesh(meta: WorldMeta): MeshGraph {
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:mesh'));
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = maxLon - minLon;
  const spanLat = maxLat - minLat;
  const aspect = spanLon / Math.max(1e-3, spanLat);

  // Uniform jittered grid without circular template bias (Azgaar FMG Grid -> Lloyd relaxation)
  const target = Math.max(400, Math.round(meta.params.targetCellCount));
  const nyCount = Math.max(16, Math.round(Math.sqrt(target / aspect)));
  const nxCount = Math.max(16, Math.round(target / nyCount));
  const stepLon = spanLon / nxCount;
  const stepLat = spanLat / nyCount;

  const cellCount = nxCount * nyCount;
  let pts = new Float64Array(cellCount * 2);
  let writeIdx = 0;
  for (let iy = 0; iy < nyCount; iy++) {
    for (let ix = 0; ix < nxCount; ix++) {
      pts[writeIdx++] = minLon + (ix + 0.12 + rng.next() * 0.76) * stepLon;
      pts[writeIdx++] = minLat + (iy + 0.12 + rng.next() * 0.76) * stepLat;
    }
  }

  // Two passes of Lloyd Voronoi relaxation for well-shaped quasi-hexagonal cells
  const padLon = spanLon * 1e-4;
  const padLat = spanLat * 1e-4;
  for (let pass = 0; pass < 2; pass++) {
    const delaunay = new Delaunay(pts);
    const voronoi = delaunay.voronoi([minLon, minLat, maxLon, maxLat]);
    const nextPts = new Float64Array(pts.length);
    for (let c = 0; c < cellCount; c++) {
      const poly = voronoi.cellPolygon(c);
      if (!poly || poly.length < 4) {
        nextPts[c * 2] = pts[c * 2]!;
        nextPts[c * 2 + 1] = pts[c * 2 + 1]!;
        continue;
      }
      const [cx, cy] = computePolygonCentroid(poly as Array<[number, number]>);
      nextPts[c * 2] = Math.min(maxLon - padLon, Math.max(minLon + padLon, cx));
      nextPts[c * 2 + 1] = Math.min(maxLat - padLat, Math.max(minLat + padLat, cy));
    }
    pts = nextPts;
  }

  const delaunay = new Delaunay(pts);
  const voronoi = delaunay.voronoi([minLon, minLat, maxLon, maxLat]);

  const cellLon = new Float32Array(cellCount);
  const cellLat = new Float32Array(cellCount);
  const cellBoundaryFlags = new Uint8Array(cellCount);

  const vertexKeyMap = new Map<string, number>();
  const vLons: number[] = [];
  const vLats: number[] = [];
  const cellVertexOffsets = new Uint32Array(cellCount + 1);
  const cellVertexList: number[] = [];

  const cellNeighborOffsets = new Uint32Array(cellCount + 1);
  const cellNeighborList: number[] = [];

  const epsLon = spanLon * 1e-5;
  const epsLat = spanLat * 1e-5;

  for (let c = 0; c < cellCount; c++) {
    cellLon[c] = pts[c * 2]!;
    cellLat[c] = pts[c * 2 + 1]!;

    cellVertexOffsets[c] = cellVertexList.length;
    const poly = voronoi.cellPolygon(c);
    if (poly) {
      const ringLen = poly.length - 1;
      for (let i = 0; i < ringLen; i++) {
        const vx = poly[i]![0];
        const vy = poly[i]![1];
        if (
          Math.abs(vx - minLon) <= epsLon ||
          Math.abs(vx - maxLon) <= epsLon ||
          Math.abs(vy - minLat) <= epsLat ||
          Math.abs(vy - maxLat) <= epsLat
        ) {
          cellBoundaryFlags[c] = 1;
        }
        const key = `${Math.round(vx * 1e5)}:${Math.round(vy * 1e5)}`;
        let vid = vertexKeyMap.get(key);
        if (vid === undefined) {
          vid = vLons.length;
          vertexKeyMap.set(key, vid);
          vLons.push(vx);
          vLats.push(vy);
        }
        cellVertexList.push(vid);
      }
    }

    cellNeighborOffsets[c] = cellNeighborList.length;
    for (const nb of delaunay.neighbors(c)) {
      cellNeighborList.push(nb);
    }
  }
  cellVertexOffsets[cellCount] = cellVertexList.length;
  cellNeighborOffsets[cellCount] = cellNeighborList.length;

  return {
    cellCount,
    vertexCount: vLons.length,
    cellLon,
    cellLat,
    vertexLon: Float32Array.from(vLons),
    vertexLat: Float32Array.from(vLats),
    cellVertexOffsets,
    cellVertexIds: Uint32Array.from(cellVertexList),
    cellNeighborOffsets,
    cellNeighborIds: Uint32Array.from(cellNeighborList),
    cellBoundaryFlags,
  };
}
