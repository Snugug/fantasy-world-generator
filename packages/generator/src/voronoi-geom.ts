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

/**
 * Exact 2D Euclidean `(lon, lat)` nearest-site lookup via greedy Delaunay walk from `hintCell`,
 * with 2-ring verification at convergence to handle Mercator/latitude aspect stretch across obtuse triangles.
 */
export function findNearestCell(
  mesh: MeshGraph,
  lon: number,
  lat: number,
  hintCell: number = 0,
): number {
  let cur = Math.max(0, Math.min(mesh.cellCount - 1, hintCell));
  let dx = mesh.cellLon[cur]! - lon;
  let dy = mesh.cellLat[cur]! - lat;
  let bestDist = dx * dx + dy * dy;

  let guard = 0;
  while (guard++ < mesh.cellCount) {
    let improved = false;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;
    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const ndx = mesh.cellLon[nb]! - lon;
      const ndy = mesh.cellLat[nb]! - lat;
      const d = ndx * ndx + ndy * ndy;
      if (d < bestDist - 1e-14) {
        bestDist = d;
        cur = nb;
        improved = true;
      }
    }
    if (improved) continue;

    // Check 2-hop neighbors in case latitude aspect stretch flipped a Delaunay diagonal in (lon, lat)
    for (let i = s; i < e && !improved; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      const s2 = mesh.cellNeighborOffsets[nb]!;
      const e2 = mesh.cellNeighborOffsets[nb + 1]!;
      for (let j = s2; j < e2; j++) {
        const nb2 = mesh.cellNeighborIds[j]!;
        if (nb2 === cur) continue;
        const ndx = mesh.cellLon[nb2]! - lon;
        const ndy = mesh.cellLat[nb2]! - lat;
        const d = ndx * ndx + ndy * ndy;
        if (d < bestDist - 1e-14) {
          bestDist = d;
          cur = nb2;
          improved = true;
          break;
        }
      }
    }
    if (!improved) break;
  }

  return cur;
}
