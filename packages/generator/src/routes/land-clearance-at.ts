// `areMeshNeighborsOrEqual`, `OceanClearance`, `landClearanceAt`, `oceanClearanceCache`, `LandmassRingBox`, `LandmassPolygonIndex` and what goes with them.
import type { WorldState } from '@fantasy-maps/core';

export const DEG_TO_RAD = Math.PI / 180;

export function areMeshNeighborsOrEqual(mesh: WorldState['mesh'], a: number, b: number): boolean {
  if (a === b) return true;
  const s = mesh.cellNeighborOffsets[a]!;
  const e = mesh.cellNeighborOffsets[a + 1]!;
  for (let i = s; i < e; i++) {
    if (mesh.cellNeighborIds[i] === b) return true;
  }
  return false;
}

/**
 * A coarse grid over the map saying how far every point of a square is, at least, from the nearest
 * cell centre that is not ocean (degrees). Lets segmentStaysOcean pass over samples that lie in open
 * sea without looking each one up.
 */
export interface OceanClearance {
  minLon: number;
  minLat: number;
  invStepLon: number;
  invStepLat: number;
  size: number;
  /** Per square: every centre that is not ocean is at least this far from any point of the square. */
  clearDeg: Float32Array;
  /** Side of a square, degrees (the shorter one). */
  stepDeg: number;
  /** The centres that are not ocean, by square: square `b` holds `landCells[landOffsets[b] .. landOffsets[b + 1])`. */
  landOffsets: Uint32Array;
  landCells: Uint32Array;
}

/** Rings of squares searched for the nearest centre that is not ocean before settling for a lower bound. */
const OCEAN_CLEARANCE_MAX_RINGS = 6;

/**
 * How far (lon, lat) is, at least, from the nearest cell centre that is not ocean, degrees: exact
 * where one lies within a few squares, else the distance those squares rule out.
 */
export function landClearanceAt(state: WorldState, clearance: OceanClearance, lon: number, lat: number): number {
  const { mesh } = state;
  const { size, landOffsets, landCells } = clearance;
  const bx = Math.max(0, Math.min(size - 1, Math.floor((lon - clearance.minLon) * clearance.invStepLon)));
  const by = Math.max(0, Math.min(size - 1, Math.floor((lat - clearance.minLat) * clearance.invStepLat)));
  let best = Infinity;
  for (let ring = 0; ring <= OCEAN_CLEARANCE_MAX_RINGS; ring++) {
    // Squares `ring` away (in either direction): the frame of the box of that half-width.
    for (let y = by - ring; y <= by + ring; y++) {
      if (y < 0 || y >= size) continue;
      const edgeRow = y === by - ring || y === by + ring;
      for (let x = bx - ring; x <= bx + ring; x += edgeRow ? 1 : 2 * ring) {
        if (x >= 0 && x < size) {
          const b = y * size + x;
          for (let k = landOffsets[b]!; k < landOffsets[b + 1]!; k++) {
            const c = landCells[k]!;
            const dx = mesh.cellLon[c]! - lon;
            const dy = mesh.cellLat[c]! - lat;
            const d2 = dx * dx + dy * dy;
            if (d2 < best) best = d2;
          }
        }
        if (ring === 0) break;
      }
    }
    // Centres in squares not yet searched are more than `ring - 1` squares away (one given up for rounding).
    const ruledOut = Math.max(0, ring - 1) * clearance.stepDeg;
    if (best <= ruledOut * ruledOut) return Math.sqrt(best);
    if (ring === OCEAN_CLEARANCE_MAX_RINGS) return Math.min(Math.sqrt(best), ruledOut);
  }
  return 0;
}

export const OCEAN_CLEARANCE_GRID = 256;

export const oceanClearanceCache = new WeakMap<object, OceanClearance>();

/**
 * Spatial index over `state.landmassPolygons` (the exact fractal-smoothed land polygons drawn to
 * screen). Used so sea routes and the ocean legs of river routes stay strictly outside drawn land,
 * never grazing or cutting across coastal headlands, peninsulas, or islands.
 */
export interface LandmassRingBox {
  ring: ReadonlyArray<[number, number]>;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface LandmassPolygonIndex {
  empty: boolean;
  ringCount: number;
  rings: LandmassRingBox[];
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  invStepLon: number;
  invStepLat: number;
  stepDeg: number;
  size: number;
  edgeAx: Float64Array;
  edgeAy: Float64Array;
  edgeBx: Float64Array;
  edgeBy: Float64Array;
  bucketOffsets: Uint32Array;
  bucketEdges: Uint32Array;
  /** 0 = strictly outside landmass, 1 = strictly inside landmass, 2 = contains coastline edge(s). */
  bucketStatus: Uint8Array;
  edgeStamp: Uint32Array;
  /**
   * For each bucket, the column of the first bucket at or right of it in its row that holds no
   * coastline (status 0 or 1), or `size` when there is none: a ray cast right stops there.
   */
  plainFrom: Int32Array;
  stampTick: number;
}

export const LANDMASS_GRID_SIZE = 128;

export const landmassIndexCache = new WeakMap<object, LandmassPolygonIndex>();

export function pointInRing2D(px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

export function segmentsTouchOrCross2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx)) return false;
  if (Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) return false;
  const orient = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): number =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  if ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) {
    if ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0)) return true;
  }
  const eps = 1e-12;
  const onSeg = (px: number, py: number, qx: number, qy: number, rx: number, ry: number): boolean =>
    rx >= Math.min(px, qx) - eps &&
    rx <= Math.max(px, qx) + eps &&
    ry >= Math.min(py, qy) - eps &&
    ry <= Math.max(py, qy) + eps;
  if (Math.abs(o1) <= eps && onSeg(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) <= eps && onSeg(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) <= eps && onSeg(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) <= eps && onSeg(cx, cy, dx, dy, bx, by)) return true;
  return false;
}
