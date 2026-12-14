import type { TileCoord, WorldState } from '@fantasy-maps/core';
import type { PolygonGpuBuffers } from './polygon-buffer.js';
import { getPreTriangulatedRivers, type PreTriangulatedRiverPoly } from './river-water-triangulate.js';

const TILE_EXTENT = 4096;
const TILE_BUFFER = 128;
const CLIP_MIN = -TILE_BUFFER;
const CLIP_MAX = TILE_EXTENT + TILE_BUFFER;

interface ClipPt {
  x: number;
  y: number;
  b: number;
}

/** Clips a convex polygon (starting from a world-space triangle) against one half-plane with exact linear `b` interpolation. */
function clipConvexHalfPlane(
  pts: readonly ClipPt[],
  inside: (p: ClipPt) => boolean,
  intersect: (a: ClipPt, b: ClipPt) => ClipPt,
): ClipPt[] {
  const n = pts.length;
  if (n < 3) return [];
  const out: ClipPt[] = [];
  let prev = pts[n - 1]!;
  let prevIn = inside(prev);
  for (let i = 0; i < n; i++) {
    const curr = pts[i]!;
    const currIn = inside(curr);
    if (currIn) {
      if (!prevIn) out.push(intersect(prev, curr));
      out.push(curr);
    } else if (prevIn) {
      out.push(intersect(prev, curr));
    }
    prev = curr;
    prevIn = currIn;
  }
  return out;
}

function clipConvexTriangleToTileBox(a: ClipPt, b: ClipPt, c: ClipPt): ClipPt[] {
  let pts: ClipPt[] = [a, b, c];
  pts = clipConvexHalfPlane(
    pts,
    (p) => p.x >= CLIP_MIN,
    (u, v) => {
      const t = (CLIP_MIN - u.x) / (v.x - u.x || 1e-12);
      return { x: CLIP_MIN, y: u.y + (v.y - u.y) * t, b: u.b + (v.b - u.b) * t };
    },
  );
  if (pts.length < 3) return pts;
  pts = clipConvexHalfPlane(
    pts,
    (p) => p.x <= CLIP_MAX,
    (u, v) => {
      const t = (CLIP_MAX - u.x) / (v.x - u.x || 1e-12);
      return { x: CLIP_MAX, y: u.y + (v.y - u.y) * t, b: u.b + (v.b - u.b) * t };
    },
  );
  if (pts.length < 3) return pts;
  pts = clipConvexHalfPlane(
    pts,
    (p) => p.y >= CLIP_MIN,
    (u, v) => {
      const t = (CLIP_MIN - u.y) / (v.y - u.y || 1e-12);
      return { x: u.x + (v.x - u.x) * t, y: CLIP_MIN, b: u.b + (v.b - u.b) * t };
    },
  );
  if (pts.length < 3) return pts;
  return clipConvexHalfPlane(
    pts,
    (p) => p.y <= CLIP_MAX,
    (u, v) => {
      const t = (CLIP_MAX - u.y) / (v.y - u.y || 1e-12);
      return { x: u.x + (v.x - u.x) * t, y: CLIP_MAX, b: u.b + (v.b - u.b) * t };
    },
  );
}

class TriBuilder {
  private vertCap = 256 * 6;
  private vertLen = 0;
  private verts = new Float32Array(this.vertCap);
  private idxCap = 512;
  private idxLen = 0;
  private indices = new Uint32Array(this.idxCap);
  private vCount = 0;

  private ensureVerts(needed: number): void {
    if (this.vertLen + needed <= this.vertCap) return;
    while (this.vertCap < this.vertLen + needed) this.vertCap *= 2;
    const next = new Float32Array(this.vertCap);
    next.set(this.verts.subarray(0, this.vertLen));
    this.verts = next;
  }

  private ensureIndices(needed: number): void {
    if (this.idxLen + needed <= this.idxCap) return;
    while (this.idxCap < this.idxLen + needed) this.idxCap *= 2;
    const next = new Uint32Array(this.idxCap);
    next.set(this.indices.subarray(0, this.idxLen));
    this.indices = next;
  }

  pushRawTri(
    x0: number,
    y0: number,
    b0: number,
    x1: number,
    y1: number,
    b1: number,
    x2: number,
    y2: number,
    b2: number,
    fid: number,
    cat: number,
    mouthTarget: number,
  ): void {
    const baseV = this.vCount;
    this.ensureVerts(18);
    this.verts[this.vertLen++] = x0;
    this.verts[this.vertLen++] = y0;
    this.verts[this.vertLen++] = fid;
    this.verts[this.vertLen++] = cat;
    this.verts[this.vertLen++] = b0;
    this.verts[this.vertLen++] = mouthTarget;

    this.verts[this.vertLen++] = x1;
    this.verts[this.vertLen++] = y1;
    this.verts[this.vertLen++] = fid;
    this.verts[this.vertLen++] = cat;
    this.verts[this.vertLen++] = b1;
    this.verts[this.vertLen++] = mouthTarget;

    this.verts[this.vertLen++] = x2;
    this.verts[this.vertLen++] = y2;
    this.verts[this.vertLen++] = fid;
    this.verts[this.vertLen++] = cat;
    this.verts[this.vertLen++] = b2;
    this.verts[this.vertLen++] = mouthTarget;
    this.vCount += 3;

    this.ensureIndices(3);
    this.indices[this.idxLen++] = baseV;
    this.indices[this.idxLen++] = baseV + 1;
    this.indices[this.idxLen++] = baseV + 2;
  }

  pushConvexFan(pts: readonly ClipPt[], fid: number, cat: number, mouthTarget: number): void {
    const n = pts.length;
    if (n < 3) return;
    const baseV = this.vCount;
    this.ensureVerts(n * 6);
    for (let i = 0; i < n; i++) {
      const p = pts[i]!;
      this.verts[this.vertLen++] = p.x;
      this.verts[this.vertLen++] = p.y;
      this.verts[this.vertLen++] = fid;
      this.verts[this.vertLen++] = cat;
      this.verts[this.vertLen++] = p.b;
      this.verts[this.vertLen++] = mouthTarget;
    }
    this.vCount += n;

    this.ensureIndices((n - 2) * 3);
    for (let i = 1; i < n - 1; i++) {
      this.indices[this.idxLen++] = baseV;
      this.indices[this.idxLen++] = baseV + i;
      this.indices[this.idxLen++] = baseV + i + 1;
    }
  }

  finish(): PolygonGpuBuffers {
    return {
      vertices: this.vertLen === 0 ? new Float32Array(0) : this.verts.slice(0, this.vertLen),
      indices: this.idxLen === 0 ? new Uint32Array(0) : this.indices.slice(0, this.idxLen),
    };
  }
}

function appendPreTriangulatedPoly(
  waterBuilder: TriBuilder,
  barsBuilder: TriBuilder,
  pre: PreTriangulatedRiverPoly,
  scale: number,
  tileX: number,
  tileY: number,
): void {
  const wTris = pre.waterTris;
  for (let i = 0; i < wTris.length; i += 9) {
    const x0 = (wTris[i]! * scale - tileX) * TILE_EXTENT;
    const y0 = (wTris[i + 1]! * scale - tileY) * TILE_EXTENT;
    const x1 = (wTris[i + 3]! * scale - tileX) * TILE_EXTENT;
    const y1 = (wTris[i + 4]! * scale - tileY) * TILE_EXTENT;
    const x2 = (wTris[i + 6]! * scale - tileX) * TILE_EXTENT;
    const y2 = (wTris[i + 7]! * scale - tileY) * TILE_EXTENT;

    const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
    if (maxX < CLIP_MIN) continue;
    const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2;
    if (minX > CLIP_MAX) continue;
    const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
    if (maxY < CLIP_MIN) continue;
    const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
    if (minY > CLIP_MAX) continue;

    const b0 = wTris[i + 2]!;
    const b1 = wTris[i + 5]!;
    const b2 = wTris[i + 8]!;

    if (minX >= CLIP_MIN && maxX <= CLIP_MAX && minY >= CLIP_MIN && maxY <= CLIP_MAX) {
      waterBuilder.pushRawTri(x0, y0, b0, x1, y1, b1, x2, y2, b2, pre.riverId, 1, pre.mouthTarget);
    } else {
      const clipped = clipConvexTriangleToTileBox(
        { x: x0, y: y0, b: b0 },
        { x: x1, y: y1, b: b1 },
        { x: x2, y: y2, b: b2 },
      );
      if (clipped.length >= 3) {
        waterBuilder.pushConvexFan(clipped, pre.riverId, 1, pre.mouthTarget);
      }
    }
  }

  const bTris = pre.barTris;
  for (let i = 0; i < bTris.length; i += 6) {
    const x0 = (bTris[i]! * scale - tileX) * TILE_EXTENT;
    const y0 = (bTris[i + 1]! * scale - tileY) * TILE_EXTENT;
    const x1 = (bTris[i + 2]! * scale - tileX) * TILE_EXTENT;
    const y1 = (bTris[i + 3]! * scale - tileY) * TILE_EXTENT;
    const x2 = (bTris[i + 4]! * scale - tileX) * TILE_EXTENT;
    const y2 = (bTris[i + 5]! * scale - tileY) * TILE_EXTENT;

    const maxX = x0 > x1 ? (x0 > x2 ? x0 : x2) : x1 > x2 ? x1 : x2;
    if (maxX < CLIP_MIN) continue;
    const minX = x0 < x1 ? (x0 < x2 ? x0 : x2) : x1 < x2 ? x1 : x2;
    if (minX > CLIP_MAX) continue;
    const maxY = y0 > y1 ? (y0 > y2 ? y0 : y2) : y1 > y2 ? y1 : y2;
    if (maxY < CLIP_MIN) continue;
    const minY = y0 < y1 ? (y0 < y2 ? y0 : y2) : y1 < y2 ? y1 : y2;
    if (minY > CLIP_MAX) continue;

    if (minX >= CLIP_MIN && maxX <= CLIP_MAX && minY >= CLIP_MIN && maxY <= CLIP_MAX) {
      barsBuilder.pushRawTri(x0, y0, 0, x1, y1, 0, x2, y2, 0, pre.riverId, 1, 0);
    } else {
      const clipped = clipConvexTriangleToTileBox(
        { x: x0, y: y0, b: 0 },
        { x: x1, y: y1, b: 0 },
        { x: x2, y: y2, b: 0 },
      );
      if (clipped.length >= 3) {
        barsBuilder.pushConvexFan(clipped, pre.riverId, 1, 0);
      }
    }
  }
}

/**
 * Directly compiles `river-water` (using world-space pre-triangulated triangles clipped convexly
 * per tile with exact barycentric `mouthBlend` interpolation) and `river-bars` (`gravel-bar`
 * polygons) for tile `coord`, guaranteeing zero earcut creases and zero tile-boundary seams.
 */
export function compileRiverWaterTile(
  state: WorldState,
  coord: TileCoord,
): { riverWater: PolygonGpuBuffers; riverBars: PolygonGpuBuffers } {
  const waterBuilder = new TriBuilder();
  const barsBuilder = new TriBuilder();
  const scale = 2 ** coord.z;
  const tileMinNx = (coord.x + CLIP_MIN / TILE_EXTENT) / scale;
  const tileMaxNx = (coord.x + CLIP_MAX / TILE_EXTENT) / scale;
  const tileMinNy = (coord.y + CLIP_MIN / TILE_EXTENT) / scale;
  const tileMaxNy = (coord.y + CLIP_MAX / TILE_EXTENT) / scale;

  const prePolys = getPreTriangulatedRivers(state);
  for (let i = 0; i < prePolys.length; i++) {
    const pre = prePolys[i]!;
    if (
      pre.maxNx < tileMinNx ||
      pre.minNx > tileMaxNx ||
      pre.maxNy < tileMinNy ||
      pre.minNy > tileMaxNy
    ) {
      continue;
    }
    appendPreTriangulatedPoly(waterBuilder, barsBuilder, pre, scale, coord.x, coord.y);
  }

  return {
    riverWater: waterBuilder.finish(),
    riverBars: barsBuilder.finish(),
  };
}
