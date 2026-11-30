// `landmassIndexOf`, `isInsideDrawnLandmass`.
import { getRouteSpatialCache } from '../road-graph.js';
import {
  LANDMASS_GRID_SIZE,
  landmassIndexCache,
  type LandmassPolygonIndex,
  type LandmassRingBox,
  pointInRing2D,
} from './land-clearance-at.js';
import type { WorldState } from '@fantasy-maps/core';

export function landmassIndexOf(state: WorldState): LandmassPolygonIndex {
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

export function isInsideDrawnLandmass(idx: LandmassPolygonIndex, lon: number, lat: number): boolean {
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
