// `segmentCrossesDrawnCoast`, `findNearestDrawnCoastPoint`, `oceanClearanceOf`.
import { getRouteSpatialCache, isOceanCell } from '../road-graph.js';
import type { Point2D } from '../spline.js';
import {
  type LandmassPolygonIndex,
  OCEAN_CLEARANCE_GRID,
  type OceanClearance,
  oceanClearanceCache,
  segmentsTouchOrCross2D,
} from './land-clearance-at.js';
import { isInsideDrawnLandmass } from './landmass-index-of.js';
import type { WorldState } from '@fantasy-maps/core';

export function segmentCrossesDrawnCoast(
  idx: LandmassPolygonIndex,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  if (idx.empty) return false;
  const size = idx.size;
  const clampB = (v: number): number => (v < 0 ? 0 : v >= size ? size - 1 : v);
  const pad = 1e-6;
  const x0 = clampB(Math.floor((Math.min(ax, bx) - pad - idx.minLon) * idx.invStepLon));
  const x1 = clampB(Math.floor((Math.max(ax, bx) + pad - idx.minLon) * idx.invStepLon));
  const y0 = clampB(Math.floor((Math.min(ay, by) - pad - idx.minLat) * idx.invStepLat));
  const y1 = clampB(Math.floor((Math.max(ay, by) + pad - idx.minLat) * idx.invStepLat));
  for (let byCell = y0; byCell <= y1; byCell++) {
    const row = byCell * size;
    for (let bxCell = x0; bxCell <= x1; bxCell++) {
      const b = row + bxCell;
      const s = idx.bucketOffsets[b]!;
      const e = idx.bucketOffsets[b + 1]!;
      for (let k = s; k < e; k++) {
        const ei = idx.bucketEdges[k]!;
        if (
          segmentsTouchOrCross2D(
            ax,
            ay,
            bx,
            by,
            idx.edgeAx[ei]!,
            idx.edgeAy[ei]!,
            idx.edgeBx[ei]!,
            idx.edgeBy[ei]!,
          )
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function findNearestDrawnCoastPoint(
  idx: LandmassPolygonIndex,
  lon: number,
  lat: number,
  maxRadiusDeg: number,
  bounds: WorldState['meta']['bounds'],
): { pt: Point2D; outwardNormal: Point2D; distDeg: number } | null {
  if (idx.empty) return null;
  const size = idx.size;
  const bx = Math.max(0, Math.min(size - 1, Math.floor((lon - idx.minLon) * idx.invStepLon)));
  const by = Math.max(0, Math.min(size - 1, Math.floor((lat - idx.minLat) * idx.invStepLat)));
  const maxRings = Math.min(size, Math.ceil(maxRadiusDeg / Math.max(1e-6, idx.stepDeg)) + 2);
  const epsBoundLon = Math.max(1e-5, (bounds.maxLon - bounds.minLon) * 1e-4);
  const epsBoundLat = Math.max(1e-5, (bounds.maxLat - bounds.minLat) * 1e-4);

  const isMapFrameEdge = (ax: number, ay: number, ex: number, ey: number): boolean =>
    (Math.abs(ax - bounds.minLon) <= epsBoundLon && Math.abs(ex - bounds.minLon) <= epsBoundLon) ||
    (Math.abs(ax - bounds.maxLon) <= epsBoundLon && Math.abs(ex - bounds.maxLon) <= epsBoundLon) ||
    (Math.abs(ay - bounds.minLat) <= epsBoundLat && Math.abs(ey - bounds.minLat) <= epsBoundLat) ||
    (Math.abs(ay - bounds.maxLat) <= epsBoundLat && Math.abs(ey - bounds.maxLat) <= epsBoundLat);

  let bestD2 = maxRadiusDeg * maxRadiusDeg;
  let bestCx = 0;
  let bestCy = 0;
  let bestEdgeIdx = -1;

  for (let ring = 0; ring <= maxRings; ring++) {
    for (let y = by - ring; y <= by + ring; y++) {
      if (y < 0 || y >= size) continue;
      const edgeRow = y === by - ring || y === by + ring;
      for (let x = bx - ring; x <= bx + ring; x += edgeRow ? 1 : 2 * ring) {
        if (x >= 0 && x < size) {
          const b = y * size + x;
          const s = idx.bucketOffsets[b]!;
          const e = idx.bucketOffsets[b + 1]!;
          for (let k = s; k < e; k++) {
            const ei = idx.bucketEdges[k]!;
            const ax = idx.edgeAx[ei]!;
            const ay = idx.edgeAy[ei]!;
            const ex = idx.edgeBx[ei]!;
            const ey = idx.edgeBy[ei]!;
            if (isMapFrameEdge(ax, ay, ex, ey)) continue;
            const dx = ex - ax;
            const dy = ey - ay;
            const l2 = dx * dx + dy * dy;
            const t = l2 > 1e-18 ? Math.max(0, Math.min(1, ((lon - ax) * dx + (lat - ay) * dy) / l2)) : 0;
            const cx = ax + dx * t;
            const cy = ay + dy * t;
            const d2 = (lon - cx) * (lon - cx) + (lat - cy) * (lat - cy);
            if (d2 < bestD2) {
              bestD2 = d2;
              bestCx = cx;
              bestCy = cy;
              bestEdgeIdx = ei;
            }
          }
        }
        if (ring === 0) break;
      }
    }
    const ruledOut = Math.max(0, ring - 1) * idx.stepDeg;
    if (bestEdgeIdx >= 0 && bestD2 <= ruledOut * ruledOut) break;
  }

  if (bestEdgeIdx < 0) return null;
  const dx = idx.edgeBx[bestEdgeIdx]! - idx.edgeAx[bestEdgeIdx]!;
  const dy = idx.edgeBy[bestEdgeIdx]! - idx.edgeAy[bestEdgeIdx]!;
  const len = Math.hypot(dx, dy) || 1;
  let nx = -dy / len;
  let ny = dx / len;
  const probe = 1.5e-4;
  const posIn = isInsideDrawnLandmass(idx, bestCx + nx * probe, bestCy + ny * probe);
  const negIn = isInsideDrawnLandmass(idx, bestCx - nx * probe, bestCy - ny * probe);
  if (posIn && !negIn) {
    nx = -nx;
    ny = -ny;
  } else if (posIn === negIn) {
    // Fallback: point outward away from settlement (lon, lat)
    if (nx * (bestCx - lon) + ny * (bestCy - lat) < 0) {
      nx = -nx;
      ny = -ny;
    }
  }
  return { pt: [bestCx, bestCy], outwardNormal: [nx, ny], distDeg: Math.sqrt(bestD2) };
}

export function oceanClearanceOf(state: WorldState): OceanClearance {
  // Kept with the route spatial cache, which is rebuilt whenever the mesh or the water changes.
  const owner = getRouteSpatialCache(state);
  const had = oceanClearanceCache.get(owner);
  if (had) return had;
  const { mesh } = state;
  const n = mesh.cellCount;
  const size = OCEAN_CLEARANCE_GRID;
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
  const stepLon = Math.max(1e-6, maxLon - minLon) / size;
  const stepLat = Math.max(1e-6, maxLat - minLat) / size;
  const invStepLon = 1 / stepLon;
  const invStepLat = 1 / stepLat;
  // Rings of squares (in either direction) to the nearest square holding a centre that is not ocean.
  const rings = new Int32Array(size * size).fill(-1);
  let frontier: number[] = [];
  const squareOf = new Int32Array(n).fill(-1);
  const landOffsets = new Uint32Array(size * size + 1);
  for (let c = 0; c < n; c++) {
    if (isOceanCell(state, c)) continue;
    const bx = Math.max(0, Math.min(size - 1, Math.floor((mesh.cellLon[c]! - minLon) * invStepLon)));
    const by = Math.max(0, Math.min(size - 1, Math.floor((mesh.cellLat[c]! - minLat) * invStepLat)));
    squareOf[c] = by * size + bx;
    landOffsets[by * size + bx + 1]!++;
    if (rings[by * size + bx] !== 0) {
      rings[by * size + bx] = 0;
      frontier.push(by * size + bx);
    }
  }
  for (let b = 0; b < size * size; b++) landOffsets[b + 1] = landOffsets[b + 1]! + landOffsets[b]!;
  const landCells = new Uint32Array(landOffsets[size * size]!);
  {
    const cursor = Uint32Array.from(landOffsets);
    for (let c = 0; c < n; c++) if (squareOf[c]! >= 0) landCells[cursor[squareOf[c]!]!++] = c;
  }
  for (let ring = 1; frontier.length > 0; ring++) {
    const next: number[] = [];
    for (const b of frontier) {
      const bx = b % size;
      const by = (b - bx) / size;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const x = bx + dx;
          const y = by + dy;
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          if (rings[y * size + x] !== -1) continue;
          rings[y * size + x] = ring;
          next.push(y * size + x);
        }
      }
    }
    frontier = next;
  }
  // A square `r` rings from the nearest such square has at least `r - 1` whole squares between; one
  // more is given up for rounding at the squares' edges.
  const clearDeg = new Float32Array(size * size);
  const step = Math.min(stepLon, stepLat);
  for (let b = 0; b < clearDeg.length; b++) {
    const r = rings[b]!;
    clearDeg[b] = r < 0 ? 1e9 : Math.max(0, r - 2) * step;
  }
  const built: OceanClearance = { minLon, minLat, invStepLon, invStepLat, size, clearDeg, stepDeg: step, landOffsets, landCells };
  oceanClearanceCache.set(owner, built);
  return built;
}
