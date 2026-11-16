import type { MeshGraph } from '@fantasy-maps/core';

export interface SharedVoronoiEdge {
  v0: [number, number];
  v1: [number, number];
  midpoint: [number, number];
}

export function getSharedVoronoiEdge(
  mesh: MeshGraph,
  cellA: number,
  cellB: number,
): SharedVoronoiEdge | null {
  const sA = mesh.cellVertexOffsets[cellA]!;
  const eA = mesh.cellVertexOffsets[cellA + 1]!;
  const sB = mesh.cellVertexOffsets[cellB]!;
  const eB = mesh.cellVertexOffsets[cellB + 1]!;

  let v0Id = -1;
  let v1Id = -1;

  for (let i = sA; i < eA; i++) {
    const va = mesh.cellVertexIds[i]!;
    for (let j = sB; j < eB; j++) {
      if (va === mesh.cellVertexIds[j]!) {
        if (v0Id === -1) {
          v0Id = va;
        } else if (va !== v0Id) {
          v1Id = va;
          break;
        }
      }
    }
    if (v1Id !== -1) break;
  }

  if (v0Id === -1 || v1Id === -1) return null;

  const x0 = mesh.vertexLon[v0Id]!;
  const y0 = mesh.vertexLat[v0Id]!;
  const x1 = mesh.vertexLon[v1Id]!;
  const y1 = mesh.vertexLat[v1Id]!;

  return {
    v0: [x0, y0],
    v1: [x1, y1],
    midpoint: [(x0 + x1) * 0.5, (y0 + y1) * 0.5],
  };
}

interface CellSpatialGrid {
  lon0: number;
  lat0: number;
  lonLast: number;
  latLast: number;
  minLon: number;
  minLat: number;
  invStepLon: number;
  invStepLat: number;
  cols: number;
  rows: number;
  bucketOffsets: Uint32Array;
  bucketCells: Uint32Array;
}

const gridCache = new WeakMap<MeshGraph, CellSpatialGrid>();

function getCellSpatialGrid(mesh: MeshGraph): CellSpatialGrid {
  const n = mesh.cellCount;
  const cached = gridCache.get(mesh);
  if (
    cached &&
    n > 0 &&
    cached.lon0 === mesh.cellLon[0] &&
    cached.lat0 === mesh.cellLat[0] &&
    cached.lonLast === mesh.cellLon[n - 1] &&
    cached.latLast === mesh.cellLat[n - 1]
  ) {
    return cached;
  }

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let c = 0; c < n; c++) {
    const x = mesh.cellLon[c]!;
    const y = mesh.cellLat[c]!;
    if (x < minLon) minLon = x;
    if (x > maxLon) maxLon = x;
    if (y < minLat) minLat = y;
    if (y > maxLat) maxLat = y;
  }

  const side = Math.max(16, Math.min(256, Math.ceil(Math.sqrt(Math.max(1, n)))));
  const cols = side;
  const rows = side;
  const spanLon = Math.max(1e-6, maxLon - minLon);
  const spanLat = Math.max(1e-6, maxLat - minLat);
  const invStepLon = cols / spanLon;
  const invStepLat = rows / spanLat;
  const totalBuckets = cols * rows;
  const counts = new Uint32Array(totalBuckets);

  for (let c = 0; c < n; c++) {
    const bx = Math.max(0, Math.min(cols - 1, Math.floor((mesh.cellLon[c]! - minLon) * invStepLon)));
    const by = Math.max(0, Math.min(rows - 1, Math.floor((mesh.cellLat[c]! - minLat) * invStepLat)));
    counts[by * cols + bx]!++;
  }

  const bucketOffsets = new Uint32Array(totalBuckets + 1);
  for (let b = 0; b < totalBuckets; b++) {
    bucketOffsets[b + 1] = bucketOffsets[b]! + counts[b]!;
  }
  const cursor = Uint32Array.from(bucketOffsets);
  const bucketCells = new Uint32Array(n);
  for (let c = 0; c < n; c++) {
    const bx = Math.max(0, Math.min(cols - 1, Math.floor((mesh.cellLon[c]! - minLon) * invStepLon)));
    const by = Math.max(0, Math.min(rows - 1, Math.floor((mesh.cellLat[c]! - minLat) * invStepLat)));
    const idx = by * cols + bx;
    bucketCells[cursor[idx]!] = c;
    cursor[idx]!++;
  }

  const built: CellSpatialGrid = {
    lon0: n > 0 ? mesh.cellLon[0]! : 0,
    lat0: n > 0 ? mesh.cellLat[0]! : 0,
    lonLast: n > 0 ? mesh.cellLon[n - 1]! : 0,
    latLast: n > 0 ? mesh.cellLat[n - 1]! : 0,
    minLon,
    minLat,
    invStepLon,
    invStepLat,
    cols,
    rows,
    bucketOffsets,
    bucketCells,
  };
  gridCache.set(mesh, built);
  return built;
}

/**
 * Exact 2D Euclidean `(lon, lat)` nearest-site lookup: seeds upper bound via fast greedy walk
 * from `hintCell`, then verifies exact global minimum across all spatial grid buckets within `sqrt(bestDist)`.
 */
export function findNearestCell(
  mesh: MeshGraph,
  lon: number,
  lat: number,
  hintCell: number = 0,
): number {
  const n = mesh.cellCount;
  if (n === 0) return 0;
  let cur = Math.max(0, Math.min(n - 1, hintCell));
  let dx = mesh.cellLon[cur]! - lon;
  let dy = mesh.cellLat[cur]! - lat;
  let bestDist = dx * dx + dy * dy;

  let guard = 0;
  while (guard++ < n) {
    let improved = false;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const ndx = mesh.cellLon[nb]! - lon;
      const ndy = mesh.cellLat[nb]! - lat;
      const d = ndx * ndx + ndy * ndy;
      if (d < bestDist - 1e-14 || (Math.abs(d - bestDist) <= 1e-14 && nb < cur)) {
        bestDist = d;
        cur = nb;
        improved = true;
      }
    }
    if (!improved) break;
  }

  const grid = getCellSpatialGrid(mesh);
  const rad = Math.sqrt(bestDist) + 1e-7;
  const minBx = Math.max(0, Math.min(grid.cols - 1, Math.floor((lon - rad - grid.minLon) * grid.invStepLon)));
  const maxBx = Math.max(0, Math.min(grid.cols - 1, Math.floor((lon + rad - grid.minLon) * grid.invStepLon)));
  const minBy = Math.max(0, Math.min(grid.rows - 1, Math.floor((lat - rad - grid.minLat) * grid.invStepLat)));
  const maxBy = Math.max(0, Math.min(grid.rows - 1, Math.floor((lat + rad - grid.minLat) * grid.invStepLat)));

  for (let by = minBy; by <= maxBy; by++) {
    const rowBase = by * grid.cols;
    for (let bx = minBx; bx <= maxBx; bx++) {
      const b = rowBase + bx;
      const start = grid.bucketOffsets[b]!;
      const end = grid.bucketOffsets[b + 1]!;
      for (let k = start; k < end; k++) {
        const cid = grid.bucketCells[k]!;
        const cdx = mesh.cellLon[cid]! - lon;
        const cdy = mesh.cellLat[cid]! - lat;
        const d = cdx * cdx + cdy * cdy;
        if (d < bestDist - 1e-14 || (Math.abs(d - bestDist) <= 1e-14 && cid < cur)) {
          bestDist = d;
          cur = cid;
        }
      }
    }
  }

  return cur;
}
