import { Delaunay } from 'd3-delaunay';
import { createPrng, deriveSeed, type LandmassTemplate, type MeshGraph, type WorldMeta } from '@fantasy-maps/core';
import { createNoise2D } from './noise.js';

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
      return 0.42 - 0.95 * Math.exp(-dist * dist * 4.5) - 0.35 * Math.pow(Math.max(Math.abs(dx), Math.abs(dy)), 4) + 0.55 * fbmVal;
    case 'peninsula':
      return 0.45 - 0.7 * Math.abs(dy + 0.25 * dx) - 0.35 * Math.max(0, dx - 0.3) + 0.55 * fbmVal;
    case 'isthmus': {
      const band = Math.abs(dy - 0.35 * Math.sin(dx * 2.2));
      return 0.38 - 1.15 * band + 0.5 * fbmVal;
    }
  }
}

export function buildMesh(meta: WorldMeta): MeshGraph {
  const rng = createPrng(deriveSeed(meta.worldSeed, 'stage:mesh'));
  const preNoise = createNoise2D(deriveSeed(meta.worldSeed, 'stage:topology-shape'));
  const { minLon, minLat, maxLon, maxLat } = meta.bounds;
  const spanLon = maxLon - minLon;
  const spanLat = maxLat - minLat;
  const aspect = spanLon / Math.max(1e-3, spanLat);

  // Reserve ~82% for base jittered grid and ~18% for coastal refinement (Azgaar Grid -> Pack pattern)
  const baseTarget = Math.max(400, Math.floor(meta.params.targetCellCount * 0.82));
  const nyCount = Math.max(16, Math.round(Math.sqrt(baseTarget / aspect)));
  const nxCount = Math.max(16, Math.round(nyCount * aspect));
  const stepLon = spanLon / nxCount;
  const stepLat = spanLat / nyCount;

  const coords: number[] = [];
  for (let iy = 0; iy < nyCount; iy++) {
    for (let ix = 0; ix < nxCount; ix++) {
      const lon = minLon + (ix + 0.15 + rng.next() * 0.7) * stepLon;
      const lat = minLat + (iy + 0.15 + rng.next() * 0.7) * stepLat;
      coords.push(lon, lat);

      const nx = (lon - minLon) / spanLon;
      const ny = (lat - minLat) / spanLat;
      const mask = evaluateTemplateMask(nx, ny, meta.params.template, preNoise.fbm(nx * 3.2, ny * 3.2, 4));
      // Coastal band re-densification for crisp shorelines
      if (Math.abs(mask) < 0.11 && coords.length / 2 < meta.params.targetCellCount * 1.15) {
        const subLon = Math.min(maxLon - 1e-4, Math.max(minLon + 1e-4, lon + (rng.next() - 0.5) * stepLon * 0.55));
        const subLat = Math.min(maxLat - 1e-4, Math.max(minLat + 1e-4, lat + (rng.next() - 0.5) * stepLat * 0.55));
        coords.push(subLon, subLat);
      }
    }
  }

  // One Lloyd relaxation pass to prevent sliver triangles
  let delaunay = new Delaunay(Float64Array.from(coords));
  let voronoi = delaunay.voronoi([minLon, minLat, maxLon, maxLat]);
  const cellCount = coords.length / 2;
  const relaxed = new Float64Array(coords.length);
  for (let c = 0; c < cellCount; c++) {
    const poly = voronoi.cellPolygon(c);
    if (!poly || poly.length < 4) {
      relaxed[c * 2] = coords[c * 2]!;
      relaxed[c * 2 + 1] = coords[c * 2 + 1]!;
      continue;
    }
    let sx = 0;
    let sy = 0;
    const n = poly.length - 1;
    for (let i = 0; i < n; i++) {
      sx += poly[i]![0];
      sy += poly[i]![1];
    }
    relaxed[c * 2] = sx / n;
    relaxed[c * 2 + 1] = sy / n;
  }

  delaunay = new Delaunay(relaxed);
  voronoi = delaunay.voronoi([minLon, minLat, maxLon, maxLat]);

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
    cellLon[c] = relaxed[c * 2]!;
    cellLat[c] = relaxed[c * 2 + 1]!;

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
