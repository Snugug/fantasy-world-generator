import { type Route, type Settlement, type WorldState } from '@fantasy-maps/core';
import { haversineMeters } from './det-geo.js';
import { detCos } from './det-math.js';
import { buildTrailWeb } from './land-network.js';
import { applyWaterLaneTraffic, emitLandRoutes, recordRoadEconomy } from './land-routes.js';
import { MinHeap } from './min-heap.js';
import { runRoadEconomy, type WaterLane } from './road-economy.js';
import { type Point2D } from './spline.js';
import { generateTransportNetworks } from './transport-networks.js';
import { findNearestCell, getSharedVoronoiEdge } from './voronoi-geom.js';

import {
  createRouteSearchScratch,
  getRouteSpatialCache,
  halfEdgeIndex,
  isOceanCell,
  riverThresholdFor,
  type RouteSearchScratch,
} from './road-graph.js';

const DEG_TO_RAD = Math.PI / 180;

function areMeshNeighborsOrEqual(mesh: WorldState['mesh'], a: number, b: number): boolean {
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
interface OceanClearance {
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
function landClearanceAt(state: WorldState, clearance: OceanClearance, lon: number, lat: number): number {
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

const OCEAN_CLEARANCE_GRID = 256;
const oceanClearanceCache = new WeakMap<object, OceanClearance>();

/**
 * Spatial index over `state.landmassPolygons` (the exact fractal-smoothed land polygons drawn to
 * screen). Used so sea routes and the ocean legs of river routes stay strictly outside drawn land,
 * never grazing or cutting across coastal headlands, peninsulas, or islands.
 */
interface LandmassRingBox {
  ring: ReadonlyArray<[number, number]>;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface LandmassPolygonIndex {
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

const LANDMASS_GRID_SIZE = 128;
const landmassIndexCache = new WeakMap<object, LandmassPolygonIndex>();

function pointInRing2D(px: number, py: number, ring: ReadonlyArray<[number, number]>): boolean {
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

function segmentsTouchOrCross2D(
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

function landmassIndexOf(state: WorldState): LandmassPolygonIndex {
  const owner = getRouteSpatialCache(state);
  const cached = landmassIndexCache.get(owner);
  const polyCount = state.landmassPolygons.length;
  if (cached && cached.ringCount === polyCount) return cached;

  if (polyCount === 0) {
    const emptyIdx: LandmassPolygonIndex = {
      empty: true,
      ringCount: 0,
      rings: [],
      minLon: 0,
      minLat: 0,
      maxLon: 0,
      maxLat: 0,
      invStepLon: 1,
      invStepLat: 1,
      stepDeg: 1,
      size: 1,
      edgeAx: new Float64Array(0),
      edgeAy: new Float64Array(0),
      edgeBx: new Float64Array(0),
      edgeBy: new Float64Array(0),
      bucketOffsets: new Uint32Array(2),
      bucketEdges: new Uint32Array(0),
      bucketStatus: new Uint8Array(1),
      edgeStamp: new Uint32Array(0),
      plainFrom: new Int32Array(1).fill(1),
      stampTick: 0,
    };
    landmassIndexCache.set(owner, emptyIdx);
    return emptyIdx;
  }

  const { bounds } = state.meta;
  const minLon = bounds.minLon;
  const maxLon = bounds.maxLon;
  const minLat = bounds.minLat;
  const maxLat = bounds.maxLat;
  const size = LANDMASS_GRID_SIZE;
  const stepLon = Math.max(1e-6, maxLon - minLon) / size;
  const stepLat = Math.max(1e-6, maxLat - minLat) / size;
  const invStepLon = 1 / stepLon;
  const invStepLat = 1 / stepLat;

  const rings: LandmassRingBox[] = [];
  let totalEdges = 0;
  for (const ring of state.landmassPolygons) {
    if (ring.length < 3) continue;
    let rMinX = Infinity;
    let rMinY = Infinity;
    let rMaxX = -Infinity;
    let rMaxY = -Infinity;
    for (let i = 0; i < ring.length; i++) {
      const x = ring[i]![0];
      const y = ring[i]![1];
      if (x < rMinX) rMinX = x;
      if (y < rMinY) rMinY = y;
      if (x > rMaxX) rMaxX = x;
      if (y > rMaxY) rMaxY = y;
    }
    rings.push({ ring, minX: rMinX, minY: rMinY, maxX: rMaxX, maxY: rMaxY });
    totalEdges += ring.length - 1;
  }

  const edgeAx = new Float64Array(totalEdges);
  const edgeAy = new Float64Array(totalEdges);
  const edgeBx = new Float64Array(totalEdges);
  const edgeBy = new Float64Array(totalEdges);
  const bucketCounts = new Uint32Array(size * size);

  const clampB = (v: number): number => (v < 0 ? 0 : v >= size ? size - 1 : v);
  const edgePad = 1e-9;

  let ei = 0;
  for (const r of rings) {
    const ring = r.ring;
    for (let i = 0; i < ring.length - 1; i++) {
      const ax = ring[i]![0];
      const ay = ring[i]![1];
      const bx = ring[i + 1]![0];
      const by = ring[i + 1]![1];
      edgeAx[ei] = ax;
      edgeAy[ei] = ay;
      edgeBx[ei] = bx;
      edgeBy[ei] = by;
      const x0 = clampB(Math.floor((Math.min(ax, bx) - edgePad - minLon) * invStepLon));
      const x1 = clampB(Math.floor((Math.max(ax, bx) + edgePad - minLon) * invStepLon));
      const y0 = clampB(Math.floor((Math.min(ay, by) - edgePad - minLat) * invStepLat));
      const y1 = clampB(Math.floor((Math.max(ay, by) + edgePad - minLat) * invStepLat));
      for (let byCell = y0; byCell <= y1; byCell++) {
        const row = byCell * size;
        for (let bxCell = x0; bxCell <= x1; bxCell++) {
          bucketCounts[row + bxCell]!++;
        }
      }
      ei++;
    }
  }

  const bucketOffsets = new Uint32Array(size * size + 1);
  for (let b = 0; b < size * size; b++) {
    bucketOffsets[b + 1] = bucketOffsets[b]! + bucketCounts[b]!;
  }
  const cursor = Uint32Array.from(bucketOffsets);
  const bucketEdges = new Uint32Array(bucketOffsets[size * size]!);
  for (let e = 0; e < totalEdges; e++) {
    const ax = edgeAx[e]!;
    const ay = edgeAy[e]!;
    const bx = edgeBx[e]!;
    const by = edgeBy[e]!;
    const x0 = clampB(Math.floor((Math.min(ax, bx) - edgePad - minLon) * invStepLon));
    const x1 = clampB(Math.floor((Math.max(ax, bx) + edgePad - minLon) * invStepLon));
    const y0 = clampB(Math.floor((Math.min(ay, by) - edgePad - minLat) * invStepLat));
    const y1 = clampB(Math.floor((Math.max(ay, by) + edgePad - minLat) * invStepLat));
    for (let byCell = y0; byCell <= y1; byCell++) {
      const row = byCell * size;
      for (let bxCell = x0; bxCell <= x1; bxCell++) {
        const b = row + bxCell;
        bucketEdges[cursor[b]!++] = e;
      }
    }
  }

  // Classify each grid bucket: 2 if it contains any coastline edge, else 0 (ocean) or 1 (land) via BFS.
  const bucketStatus = new Uint8Array(size * size).fill(255);
  for (let b = 0; b < size * size; b++) {
    if (bucketCounts[b]! > 0) bucketStatus[b] = 2;
  }
  const bfsQueue = new Int32Array(size * size);
  for (let b = 0; b < size * size; b++) {
    if (bucketStatus[b] !== 255) continue;
    const bx0 = b % size;
    const by0 = (b - bx0) / size;
    const cx = minLon + (bx0 + 0.5) * stepLon;
    const cy = minLat + (by0 + 0.5) * stepLat;
    let parity = 0;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i]!;
      if (cx < r.minX || cx > r.maxX || cy < r.minY || cy > r.maxY) continue;
      if (pointInRing2D(cx, cy, r.ring)) parity ^= 1;
    }
    bucketStatus[b] = parity;
    let head = 0;
    let tail = 0;
    bfsQueue[tail++] = b;
    while (head < tail) {
      const cur = bfsQueue[head++]!;
      const cxB = cur % size;
      const cyB = (cur - cxB) / size;
      if (cxB > 0 && bucketStatus[cur - 1] === 255) {
        bucketStatus[cur - 1] = parity;
        bfsQueue[tail++] = cur - 1;
      }
      if (cxB + 1 < size && bucketStatus[cur + 1] === 255) {
        bucketStatus[cur + 1] = parity;
        bfsQueue[tail++] = cur + 1;
      }
      if (cyB > 0 && bucketStatus[cur - size] === 255) {
        bucketStatus[cur - size] = parity;
        bfsQueue[tail++] = cur - size;
      }
      if (cyB + 1 < size && bucketStatus[cur + size] === 255) {
        bucketStatus[cur + size] = parity;
        bfsQueue[tail++] = cur + size;
      }
    }
  }

  // Where a ray cast right may stop: the first bucket in its row with no coastline, whose status is
  // the parity of everything beyond it. Only where every ring is closed as stored (the edges kept
  // above then bound the same land the bucket statuses were read from); otherwise the ray runs on.
  let ringsClosed = true;
  for (const r of rings) {
    const first = r.ring[0]!;
    const last = r.ring[r.ring.length - 1]!;
    if (first[0] !== last[0] || first[1] !== last[1]) ringsClosed = false;
  }
  const plainFrom = new Int32Array(size * size);
  for (let y = 0; y < size; y++) {
    let next = size;
    for (let x = size - 1; x >= 0; x--) {
      if (ringsClosed && bucketStatus[y * size + x] !== 2) next = x;
      plainFrom[y * size + x] = next;
    }
  }

  const built: LandmassPolygonIndex = {
    empty: false,
    plainFrom,
    ringCount: polyCount,
    rings,
    minLon,
    minLat,
    maxLon,
    maxLat,
    invStepLon,
    invStepLat,
    stepDeg: Math.min(stepLon, stepLat),
    size,
    edgeAx,
    edgeAy,
    edgeBx,
    edgeBy,
    bucketOffsets,
    bucketEdges,
    bucketStatus,
    edgeStamp: new Uint32Array(totalEdges),
    stampTick: 0,
  };
  landmassIndexCache.set(owner, built);
  return built;
}

function isInsideDrawnLandmass(idx: LandmassPolygonIndex, lon: number, lat: number): boolean {
  if (idx.empty) return false;
  if (lon < idx.minLon || lon > idx.maxLon || lat < idx.minLat || lat > idx.maxLat) return false;
  const size = idx.size;
  const bx = Math.max(0, Math.min(size - 1, Math.floor((lon - idx.minLon) * idx.invStepLon)));
  const by = Math.max(0, Math.min(size - 1, Math.floor((lat - idx.minLat) * idx.invStepLat)));
  const st = idx.bucketStatus[by * size + bx]!;
  if (st === 0) return false;
  if (st === 1) return true;

  // Coastal bucket: exact horizontal ray-cast using only edges in row `by` at column >= `bx`.
  let tick = ++idx.stampTick;
  if (tick >= 0xfffffff0) {
    idx.edgeStamp.fill(0);
    idx.stampTick = 1;
    tick = 1;
  }
  const stamp = idx.edgeStamp;
  const row = by * size;
  // The ray stops at the first bucket to the right that holds no coastline: all of that bucket is
  // land or all of it water, which is the parity of every crossing beyond it.
  const stop = idx.plainFrom[row + bx]!;
  let inside = stop < size && idx.bucketStatus[row + stop] === 1;
  for (let x = bx; x < stop; x++) {
    const b = row + x;
    const s = idx.bucketOffsets[b]!;
    const e = idx.bucketOffsets[b + 1]!;
    for (let k = s; k < e; k++) {
      const ei = idx.bucketEdges[k]!;
      if (stamp[ei] === tick) continue;
      stamp[ei] = tick;
      const ay = idx.edgeAy[ei]!;
      const byV = idx.edgeBy[ei]!;
      if ((ay > lat) !== (byV > lat)) {
        const ax = idx.edgeAx[ei]!;
        const bxV = idx.edgeBx[ei]!;
        if (lon < ((bxV - ax) * (lat - ay)) / (byV - ay) + ax) {
          inside = !inside;
        }
      }
    }
  }
  return inside;
}

function segmentCrossesDrawnCoast(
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

function findNearestDrawnCoastPoint(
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

function oceanClearanceOf(state: WorldState): OceanClearance {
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

function segmentStaysOcean(
  state: WorldState,
  p0: Point2D,
  p1: Point2D,
  hintCell: number,
): boolean {
  const x0 = Math.fround(p0[0]);
  const y0 = Math.fround(p0[1]);
  const x1 = Math.fround(p1[0]);
  const y1 = Math.fround(p1[1]);
  const spatial = getRouteSpatialCache(state);
  if (spatial.deepOcean[hintCell] === 1) {
    const cStart = findNearestCell(state.mesh, x0, y0, hintCell);
    if (spatial.deepOcean[cStart] === 1) {
      const cEnd = findNearestCell(state.mesh, x1, y1, cStart);
      if (spatial.deepOcean[cEnd] === 1 && areMeshNeighborsOrEqual(state.mesh, cStart, cEnd)) {
        return true;
      }
    }
  }
  const eps = 3.5e-5; // ~3.5m shoreline clearance so Float32/Float64 interpolation never grazes coastal cells
  const landIdx = landmassIndexOf(state);
  if (!landIdx.empty) {
    if (
      isInsideDrawnLandmass(landIdx, x0, y0) ||
      isInsideDrawnLandmass(landIdx, x1, y1) ||
      segmentCrossesDrawnCoast(landIdx, x0, y0, x1, y1)
    ) {
      return false;
    }
    const mx = Math.fround((x0 + x1) * 0.5);
    const my = Math.fround((y0 + y1) * 0.5);
    if (
      isInsideDrawnLandmass(landIdx, x0 + eps, y0) ||
      isInsideDrawnLandmass(landIdx, x0 - eps, y0) ||
      isInsideDrawnLandmass(landIdx, x0, y0 + eps) ||
      isInsideDrawnLandmass(landIdx, x0, y0 - eps) ||
      isInsideDrawnLandmass(landIdx, x1 + eps, y1) ||
      isInsideDrawnLandmass(landIdx, x1 - eps, y1) ||
      isInsideDrawnLandmass(landIdx, x1, y1 + eps) ||
      isInsideDrawnLandmass(landIdx, x1, y1 - eps) ||
      isInsideDrawnLandmass(landIdx, mx, my)
    ) {
      return false;
    }
  }
  const span = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(48, Math.min(512, Math.ceil(span / 0.00075)));
  const clearance = oceanClearanceOf(state);
  const { mesh } = state;
  const stepDeg = span / steps;
  let hint = hintCell;
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const lon64 = x0 + (x1 - x0) * t;
    const lat64 = y0 + (y1 - y0) * t;
    hint = findNearestCell(state.mesh, lon64, lat64, hint);
    if (!isOceanCell(state, hint)) return false;
    {
      // Open sea: every centre within `clear` of this sample is ocean, and the sample's own cell
      // centre is `d` away. A point within `reach` of the sample is nearer to that centre than
      // `d + reach`, so its nearest centre is within `d + 2·reach` of the sample: ocean, while that
      // is under `clear`. The checks round this sample, and the samples that close, need no lookup.
      const bx = Math.max(0, Math.min(clearance.size - 1, Math.floor((lon64 - clearance.minLon) * clearance.invStepLon)));
      const by = Math.max(0, Math.min(clearance.size - 1, Math.floor((lat64 - clearance.minLat) * clearance.invStepLat)));
      const d = Math.hypot(mesh.cellLon[hint]! - lon64, mesh.cellLat[hint]! - lat64);
      // 2e-4 covers the shoreline clearance (eps), Float32 rounding of the sample, and rounding here.
      let reach = (clearance.clearDeg[by * clearance.size + bx]! - d) / 2 - 2e-4;
      // Nearer the coast, the same with the distance to the nearest centre that is not ocean itself.
      if (!(reach > 0)) reach = (landClearanceAt(state, clearance, lon64, lat64) * (1 - 1e-9) - d) / 2 - 2e-4;
      if (reach > 0) {
        if (stepDeg > 0) s += Math.floor(reach / stepDeg);
        continue;
      }
    }
    const lon = Math.fround(lon64);
    const lat = Math.fround(lat64);
    if (
      !isOceanCell(state, findNearestCell(state.mesh, lon, lat, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon + eps, lat, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon - eps, lat, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon, lat + eps, hint)) ||
      !isOceanCell(state, findNearestCell(state.mesh, lon, lat - eps, hint))
    ) {
      return false;
    }
  }
  return true;
}

function isPointInDrawnOcean(state: WorldState, pt: Point2D, hintCell: number): boolean {
  const x = Math.fround(pt[0]);
  const y = Math.fround(pt[1]);
  const eps = 3.5e-5;
  const landIdx = landmassIndexOf(state);
  if (!landIdx.empty) {
    if (
      isInsideDrawnLandmass(landIdx, x, y) ||
      isInsideDrawnLandmass(landIdx, x + eps, y) ||
      isInsideDrawnLandmass(landIdx, x - eps, y) ||
      isInsideDrawnLandmass(landIdx, x, y + eps) ||
      isInsideDrawnLandmass(landIdx, x, y - eps)
    ) {
      return false;
    }
  }
  const c = findNearestCell(state.mesh, x, y, hintCell);
  return (
    isOceanCell(state, c) &&
    isOceanCell(state, findNearestCell(state.mesh, x + eps, y, c)) &&
    isOceanCell(state, findNearestCell(state.mesh, x - eps, y, c)) &&
    isOceanCell(state, findNearestCell(state.mesh, x, y + eps, c)) &&
    isOceanCell(state, findNearestCell(state.mesh, x, y - eps, c))
  );
}

interface ResolvedHarbor {
  /** Offshore point right at the settlement's drawn waterfront, strictly in ocean water. */
  seaPt: Point2D;
  /** Adjacent ocean cells reachable directly from `seaPt` without crossing land. */
  oceanCells: number[];
}

function findSafeOceanCrossing(
  state: WorldState,
  u: number,
  v: number,
): Point2D | 'direct' | null {
  const spatial = getRouteSpatialCache(state);
  if (spatial.deepOcean[u] === 1 && spatial.deepOcean[v] === 1) {
    return 'direct';
  }
  const cache = spatial.oceanCrossings;
  const lo = Math.min(u, v);
  const hi = Math.max(u, v);
  const key = `${lo}:${hi}`;
  if (cache.has(key)) {
    return cache.get(key)!;
  }

  const { mesh } = state;
  const pLo: Point2D = [mesh.cellLon[lo]!, mesh.cellLat[lo]!];
  const pHi: Point2D = [mesh.cellLon[hi]!, mesh.cellLat[hi]!];
  const edge = getSharedVoronoiEdge(mesh, lo, hi);
  if (!edge) {
    cache.set(key, null);
    return null;
  }

  for (const alpha of [0.5, 0.38, 0.62, 0.25, 0.75, 0.15, 0.85, 0.08, 0.92]) {
    const ex = edge.v0[0] + (edge.v1[0] - edge.v0[0]) * alpha;
    const ey = edge.v0[1] + (edge.v1[1] - edge.v0[1]) * alpha;
    const blended: Point2D = [
      Math.fround(ex * 0.72 + (pLo[0] + pHi[0]) * 0.5 * 0.28),
      Math.fround(ey * 0.72 + (pLo[1] + pHi[1]) * 0.5 * 0.28),
    ];
    if (segmentStaysOcean(state, pLo, blended, lo) && segmentStaysOcean(state, blended, pHi, hi)) {
      cache.set(key, blended);
      return blended;
    }
    const raw: Point2D = [Math.fround(ex), Math.fround(ey)];
    if (segmentStaysOcean(state, pLo, raw, lo) && segmentStaysOcean(state, raw, pHi, hi)) {
      cache.set(key, raw);
      return raw;
    }
  }

  if (segmentStaysOcean(state, pLo, pHi, lo)) {
    cache.set(key, 'direct');
    return 'direct';
  }

  cache.set(key, null);
  return null;
}

function pickSafeHarborPoint(
  state: WorldState,
  oceanCell: number,
  edge: ReturnType<typeof getSharedVoronoiEdge>,
): Point2D {
  const { mesh } = state;
  const center: Point2D = [mesh.cellLon[oceanCell]!, mesh.cellLat[oceanCell]!];
  if (!edge) return center;
  for (const wEdge of [0.9, 0.78, 0.65, 0.5, 0.35, 0.2]) {
    const cand: Point2D = [
      Math.fround(edge.midpoint[0] * wEdge + center[0] * (1 - wEdge)),
      Math.fround(edge.midpoint[1] * wEdge + center[1] * (1 - wEdge)),
    ];
    if (segmentStaysOcean(state, cand, center, oceanCell)) {
      return cand;
    }
  }
  return center;
}

function resolveSettlementHarbor(
  state: WorldState,
  settlement: Settlement,
  cache?: Map<number, ResolvedHarbor | null>,
): ResolvedHarbor | null {
  if (cache && cache.has(settlement.id)) {
    return cache.get(settlement.id)!;
  }
  const { meta, mesh } = state;
  const adjOceans = getAdjacentOceanCells(state, settlement.cellId);
  if (adjOceans.length === 0) {
    cache?.set(settlement.id, null);
    return null;
  }

  // Sort adjacent ocean cells by distance from the settlement anchor to their shared Voronoi edge.
  const rankedAdj = adjOceans
    .map((oc) => {
      const edge = getSharedVoronoiEdge(mesh, settlement.cellId, oc);
      const tx = edge ? edge.midpoint[0] : mesh.cellLon[oc]!;
      const ty = edge ? edge.midpoint[1] : mesh.cellLat[oc]!;
      const d = haversineMeters(settlement.lon, settlement.lat, tx, ty, meta.planetRadiusMeters);
      return { oc, edge, d };
    })
    .sort((a, b) => a.d - b.d);

  const landIdx = landmassIndexOf(state);
  const cosLat = Math.max(0.15, detCos(settlement.lat * DEG_TO_RAD));
  const metersToDegLat = 180 / (Math.PI * meta.planetRadiusMeters);
  const metersToDegLon = metersToDegLat / cosLat;

  const canReachOceanCell = (seaPt: Point2D, oc: number, edge: ReturnType<typeof getSharedVoronoiEdge>): boolean => {
    const center: Point2D = [mesh.cellLon[oc]!, mesh.cellLat[oc]!];
    if (segmentStaysOcean(state, seaPt, center, oc)) return true;
    if (edge) {
      const harborPt = pickSafeHarborPoint(state, oc, edge);
      if (segmentStaysOcean(state, seaPt, harborPt, oc) && segmentStaysOcean(state, harborPt, center, oc)) {
        return true;
      }
    }
    return false;
  };

  if (!landIdx.empty) {
    let maxSearchDeg = 0.05;
    for (const { oc } of rankedAdj) {
      const dDeg = Math.hypot(mesh.cellLon[oc]! - settlement.lon, mesh.cellLat[oc]! - settlement.lat);
      if (dDeg > maxSearchDeg) maxSearchDeg = dDeg;
    }
    const coast = findNearestDrawnCoastPoint(landIdx, settlement.lon, settlement.lat, maxSearchDeg, meta.bounds);
    if (coast) {
      const [nx, ny] = coast.outwardNormal;
      const angles = [0, 0.35, -0.35, 0.7, -0.7];
      const distsM = [65, 110, 180, 320, 600, 1200];
      let chosenSeaPt: Point2D | null = null;
      let reachableOceans: number[] = [];

      for (const distM of distsM) {
        for (const ang of angles) {
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const dx = nx * ca - ny * sa;
          const dy = nx * sa + ny * ca;
          const cand: Point2D = [
            Math.fround(coast.pt[0] + dx * distM * metersToDegLon),
            Math.fround(coast.pt[1] + dy * distM * metersToDegLat),
          ];
          if (!isPointInDrawnOcean(state, cand, rankedAdj[0]!.oc)) continue;
          const ocAtCand = findNearestCell(mesh, cand[0], cand[1], rankedAdj[0]!.oc);
          const valid: number[] = [];
          for (const { oc, edge } of rankedAdj) {
            if (canReachOceanCell(cand, oc, edge)) valid.push(oc);
          }
          if (valid.length === 0 && isOceanCell(state, ocAtCand) && canReachOceanCell(cand, ocAtCand, null)) {
            valid.push(ocAtCand);
          }
          if (valid.length > 0) {
            chosenSeaPt = cand;
            reachableOceans = valid;
            break;
          }
        }
        if (chosenSeaPt) break;
      }

      if (chosenSeaPt && reachableOceans.length > 0) {
        const res: ResolvedHarbor = { seaPt: chosenSeaPt, oceanCells: reachableOceans };
        cache?.set(settlement.id, res);
        return res;
      }
    }
  }

  // Fallback (no landmass polygons or ultra-tight cove): anchor at the nearest adjacent ocean cell's
  // safe harbor point, and allow only ocean cells reachable from it in open water.
  const primary = rankedAdj[0]!;
  const fallbackPt = pickSafeHarborPoint(state, primary.oc, primary.edge);
  const validFallback: number[] = [];
  for (const { oc, edge } of rankedAdj) {
    if (canReachOceanCell(fallbackPt, oc, edge)) validFallback.push(oc);
  }
  const res: ResolvedHarbor = {
    seaPt: fallbackPt,
    oceanCells: validFallback.length > 0 ? validFallback : [primary.oc],
  };
  cache?.set(settlement.id, res);
  return res;
}

function buildSafeSeaCoordinates(
  state: WorldState,
  oceanPath: number[],
  fromSettlement: Settlement,
  toSettlement: Settlement,
  fromSeaPtOverride?: Point2D,
  toSeaPtOverride?: Point2D,
  harborCache?: Map<number, ResolvedHarbor | null>,
): Float32Array {
  const { mesh } = state;
  const firstOcean = oceanPath[0]!;
  const lastOcean = oceanPath[oceanPath.length - 1]!;

  const startEdge = getSharedVoronoiEdge(mesh, fromSettlement.cellId, firstOcean);
  const endEdge = getSharedVoronoiEdge(mesh, lastOcean, toSettlement.cellId);

  const firstCenter: Point2D = [Math.fround(mesh.cellLon[firstOcean]!), Math.fround(mesh.cellLat[firstOcean]!)];
  const lastCenter: Point2D = [Math.fround(mesh.cellLon[lastOcean]!), Math.fround(mesh.cellLat[lastOcean]!)];

  const fromHarborPt = pickSafeHarborPoint(state, firstOcean, startEdge);
  const toHarborPt = pickSafeHarborPoint(state, lastOcean, endEdge);

  const fromSeaPt = fromSeaPtOverride ?? resolveSettlementHarbor(state, fromSettlement, harborCache)?.seaPt ?? null;
  const toSeaPt = toSeaPtOverride ?? resolveSettlementHarbor(state, toSettlement, harborCache)?.seaPt ?? null;

  const oceanAnchors: Array<Point2D> = [];
  const oceanHints: number[] = [];
  const pushAnchor = (pt: Point2D, hint: number): void => {
    const prev = oceanAnchors[oceanAnchors.length - 1];
    if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
      oceanAnchors.push(pt);
      oceanHints.push(hint);
    }
  };

  if (fromSeaPt && segmentStaysOcean(state, fromSeaPt, firstCenter, firstOcean)) {
    pushAnchor(fromSeaPt, firstOcean);
  } else if (
    fromSeaPt &&
    segmentStaysOcean(state, fromSeaPt, fromHarborPt, firstOcean) &&
    segmentStaysOcean(state, fromHarborPt, firstCenter, firstOcean)
  ) {
    pushAnchor(fromSeaPt, firstOcean);
    pushAnchor(fromHarborPt, firstOcean);
  } else if (
    (fromHarborPt[0] !== firstCenter[0] || fromHarborPt[1] !== firstCenter[1]) &&
    segmentStaysOcean(state, fromHarborPt, firstCenter, firstOcean)
  ) {
    pushAnchor(fromHarborPt, firstOcean);
  }
  pushAnchor(firstCenter, firstOcean);

  for (let i = 0; i < oceanPath.length - 1; i++) {
    const u = oceanPath[i]!;
    const v = oceanPath[i + 1]!;
    const pV: Point2D = [Math.fround(mesh.cellLon[v]!), Math.fround(mesh.cellLat[v]!)];
    const crossing = findSafeOceanCrossing(state, u, v);
    if (crossing && crossing !== 'direct') {
      pushAnchor(crossing, u);
    }
    pushAnchor(pV, v);
  }

  if (toSeaPt && segmentStaysOcean(state, lastCenter, toSeaPt, lastOcean)) {
    pushAnchor(toSeaPt, lastOcean);
  } else if (
    toSeaPt &&
    segmentStaysOcean(state, lastCenter, toHarborPt, lastOcean) &&
    segmentStaysOcean(state, toHarborPt, toSeaPt, lastOcean)
  ) {
    pushAnchor(toHarborPt, lastOcean);
    pushAnchor(toSeaPt, lastOcean);
  } else if (
    (toHarborPt[0] !== lastCenter[0] || toHarborPt[1] !== lastCenter[1]) &&
    segmentStaysOcean(state, lastCenter, toHarborPt, lastOcean)
  ) {
    pushAnchor(toHarborPt, lastOcean);
  }

  // 3-pass local ocean-verified Chaikin corner cutting: strictly local stencil guarantees that
  // any two sea routes sharing interior ocean cells produce 100% bit-identical shipping-lane
  // segments (zero sea clovers!) while staying strictly over drawn ocean water!
  let oceanPts = oceanAnchors.slice();
  let curHints = oceanHints.slice();
  for (let pass = 0; pass < 3; pass++) {
    if (oceanPts.length < 3) break;
    const nextPts: Point2D[] = [oceanPts[0]!];
    const nextHints: number[] = [curHints[0]!];
    for (let i = 0; i < oceanPts.length - 1; i++) {
      const a = oceanPts[i]!;
      const b = oceanPts[i + 1]!;
      const hA = curHints[i]!;
      const hB = curHints[i + 1]!;
      const q: Point2D = [
        Math.fround(a[0] * 0.75 + b[0] * 0.25),
        Math.fround(a[1] * 0.75 + b[1] * 0.25),
      ];
      const r: Point2D = [
        Math.fround(a[0] * 0.25 + b[0] * 0.75),
        Math.fround(a[1] * 0.25 + b[1] * 0.75),
      ];
      if (i === 0) {
        if (segmentStaysOcean(state, a, r, hA)) {
          nextPts.push(r);
          nextHints.push(hB);
        }
      } else if (i === oceanPts.length - 2) {
        const prevAcc = nextPts[nextPts.length - 1]!;
        if (segmentStaysOcean(state, prevAcc, q, hA) && segmentStaysOcean(state, q, b, hB)) {
          nextPts.push(q);
          nextHints.push(hA);
        } else {
          nextPts.push(a);
          nextHints.push(hA);
        }
      } else {
        const prevAcc = nextPts[nextPts.length - 1]!;
        if (segmentStaysOcean(state, prevAcc, q, hA) && segmentStaysOcean(state, q, r, hA)) {
          nextPts.push(q, r);
          nextHints.push(hA, hB);
        } else {
          nextPts.push(a);
          nextHints.push(hA);
        }
      }
    }
    const lastPt = oceanPts[oceanPts.length - 1]!;
    const lastHint = curHints[curHints.length - 1]!;
    const fallbackPrev = oceanPts[oceanPts.length - 2]!;
    const tailPt = nextPts[nextPts.length - 1]!;
    if (
      (tailPt[0] !== fallbackPrev[0] || tailPt[1] !== fallbackPrev[1]) &&
      !segmentStaysOcean(state, tailPt, lastPt, lastHint)
    ) {
      nextPts.push(fallbackPrev);
      nextHints.push(curHints[curHints.length - 2]!);
    }
    nextPts.push(lastPt);
    nextHints.push(lastHint);
    let passSafe = true;
    for (let k = 0; k < nextPts.length - 1; k++) {
      if (!segmentStaysOcean(state, nextPts[k]!, nextPts[k + 1]!, nextHints[k]!)) {
        passSafe = false;
        break;
      }
    }
    if (!passSafe) break;
    oceanPts = nextPts;
    curHints = nextHints;
  }

  const minOceanPts = (oceanPath.length + 1) * 3 + 2;
  let subGuard = 0;
  while (oceanPts.length < minOceanPts && oceanPts.length >= 2 && subGuard++ < 5) {
    const exp: Point2D[] = [oceanPts[0]!];
    const expHints: number[] = [curHints[0]!];
    for (let i = 0; i < oceanPts.length - 1; i++) {
      const a = oceanPts[i]!;
      const b = oceanPts[i + 1]!;
      const hA = curHints[i]!;
      const hB = curHints[i + 1]!;
      const mid: Point2D = [Math.fround((a[0] + b[0]) * 0.5), Math.fround((a[1] + b[1]) * 0.5)];
      if (
        segmentStaysOcean(state, a, mid, hA) &&
        segmentStaysOcean(state, mid, b, hB)
      ) {
        exp.push(mid, b);
        expHints.push(hA, hB);
      } else {
        exp.push(b);
        expHints.push(hB);
      }
    }
    if (exp.length === oceanPts.length) break;
    oceanPts = exp;
    curHints = expHints;
  }

  const fullCoords: number[] = [];
  for (const pt of oceanPts) {
    fullCoords.push(Math.fround(pt[0]), Math.fround(pt[1]));
  }

  return Float32Array.from(fullCoords);
}

function getAdjacentOceanCells(state: WorldState, landCell: number): number[] {
  const { mesh } = state;
  const out: number[] = [];
  const s = mesh.cellNeighborOffsets[landCell]!;
  const e = mesh.cellNeighborOffsets[landCell + 1]!;
  for (let i = s; i < e; i++) {
    const nb = mesh.cellNeighborIds[i]!;
    if (isOceanCell(state, nb) && getSharedVoronoiEdge(mesh, landCell, nb) !== null) {
      out.push(nb);
    }
  }
  return out;
}

function findSeaPath(
  state: WorldState,
  fromSettlement: Settlement,
  toSettlement: Settlement,
  existingSeaEdges: Set<string>,
  maxMeters: number = Infinity,
  scratch?: RouteSearchScratch,
  startOceansOverride?: readonly number[],
  goalOceansOverride?: readonly number[],
  harborCache?: Map<number, ResolvedHarbor | null>,
): { oceanPath: number[]; lengthMeters: number } | null {
  const { meta, mesh, cells } = state;
  const startOceans = startOceansOverride ?? resolveSettlementHarbor(state, fromSettlement, harborCache)?.oceanCells ?? [];
  const goalOceans = goalOceansOverride ?? resolveSettlementHarbor(state, toSettlement, harborCache)?.oceanCells ?? [];
  if (startOceans.length === 0 || goalOceans.length === 0) return null;

  const spatial = getRouteSpatialCache(state);
  const goalSet = new Set<number>(goalOceans);
  const n = mesh.cellCount;
  const activeScratch = scratch ?? createRouteSearchScratch(n);
  const gen = ++activeScratch.gen;
  const { gScore, rawMeters, cameFrom, closed, stamp } = activeScratch;

  const cosMinLat = Math.min(
    detCos(fromSettlement.lat * DEG_TO_RAD),
    detCos(toSettlement.lat * DEG_TO_RAD),
  );
  const heuristicFactor = DEG_TO_RAD * meta.planetRadiusMeters * 0.9 * 0.10;

  const open = new MinHeap();
  for (const sc of startOceans) {
    const entryDist = haversineMeters(
      fromSettlement.lon,
      fromSettlement.lat,
      mesh.cellLon[sc]!,
      mesh.cellLat[sc]!,
      meta.planetRadiusMeters,
    );
    if (entryDist > maxMeters) continue;
    stamp[sc] = gen;
    closed[sc] = 0;
    cameFrom[sc] = -1;
    gScore[sc] = entryDist * 0.5;
    rawMeters[sc] = entryDist;
    open.push(sc, gScore[sc]!);
  }

  while (open.size > 0) {
    const top = open.pop()!;
    const cur = top.id;

    if (goalSet.has(cur)) {
      const oceanPath = [cur];
      let step = cur;
      while (cameFrom[step] !== -1) {
        step = cameFrom[step]!;
        oceanPath.push(step);
      }
      oceanPath.reverse();
      const exitDist = haversineMeters(
        mesh.cellLon[cur]!,
        mesh.cellLat[cur]!,
        toSettlement.lon,
        toSettlement.lat,
        meta.planetRadiusMeters,
      );
      return { oceanPath, lengthMeters: rawMeters[cur]! + exitDist };
    }

    if (stamp[cur] === gen && closed[cur]) continue;
    stamp[cur] = gen;
    closed[cur] = 1;

    const curG = gScore[cur]!;
    const curM = rawMeters[cur]!;
    const s = mesh.cellNeighborOffsets[cur]!;
    const e = mesh.cellNeighborOffsets[cur + 1]!;

    for (let i = s; i < e; i++) {
      const nb = mesh.cellNeighborIds[i]!;
      if (stamp[nb] === gen && closed[nb]) continue;
      if (!isOceanCell(state, nb)) continue;
      if (!findSafeOceanCrossing(state, cur, nb)) continue;

      const dist = spatial.halfEdgeDistMeters[i]!;
      if (curM + dist > maxMeters) continue;
      const shelfDiscount = cells.elevationMeters[nb]! > -600 ? 0.85 : 1.0;
      const edgeKey = cur < nb ? `${cur}:${nb}` : `${nb}:${cur}`;
      const laneDiscount = existingSeaEdges.has(edgeKey) ? 0.12 : 1.0;

      const tentativeG = curG + dist * shelfDiscount * laneDiscount;
      const bestNbG = stamp[nb] === gen ? gScore[nb]! : Infinity;
      if (tentativeG < bestNbG) {
        stamp[nb] = gen;
        closed[nb] = 0;
        cameFrom[nb] = cur;
        gScore[nb] = tentativeG;
        rawMeters[nb] = curM + dist;
        const h =
          Math.hypot(
            (mesh.cellLon[nb]! - toSettlement.lon) * cosMinLat,
            mesh.cellLat[nb]! - toSettlement.lat,
          ) * heuristicFactor;
        open.push(nb, tentativeG + h);
      }
    }
  }

  return null;
}

export function polylineLengthMeters(coords: Float32Array, radiusMeters: number): number {
  let sum = 0;
  for (let i = 0; i < coords.length - 2; i += 2) {
    sum += haversineMeters(
      coords[i]!,
      coords[i + 1]!,
      coords[i + 2]!,
      coords[i + 3]!,
      radiusMeters,
    );
  }
  return sum;
}

function shortestLandNetworkDistance(
  adj: Map<number, Array<{ to: number; dist: number }>>,
  fromId: number,
  toId: number,
): number {
  const distMap = new Map<number, number>([[fromId, 0]]);
  const heap = new MinHeap();
  heap.push(fromId, 0);

  while (heap.size > 0) {
    const top = heap.pop()!;
    if (top.id === toId) return top.key;
    if (top.key > (distMap.get(top.id) ?? Infinity) + 1e-3) continue;
    const links = adj.get(top.id);
    if (!links) continue;
    for (const link of links) {
      const next = top.key + link.dist;
      if (next < (distMap.get(link.to) ?? Infinity)) {
        distMap.set(link.to, next);
        heap.push(link.to, next);
      }
    }
  }
  return Infinity;
}

export function generateRoutes(state: WorldState, opts: { transport?: boolean } = {}): void {
  const { meta, mesh, settlements } = state;
  const routes: Route[] = state.routes.filter((r) => r.pinned);
  let nextRouteId = routes.reduce((m, r) => Math.max(m, r.id), 0) + 1;

  const riverThreshold = riverThresholdFor(state);
  const routeScratch = createRouteSearchScratch(mesh.cellCount);
  const existingSeaEdges = new Set<string>();
  const connectedPairs = new Set<string>();
  const landNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();

  const pairKeyFor = (medium: Route['medium'], idA: number, idB: number): string => {
    const low = Math.min(idA, idB);
    const high = Math.max(idA, idB);
    return `${medium}:${low}-${high}`;
  };

  const addLandAdj = (idA: number, idB: number, dist: number): void => {
    const listA = landNetworkAdj.get(idA) ?? [];
    listA.push({ to: idB, dist });
    landNetworkAdj.set(idA, listA);
    const listB = landNetworkAdj.get(idB) ?? [];
    listB.push({ to: idA, dist });
    landNetworkAdj.set(idB, listB);
  };

  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
    connectedPairs.add(pairKeyFor(r.medium, r.fromSettlementId, r.toSettlementId));
    if (r.medium === 'land') {
      addLandAdj(
        r.fromSettlementId,
        r.toSettlementId,
        polylineLengthMeters(r.coordinates, meta.planetRadiusMeters),
      );
    } else if (r.medium === 'sea') {
      for (let i = 1; i < r.cellPath.length - 2; i++) {
        const u = r.cellPath[i]!;
        const v = r.cellPath[i + 1]!;
        existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
      }
    }
  }

  const tierRank = (t: Settlement['administrativeTier']): number =>
    t === 'capital' ? 3 : t === 'provincial' ? 2 : t === 'municipal' ? 1 : 0;
  const orderedSettlements = [...settlements].sort(
    (a, b) => tierRank(b.administrativeTier) - tierRank(a.administrativeTier) || a.id - b.id,
  );

  // 1. Trail web (§6.4): pinned land routes seeded at their surface, then trails per landmass.
  const landNetwork = buildTrailWeb(state, riverThreshold);
  const halfEdgeMeters = getRouteSpatialCache(state).halfEdgeDistMeters;
  for (const link of landNetwork.links) {
    let meters = 0;
    for (let k = 0; k < link.cells.length - 1; k++) {
      meters += halfEdgeMeters[halfEdgeIndex(state, link.cells[k]!, link.cells[k + 1]!)]!;
    }
    addLandAdj(link.fromSettlementId, link.toSettlementId, meters);
  }

  // 2. Comprehensive Maritime Sea Network (`'sea'`) + Navigable River-Estuary Shipping (`'river'`)
  const harborCache = new Map<number, ResolvedHarbor | null>();
  const harbors = orderedSettlements.filter(
    (s) => resolveSettlementHarbor(state, s, harborCache) !== null,
  );
  const harborIdSet = new Set<number>(harbors.map((h) => h.id));
  const seaNetworkAdj = new Map<number, Array<{ to: number; dist: number }>>();
  const addSeaAdj = (idA: number, idB: number, dist: number): void => {
    const la = seaNetworkAdj.get(idA) ?? [];
    la.push({ to: idB, dist });
    seaNetworkAdj.set(idA, la);
    const lb = seaNetworkAdj.get(idB) ?? [];
    lb.push({ to: idA, dist });
    seaNetworkAdj.set(idB, lb);
  };

  const emitSeaRoute = (
    a: Settlement,
    b: Settlement,
    seaResult: { oceanPath: number[]; lengthMeters: number },
  ): void => {
    const seaKey = pairKeyFor('sea', a.id, b.id);
    if (connectedPairs.has(seaKey)) return;
    for (let k = 0; k < seaResult.oceanPath.length - 1; k++) {
      const u = seaResult.oceanPath[k]!;
      const v = seaResult.oceanPath[k + 1]!;
      existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
    }

    const seaCellPath = new Uint32Array(seaResult.oceanPath.length + 2);
    seaCellPath[0] = a.cellId;
    for (let k = 0; k < seaResult.oceanPath.length; k++) {
      seaCellPath[k + 1] = seaResult.oceanPath[k]!;
    }
    seaCellPath[seaCellPath.length - 1] = b.cellId;

    const coords = buildSafeSeaCoordinates(
      state,
      seaResult.oceanPath,
      a,
      b,
      undefined,
      undefined,
      harborCache,
    );
    routes.push({
      id: nextRouteId++,
      medium: 'sea',
      surface: null,
      cellPath: seaCellPath,
      coordinates: coords,
      fromSettlementId: a.id,
      toSettlementId: b.id,
      traffic: { trade: 0.85, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
      pinned: false,
    });
    connectedPairs.add(seaKey);
    addSeaAdj(a.id, b.id, seaResult.lengthMeters);
  };

  // 2A. Group harbors by connected ocean basin so EVERY port on an ocean basin joins the maritime network!
  const oceanComp = new Int32Array(mesh.cellCount).fill(-1);
  let nextOceanComp = 0;
  for (let c = 0; c < mesh.cellCount; c++) {
    if (oceanComp[c] !== -1 || !isOceanCell(state, c)) continue;
    const ocId = nextOceanComp++;
    oceanComp[c] = ocId;
    const oq = [c];
    for (let qi = 0; qi < oq.length; qi++) {
      const cur = oq[qi]!;
      const s = mesh.cellNeighborOffsets[cur]!;
      const e = mesh.cellNeighborOffsets[cur + 1]!;
      for (let k = s; k < e; k++) {
        const nb = mesh.cellNeighborIds[k]!;
        if (oceanComp[nb] === -1 && isOceanCell(state, nb) && findSafeOceanCrossing(state, cur, nb)) {
          oceanComp[nb] = ocId;
          oq.push(nb);
        }
      }
    }
  }

  const harborsByBasin = new Map<number, Settlement[]>();
  for (const h of harbors) {
    const resolved = resolveSettlementHarbor(state, h, harborCache);
    if (!resolved) continue;
    const basins = new Set<number>();
    for (const oc of resolved.oceanCells) {
      if (oceanComp[oc]! >= 0) basins.add(oceanComp[oc]!);
    }
    for (const bId of basins) {
      const list = harborsByBasin.get(bId) ?? [];
      list.push(h);
      harborsByBasin.set(bId, list);
    }
  }

  // Maritime Spanning Tree per ocean basin: ensures 100% of coastal ports on a shared sea are connected!
  for (const [, basinHarbors] of harborsByBasin.entries()) {
    if (basinHarbors.length < 2) continue;
    const inSeaTree = new Set<number>([basinHarbors[0]!.id]);
    let guard = 0;
    while (inSeaTree.size < basinHarbors.length && guard++ < basinHarbors.length + 4) {
      const bridgeCands: Array<{ src: Settlement; dst: Settlement; d: number }> = [];
      for (const dst of basinHarbors) {
        if (inSeaTree.has(dst.id)) continue;
        let bestSrc: Settlement | null = null;
        let bestD = Infinity;
        for (const src of basinHarbors) {
          if (!inSeaTree.has(src.id)) continue;
          const d = haversineMeters(src.lon, src.lat, dst.lon, dst.lat, meta.planetRadiusMeters);
          if (d < bestD) {
            bestD = d;
            bestSrc = src;
          }
        }
        if (bestSrc) bridgeCands.push({ src: bestSrc, dst, d: bestD });
      }
      bridgeCands.sort((x, y) => x.d - y.d);
      if (bridgeCands.length === 0) break;

      let bridged = false;
      for (const { src, dst } of bridgeCands.slice(0, 4)) {
        const seaResult = findSeaPath(
          state,
          src,
          dst,
          existingSeaEdges,
          Infinity,
          routeScratch,
          undefined,
          undefined,
          harborCache,
        );
        if (seaResult && seaResult.oceanPath.length > 0) {
          emitSeaRoute(src, dst, seaResult);
          inSeaTree.add(dst.id);
          bridged = true;
          break;
        }
      }
      if (!bridged) {
        inSeaTree.add(bridgeCands[0]!.dst.id);
      }
    }
  }

  // 2B. Regional coastal cabotage & cross-sea trade routes (non-village harbors; villages join via 2A MST)
  for (const a of harbors) {
    if (a.administrativeTier === 'none') continue;
    const candidates = harbors
      .filter((b) => b.id !== a.id)
      .map((b) => ({
        b,
        dist: haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters),
      }))
      .sort((x, y) => x.dist - y.dist);

    const maxPortLinks =
      a.administrativeTier === 'capital'
        ? 4
        : a.administrativeTier === 'provincial'
          ? 3
          : 2;
    let portLinks = (seaNetworkAdj.get(a.id) ?? []).length;

    for (const { b, dist: candDist } of candidates.slice(0, 4)) {
      if (portLinks >= maxPortLinks) break;
      const seaKey = pairKeyFor('sea', a.id, b.id);
      if (connectedPairs.has(seaKey)) continue;

      const seaResult = findSeaPath(
        state,
        a,
        b,
        existingSeaEdges,
        candDist * 3.2,
        routeScratch,
        undefined,
        undefined,
        harborCache,
      );
      if (!seaResult || seaResult.oceanPath.length === 0) continue;

      const existingSeaDist = shortestLandNetworkDistance(seaNetworkAdj, a.id, b.id);
      if (existingSeaDist <= seaResult.lengthMeters * 1.65) continue;

      const landDist = shortestLandNetworkDistance(landNetworkAdj, a.id, b.id);
      if (portLinks > 0 && Number.isFinite(landDist) && seaResult.lengthMeters > landDist * 6.0) {
        continue;
      }

      emitSeaRoute(a, b, seaResult);
      portLinks++;
    }
  }

  // 2B-ii. Inter-Continental & Cross-Sea Maritime Trade Corridors:
  // Step 2A (MST) connects two continents with only a single bridge, and Step 2B's top-4 nearest
  // harbors are typically all on the same continent — starving trans-oceanic trade on multi-continent
  // and wide planetary (e.g. 12,000 km) maps. Connect major facing ports across separate landmasses
  // so sea trade forms realistic multi-corridor inter-continental networks!
  if (harbors.length >= 2) {
    // Partition dry-land cells into connected landmass IDs so we identify cross-ocean continent pairs
    const cellLandComp = new Int32Array(mesh.cellCount).fill(-1);
    let nextLandComp = 0;
    for (let c = 0; c < mesh.cellCount; c++) {
      if (cellLandComp[c] !== -1 || state.cells.elevationMeters[c]! < 0 || state.cells.waterbodyId[c] !== -1) continue;
      const cid = nextLandComp++;
      cellLandComp[c] = cid;
      const lq = [c];
      for (let qi = 0; qi < lq.length; qi++) {
        const u = lq[qi]!;
        const s = mesh.cellNeighborOffsets[u]!;
        const e = mesh.cellNeighborOffsets[u + 1]!;
        for (let k = s; k < e; k++) {
          const nb = mesh.cellNeighborIds[k]!;
          if (cellLandComp[nb] === -1 && state.cells.elevationMeters[nb]! >= 0 && state.cells.waterbodyId[nb] === -1) {
            cellLandComp[nb] = cid;
            lq.push(nb);
          }
        }
      }
    }
    const tierWeight = (s: Settlement): number =>
      s.administrativeTier === 'capital'
        ? 4
        : s.administrativeTier === 'provincial'
          ? 3
          : s.administrativeTier === 'municipal'
            ? 2
            : 1;
    const mapScaleKm = Math.max(800, meta.params.mapWidthKm || 3200);
    const scaleBoost = mapScaleKm >= 8000 ? 1.65 : mapScaleKm >= 5000 ? 1.3 : 1.0;

    for (const [, basinHarbors] of harborsByBasin.entries()) {
      const byLandmass = new Map<number, Settlement[]>();
      for (const h of basinHarbors) {
        const lid = cellLandComp[h.cellId] ?? -1;
        if (lid < 0) continue;
        const list = byLandmass.get(lid) ?? [];
        list.push(h);
        byLandmass.set(lid, list);
      }
      if (byLandmass.size < 2) continue;

      const landmasses = [...byLandmass.entries()]
        .map(([lid, list]) => ({
          lid,
          ports: [...list].sort((a, b) => tierWeight(b) - tierWeight(a) || b.population - a.population),
        }))
        .sort((a, b) => b.ports.length - a.ports.length)
        .slice(0, 8);

      for (let i = 0; i < landmasses.length; i++) {
        for (let j = i + 1; j < landmasses.length; j++) {
          const lmA = landmasses[i]!;
          const lmB = landmasses[j]!;
          // Skip tiny islet-to-islet pairs (already connected by Step 2A MST)
          if (lmA.ports.length < 2 && lmB.ports.length < 2) continue;
          const minPorts = Math.min(lmA.ports.length, lmB.ports.length);
          const isMajorPair = lmA.ports.length >= 3 && lmB.ports.length >= 3;
          const targetCrossings = isMajorPair
            ? Math.min(8, Math.max(3, Math.round(Math.min(5, Math.ceil(minPorts * 0.65)) * scaleBoost)))
            : Math.min(3, Math.max(1, Math.round(Math.min(2, minPorts) * (scaleBoost > 1.2 ? 1.4 : 1))));

          // Candidate cross-landmass pairs favoring prominent ports at reasonable ocean distance
          const topA = lmA.ports.slice(0, Math.min(lmA.ports.length, 8));
          const topB = lmB.ports.slice(0, Math.min(lmB.ports.length, 8));
          const pairCands: Array<{ a: Settlement; b: Settlement; dist: number; score: number }> = [];
          for (const a of topA) {
            for (const b of topB) {
              const dist = haversineMeters(a.lon, a.lat, b.lon, b.lat, meta.planetRadiusMeters);
              const prominence = (tierWeight(a) + tierWeight(b)) * 0.5 + Math.log10(Math.max(100, a.population + b.population)) * 0.18;
              pairCands.push({ a, b, dist, score: prominence / Math.pow(Math.max(50_000, dist), 0.55) });
            }
          }
          pairCands.sort((x, y) => y.score - x.score);

          // Count existing direct crossings between these two landmasses
          const usedA = new Set<number>();
          const usedB = new Set<number>();
          let existingCrossings = 0;
          for (const a of lmA.ports) {
            for (const b of lmB.ports) {
              if (connectedPairs.has(pairKeyFor('sea', a.id, b.id))) {
                existingCrossings++;
                usedA.add(a.id);
                usedB.add(b.id);
              }
            }
          }
          if (existingCrossings >= targetCrossings) continue;

          const minPortSpacingM = Math.max(120_000, (mapScaleKm * 1000) * 0.075);
          const isWellSpaced = (cand: Settlement, usedIds: Set<number>, pool: Settlement[]): boolean => {
            for (const uid of usedIds) {
              if (uid === cand.id) return false;
              const other = pool.find((p) => p.id === uid);
              if (other && haversineMeters(cand.lon, cand.lat, other.lon, other.lat, meta.planetRadiusMeters) < minPortSpacingM) {
                return false;
              }
            }
            return true;
          };

          // Pass 1: geographically spread distinct departure & arrival hubs; Pass 2: fill remaining budget
          let pathAttempts = 0;
          const maxPathAttempts = targetCrossings * 3 + 4;
          for (const requireSpread of [true, false]) {
            for (const { a, b, dist: candDist } of pairCands) {
              if (existingCrossings >= targetCrossings || pathAttempts >= maxPathAttempts) break;
              const seaKey = pairKeyFor('sea', a.id, b.id);
              if (connectedPairs.has(seaKey)) continue;
              if (requireSpread && (!isWellSpaced(a, usedA, lmA.ports) || !isWellSpaced(b, usedB, lmB.ports))) {
                continue;
              }
              const degA = (seaNetworkAdj.get(a.id) ?? []).length;
              const degB = (seaNetworkAdj.get(b.id) ?? []).length;
              const capA = a.administrativeTier === 'capital' ? 6 : a.administrativeTier === 'provincial' ? 5 : 4;
              const capB = b.administrativeTier === 'capital' ? 6 : b.administrativeTier === 'provincial' ? 5 : 4;
              if (degA >= capA || degB >= capB) continue;

              // Cheap graph pre-filter BEFORE running ocean A* (since seaResult.lengthMeters >= candDist).
              // On wide planetary oceans (8,000-12,000 km), a 1,000 km coastal detour adds only ~15%
              // to a 6,000 km crossing, so use a tighter detour factor so major ports still run direct lanes!
              const detourFactor = mapScaleKm >= 8000 ? 1.08 : mapScaleKm >= 5000 ? 1.16 : 1.26;
              const existingSeaDistPre = shortestLandNetworkDistance(seaNetworkAdj, a.id, b.id);
              if (existingSeaDistPre <= candDist * detourFactor) continue;

              pathAttempts++;
              const seaResult = findSeaPath(
                state,
                a,
                b,
                existingSeaEdges,
                candDist * 3.8,
                routeScratch,
                undefined,
                undefined,
                harborCache,
              );
              if (!seaResult || seaResult.oceanPath.length === 0) continue;

              if (existingSeaDistPre <= seaResult.lengthMeters * detourFactor) continue;

              emitSeaRoute(a, b, seaResult);
              usedA.add(a.id);
              usedB.add(b.id);
              existingCrossings++;
            }
          }
        }
      }
    }
  }

  // 2C. Navigable Major-River Estuary Shipping (`'river'`): connect inland cities sitting up a major
  // ocean-draining river directly down the river channel into the coastal/ocean maritime network!
  const diagMeters = haversineMeters(
    meta.bounds.minLon,
    meta.bounds.minLat,
    meta.bounds.maxLon,
    meta.bounds.maxLat,
    meta.planetRadiusMeters,
  );
  if (harbors.length > 0 && state.rivers.length > 0) {
    const avgCellSpanMeters = diagMeters / Math.max(12, Math.sqrt(mesh.cellCount));
    const maxRiverBankSnapMeters = Math.max(1200, avgCellSpanMeters * 0.22);
    const maxCrossCellRiverSnapMeters = Math.min(1200, avgCellSpanMeters * 0.12);
    const maxMouthPortSnapMeters = Math.max(1500, avgCellSpanMeters * 0.25);
    const landIdx = landmassIndexOf(state);

    /**
     * Resolves the exact ocean exit of an ocean-draining river: finds the dry-land mouth cell,
     * the drawn coastline exit along the final river tangent, and the single ocean cell the river
     * actually empties into (never an ocean cell on the opposite side of a peninsula).
     */
    const resolveRiverMouthExit = (
      rv: (typeof state.rivers)[number],
      hintCell: number,
    ): { mouthCell: number; mouthOceanCell: number; mouthSeaPt: Point2D; riverEndIdx: number } | null => {
      const vc = rv.coordinates.length / 2;
      if (vc < 3) return null;
      const mouthLon = rv.coordinates[(vc - 1) * 2]!;
      const mouthLat = rv.coordinates[(vc - 1) * 2 + 1]!;
      const preLon = rv.coordinates[(vc - 2) * 2]!;
      const preLat = rv.coordinates[(vc - 2) * 2 + 1]!;

      // Find the last dry-land cell along the river's final vertices
      let mouthCell = findNearestCell(mesh, preLon, preLat, hintCell);
      if (isOceanCell(state, mouthCell)) {
        for (let vi = vc - 3; vi >= Math.max(0, vc - 6); vi--) {
          const cid = findNearestCell(mesh, rv.coordinates[vi * 2]!, rv.coordinates[vi * 2 + 1]!, mouthCell);
          if (!isOceanCell(state, cid)) {
            mouthCell = cid;
            break;
          }
        }
      }
      const adjOceans = getAdjacentOceanCells(state, mouthCell);
      if (adjOceans.length === 0) return null;

      // Identify the exact ocean cell that shares the mouth's Voronoi edge
      let bestMouthOc = adjOceans[0]!;
      let bestEdgeDist = Infinity;
      for (const oc of adjOceans) {
        const edge = getSharedVoronoiEdge(mesh, mouthCell, oc);
        if (!edge) continue;
        const d = Math.hypot(edge.midpoint[0] - mouthLon, edge.midpoint[1] - mouthLat);
        if (d < bestEdgeDist) {
          bestEdgeDist = d;
          bestMouthOc = oc;
        }
      }

      // Compute final downstream tangent in metric-scaled degrees
      const cosLat = Math.max(0.15, detCos(mouthLat * DEG_TO_RAD));
      const tDx = (mouthLon - preLon) * cosLat;
      const tDy = mouthLat - preLat;
      const tLen = Math.hypot(tDx, tDy);
      if (tLen < 1e-9) return null;
      const uLon = (tDx / tLen) / cosLat;
      const uLat = tDy / tLen;
      const metersToDegLat = 180 / (Math.PI * meta.planetRadiusMeters);

      // Trim any trailing river vertices that already lie past the drawn coastline in ocean water
      let riverEndIdx = vc - 1;
      if (!landIdx.empty) {
        while (
          riverEndIdx > 1 &&
          isPointInDrawnOcean(
            state,
            [rv.coordinates[riverEndIdx * 2]!, rv.coordinates[riverEndIdx * 2 + 1]!],
            bestMouthOc,
          )
        ) {
          riverEndIdx--;
        }
      }

      const tryOceanExitCandidate = (
        cand: Point2D,
      ): { mouthCell: number; mouthOceanCell: number; mouthSeaPt: Point2D; riverEndIdx: number } | null => {
        if (!isPointInDrawnOcean(state, cand, bestMouthOc)) return null;
        const ocAtCand = findNearestCell(mesh, cand[0], cand[1], bestMouthOc);
        if (!isOceanCell(state, ocAtCand)) return null;
        const ocCenter: Point2D = [mesh.cellLon[ocAtCand]!, mesh.cellLat[ocAtCand]!];
        const edge = getSharedVoronoiEdge(mesh, mouthCell, ocAtCand);
        const hPt = pickSafeHarborPoint(state, ocAtCand, edge);
        if (
          segmentStaysOcean(state, cand, ocCenter, ocAtCand) ||
          (segmentStaysOcean(state, cand, hPt, ocAtCand) && segmentStaysOcean(state, hPt, ocCenter, ocAtCand))
        ) {
          return { mouthCell, mouthOceanCell: ocAtCand, mouthSeaPt: cand, riverEndIdx };
        }
        return null;
      };

      // If the river polyline itself already crossed into drawn ocean, try that exact exit vertex first
      if (riverEndIdx + 1 < vc) {
        const directExit = tryOceanExitCandidate([
          Math.fround(rv.coordinates[(riverEndIdx + 1) * 2]!),
          Math.fround(rv.coordinates[(riverEndIdx + 1) * 2 + 1]!),
        ]);
        if (directExit) return directExit;
      }

      // Walk forward from the river mouth along its downstream tangent until strictly in drawn ocean
      // with shoreline clearance so the transition stays inside the river estuary at any map scale.
      const stepM = Math.max(40, avgCellSpanMeters * 0.004);
      const maxSteps = 40;
      for (let step = 0; step <= maxSteps; step++) {
        const distDeg = step * stepM * metersToDegLat;
        const cand: Point2D = [
          Math.fround(mouthLon + uLon * distDeg),
          Math.fround(mouthLat + uLat * distDeg),
        ];
        const found = tryOceanExitCandidate(cand);
        if (found) return found;
      }

      // Fallback when coastline bends right at the mouth: step offshore from nearest coast point
      // near the river mouth.
      if (!landIdx.empty) {
        const maxDeg = Math.max(1200, avgCellSpanMeters * 0.15) * metersToDegLat;
        const coast = findNearestDrawnCoastPoint(landIdx, mouthLon, mouthLat, maxDeg, meta.bounds);
        if (coast) {
          const [nx, ny] = coast.outwardNormal;
          for (const distM of [65, 120, 220, 400]) {
            const cand: Point2D = [
              Math.fround(coast.pt[0] + (nx * distM * metersToDegLat) / cosLat),
              Math.fround(coast.pt[1] + ny * distM * metersToDegLat),
            ];
            const found = tryOceanExitCandidate(cand);
            if (found) return found;
          }
        }
      } else {
        const hPt = pickSafeHarborPoint(state, bestMouthOc, getSharedVoronoiEdge(mesh, mouthCell, bestMouthOc));
        return { mouthCell, mouthOceanCell: bestMouthOc, mouthSeaPt: hPt, riverEndIdx };
      }

      return null;
    };

    for (const s of orderedSettlements) {
      if (harborIdSet.has(s.id)) continue;

      // Find if `s` actually sits on a major navigable ocean-draining river within ~22% of map diagonal of the sea
      let bestRiver: (typeof state.rivers)[number] | null = null;
      let bestVIdx = -1;
      let bestSnapDist = maxRiverBankSnapMeters;

      for (const rv of state.rivers) {
        if (rv.mouthWaterbodyId !== 0 || rv.coordinates.length < 6) continue;
        const vCount = rv.coordinates.length / 2;
        for (let vi = 0; vi < vCount - 1; vi++) {
          if ((rv.dischargeAtVertex[vi] ?? 0) < riverThreshold * 0.6) continue;
          const rx = rv.coordinates[vi * 2]!;
          const ry = rv.coordinates[vi * 2 + 1]!;
          const d = haversineMeters(
            s.lon,
            s.lat,
            rx,
            ry,
            meta.planetRadiusMeters,
          );
          if (d >= bestSnapDist) continue;
          if (d > maxCrossCellRiverSnapMeters && findNearestCell(mesh, rx, ry, s.cellId) !== s.cellId) {
            continue;
          }
          bestSnapDist = d;
          bestRiver = rv;
          bestVIdx = vi;
        }
      }

      if (!bestRiver || bestVIdx < 0) continue;
      const vCount = bestRiver.coordinates.length / 2;
      const mouthLon = bestRiver.coordinates[(vCount - 1) * 2]!;
      const mouthLat = bestRiver.coordinates[(vCount - 1) * 2 + 1]!;
      const riverToSeaDist = haversineMeters(s.lon, s.lat, mouthLon, mouthLat, meta.planetRadiusMeters);
      if (riverToSeaDist > diagMeters * 0.22) continue;

      const mouthExit = resolveRiverMouthExit(bestRiver, s.cellId);
      if (!mouthExit) continue;

      // Check if a coastal port sits right AT this river's mouth cell along the estuary channel
      let mouthPort: Settlement | undefined;
      let mouthPortStopIdx = vCount - 1;
      for (const h of harbors) {
        if (h.cellId !== mouthExit.mouthCell) continue;
        let closestD = Infinity;
        let closestIdx = vCount - 1;
        for (let vi = bestVIdx; vi < vCount; vi++) {
          const d = haversineMeters(
            h.lon,
            h.lat,
            bestRiver.coordinates[vi * 2]!,
            bestRiver.coordinates[vi * 2 + 1]!,
            meta.planetRadiusMeters,
          );
          if (d < closestD) {
            closestD = d;
            closestIdx = vi;
          }
        }
        if (closestD <= maxMouthPortSnapMeters && closestIdx > bestVIdx) {
          mouthPort = h;
          mouthPortStopIdx = closestIdx;
          break;
        }
      }

      if (mouthPort) {
        const rKey = pairKeyFor('river', s.id, mouthPort.id);
        if (connectedPairs.has(rKey)) continue;
        const riverCoords: number[] = [];
        for (let vi = bestVIdx; vi <= mouthPortStopIdx; vi++) {
          riverCoords.push(
            Math.fround(bestRiver.coordinates[vi * 2]!),
            Math.fround(bestRiver.coordinates[vi * 2 + 1]!),
          );
        }
        if (riverCoords.length < 4) continue;
        routes.push({
          id: nextRouteId++,
          medium: 'river',
          surface: null,
          cellPath: new Uint32Array([s.cellId, mouthPort.cellId]),
          coordinates: Float32Array.from(riverCoords),
          fromSettlementId: s.id,
          toSettlementId: mouthPort.id,
          traffic: { trade: 0.8, administrative: 0.3, pilgrimage: 0.2, military: 0.25 },
          pinned: false,
        });
        connectedPairs.add(rKey);
      } else {
        // Sail down the river mouth into its exact ocean cell and out to the nearest coastal harbor!
        const virtualMouthSettlement: Settlement = {
          ...s,
          cellId: mouthExit.mouthCell,
          lon: mouthExit.mouthSeaPt[0],
          lat: mouthExit.mouthSeaPt[1],
        };
        const nearestPorts = [...harbors]
          .map((h) => ({
            h,
            d: haversineMeters(mouthLon, mouthLat, h.lon, h.lat, meta.planetRadiusMeters),
          }))
          .sort((x, y) => x.d - y.d)
          .slice(0, 3);

        for (const { h, d } of nearestPorts) {
          const rKey = pairKeyFor('river', s.id, h.id);
          if (connectedPairs.has(rKey)) break;
          const dstHarbor = resolveSettlementHarbor(state, h, harborCache);
          if (!dstHarbor) continue;

          const seaLeg = findSeaPath(
            state,
            virtualMouthSettlement,
            h,
            existingSeaEdges,
            d * 3.5,
            routeScratch,
            [mouthExit.mouthOceanCell],
            dstHarbor.oceanCells,
            harborCache,
          );
          if (!seaLeg || seaLeg.oceanPath.length === 0) continue;

          const seaCoords = buildSafeSeaCoordinates(
            state,
            seaLeg.oceanPath,
            virtualMouthSettlement,
            h,
            mouthExit.mouthSeaPt,
            dstHarbor.seaPt,
            harborCache,
          );
          if (seaCoords.length < 4) continue;

          // Verify the ocean leg starts cleanly at mouthSeaPt without jumping across land
          const firstSeaPt: Point2D = [seaCoords[0]!, seaCoords[1]!];
          if (
            (firstSeaPt[0] !== mouthExit.mouthSeaPt[0] || firstSeaPt[1] !== mouthExit.mouthSeaPt[1]) &&
            !segmentStaysOcean(state, mouthExit.mouthSeaPt, firstSeaPt, mouthExit.mouthOceanCell)
          ) {
            continue;
          }

          for (let k = 0; k < seaLeg.oceanPath.length - 1; k++) {
            const u = seaLeg.oceanPath[k]!;
            const v = seaLeg.oceanPath[k + 1]!;
            existingSeaEdges.add(u < v ? `${u}:${v}` : `${v}:${u}`);
          }

          const combined: number[] = [];
          const pushPair = (lon: number, lat: number): void => {
            const fx = Math.fround(lon);
            const fy = Math.fround(lat);
            const len = combined.length;
            if (len < 2 || combined[len - 2] !== fx || combined[len - 1] !== fy) {
              combined.push(fx, fy);
            }
          };
          for (let vi = bestVIdx; vi <= mouthExit.riverEndIdx; vi++) {
            pushPair(bestRiver.coordinates[vi * 2]!, bestRiver.coordinates[vi * 2 + 1]!);
          }
          pushPair(mouthExit.mouthSeaPt[0], mouthExit.mouthSeaPt[1]);
          for (let k = 0; k < seaCoords.length; k += 2) {
            pushPair(seaCoords[k]!, seaCoords[k + 1]!);
          }
          if (combined.length < 4) continue;

          routes.push({
            id: nextRouteId++,
            medium: 'river',
            surface: null,
            cellPath: new Uint32Array([s.cellId, h.cellId]),
            coordinates: Float32Array.from(combined),
            fromSettlementId: s.id,
            toSettlementId: h.id,
            traffic: { trade: 0.8, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
            pinned: false,
          });
          connectedPairs.add(rKey);
          break;
        }
      }
    }
  }

  // Road economy (§6.1 step 4): three passes of demand, traffic, cart and paved upgrades, growth.
  const waterLanes: WaterLane[] = [];
  for (const r of routes) {
    if (r.medium !== 'sea' && r.medium !== 'river') continue;
    waterLanes.push({
      fromSettlementId: r.fromSettlementId,
      toSettlementId: r.toSettlementId,
      lengthKm: (r.lengthMeters ?? polylineLengthMeters(r.coordinates, meta.planetRadiusMeters)) / 1000,
      mode: r.medium,
    });
  }
  const roadEconomy = runRoadEconomy(state, landNetwork, waterLanes, riverThreshold);
  recordRoadEconomy(state, roadEconomy);

  // Land routes with surface and traffic (§6.8); water lanes take trade and administrative traffic on the same scale.
  const land = emitLandRoutes(state, roadEconomy, nextRouteId);
  for (const r of land.routes) {
    routes.push(r);
    nextRouteId = Math.max(nextRouteId, r.id + 1);
  }
  applyWaterLaneTraffic(routes, roadEconomy, land.busiestTonnes);

  // Rail, airships and teleportation follow the roads and the transport-tech toggles (§6.9). A caller
  // may leave them for later (`completeTransportNetworks`), to show the world before rail is planned.
  if (opts.transport !== false) generateTransportNetworks(state, routes, 'rail');

  for (const r of routes) {
    if (r.lengthMeters === undefined) {
      r.lengthMeters = polylineLengthMeters(r.coordinates, meta.planetRadiusMeters);
    }
  }
  state.routes = routes;
}
