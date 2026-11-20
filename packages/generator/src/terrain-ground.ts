import { Delaunay } from 'd3-delaunay';
import {
  computeCellElevationGradients,
  findSurfaceTriangle,
  siteStartTriangles,
  surfaceElevationInTriangle,
  type SurfaceLocator,
  type WorldState,
} from '@fantasy-maps/core';

/**
 * The ground the map shows (core terrain-surface: each cell's elevation and limited slope, blended
 * over the Delaunay triangle around a point), over the cells alone. Inside the map it is the relief
 * the tiles draw; the tiles add rings of points beyond the map's edge that only change triangles
 * at the edge.
 */
interface Ground extends SurfaceLocator {
  elev: Float32Array;
  gradLon: Float32Array;
  gradLat: Float32Array;
}

const cache = new WeakMap<WorldState, Ground>();

function groundOf(state: WorldState): Ground {
  let g = cache.get(state);
  if (g) return g;
  const { mesh, cells } = state;
  const n = mesh.cellCount;
  const pts = new Float64Array(n * 2);
  const elev = new Float32Array(n);
  for (let c = 0; c < n; c++) {
    pts[2 * c] = mesh.cellLon[c]!;
    pts[2 * c + 1] = mesh.cellLat[c]!;
    elev[c] = cells.elevationMeters[c]!;
  }
  const delaunay = new Delaunay(pts);
  const { gradLon, gradLat } = computeCellElevationGradients(state);
  g = { pts, delaunay, siteStartTri: siteStartTriangles(delaunay, n), lastCell: 0, lastTri: 0, elev, gradLon, gradLat };
  cache.set(state, g);
  return g;
}

/** Elevation of the ground at (lon, lat), metres (the nearest cell's outside the triangulation). */
export function groundElevationAt(state: WorldState, lon: number, lat: number): number {
  const g = groundOf(state);
  const hit = findSurfaceTriangle(g, lon, lat);
  if (!hit) return g.elev[g.delaunay.find(lon, lat, g.lastCell)]!;
  const [a, b, c, wa, wb, wc] = hit;
  return surfaceElevationInTriangle(g.pts, g.elev, g.gradLon, g.gradLat, a, b, c, wa, wb, wc, lon, lat);
}
