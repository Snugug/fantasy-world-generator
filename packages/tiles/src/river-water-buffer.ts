import type { TileCoord, WorldState } from '@fantasy-maps/core';
import type { PolygonGpuBuffers } from './polygon-buffer.js';
import {
  getPreTriangulatedRivers,
  seedPreTriangulatedRivers,
  setRiverTriangulateAccelerator,
  type PreTriangulatedRiverPoly,
  type RiverTriangulateAccelerator,
} from './river-water-triangulate.js';
export {
  getPreTriangulatedRivers,
  seedPreTriangulatedRivers,
  setRiverTriangulateAccelerator,
  type PreTriangulatedRiverPoly,
  type RiverTriangulateAccelerator,
};

export type RiverWaterTileAccelerator = (
  state: WorldState,
  coord: TileCoord,
) => { riverWater: PolygonGpuBuffers; riverBars: PolygonGpuBuffers } | null;

let riverWaterTileAccelerator: RiverWaterTileAccelerator | null = null;

/** Registers an optional WASM accelerator for `compileRiverWaterTile` (Rust/Rayon clipping). */
export function setRiverWaterTileAccelerator(fn: RiverWaterTileAccelerator | null): void {
  riverWaterTileAccelerator = fn;
}

const TILE_EXTENT = 4096;
const TILE_BUFFER = 128;
const CLIP_MIN = -TILE_BUFFER;
const CLIP_MAX = TILE_EXTENT + TILE_BUFFER;

// Zero-GC ping-pong scratch buffers (max 7 vertices after clipping a triangle against 4 half-planes; stride 3: x, y, b).
const CLIP_A = new Float64Array(24);
const CLIP_B = new Float64Array(24);

function clipFlatHalfPlane(
  src: Float64Array,
  srcCount: number,
  dst: Float64Array,
  axis: 0 | 1,
  limit: number,
  isMin: boolean,
): number {
  if (srcCount < 3) return 0;
  let outCount = 0;
  let px = src[(srcCount - 1) * 3]!;
  let py = src[(srcCount - 1) * 3 + 1]!;
  let pb = src[(srcCount - 1) * 3 + 2]!;
  let prevIn = isMin ? (axis === 0 ? px >= limit : py >= limit) : axis === 0 ? px <= limit : py <= limit;

  for (let i = 0; i < srcCount; i++) {
    const cx = src[i * 3]!;
    const cy = src[i * 3 + 1]!;
    const cb = src[i * 3 + 2]!;
    const currIn = isMin ? (axis === 0 ? cx >= limit : cy >= limit) : axis === 0 ? cx <= limit : cy <= limit;
    if (currIn !== prevIn) {
      const denom = axis === 0 ? cx - px : cy - py;
      const t = (limit - (axis === 0 ? px : py)) / (denom || 1e-12);
      const o = outCount * 3;
      dst[o] = axis === 0 ? limit : px + (cx - px) * t;
      dst[o + 1] = axis === 1 ? limit : py + (cy - py) * t;
      dst[o + 2] = pb + (cb - pb) * t;
      outCount++;
    }
    if (currIn) {
      const o = outCount * 3;
      dst[o] = cx;
      dst[o + 1] = cy;
      dst[o + 2] = cb;
      outCount++;
    }
    px = cx;
    py = cy;
    pb = cb;
    prevIn = currIn;
  }
  return outCount;
}

/** Clips triangle into `CLIP_A`, returning the clipped vertex count (0 if culled). */
function clipConvexTriangleToTileBoxFlat(
  x0: number,
  y0: number,
  b0: number,
  x1: number,
  y1: number,
  b1: number,
  x2: number,
  y2: number,
  b2: number,
): number {
  CLIP_A[0] = x0;
  CLIP_A[1] = y0;
  CLIP_A[2] = b0;
  CLIP_A[3] = x1;
  CLIP_A[4] = y1;
  CLIP_A[5] = b1;
  CLIP_A[6] = x2;
  CLIP_A[7] = y2;
  CLIP_A[8] = b2;
  let n = clipFlatHalfPlane(CLIP_A, 3, CLIP_B, 0, CLIP_MIN, true);
  if (n < 3) return 0;
  n = clipFlatHalfPlane(CLIP_B, n, CLIP_A, 0, CLIP_MAX, false);
  if (n < 3) return 0;
  n = clipFlatHalfPlane(CLIP_A, n, CLIP_B, 1, CLIP_MIN, true);
  if (n < 3) return 0;
  return clipFlatHalfPlane(CLIP_B, n, CLIP_A, 1, CLIP_MAX, false);
}

class TriBuilder {
  private vertCap = 4096 * 6;
  private vertLen = 0;
  private verts = new Float32Array(this.vertCap);
  private idxCap = 8192;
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

  pushConvexFanFlat(pts: Float64Array, n: number, fid: number, cat: number, mouthTarget: number): void {
    if (n < 3) return;
    const baseV = this.vCount;
    this.ensureVerts(n * 6);
    for (let i = 0; i < n; i++) {
      this.verts[this.vertLen++] = pts[i * 3]!;
      this.verts[this.vertLen++] = pts[i * 3 + 1]!;
      this.verts[this.vertLen++] = fid;
      this.verts[this.vertLen++] = cat;
      this.verts[this.vertLen++] = pts[i * 3 + 2]!;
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
      const clippedN = clipConvexTriangleToTileBoxFlat(x0, y0, b0, x1, y1, b1, x2, y2, b2);
      if (clippedN >= 3) {
        waterBuilder.pushConvexFanFlat(CLIP_A, clippedN, pre.riverId, 1, pre.mouthTarget);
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
      const clippedN = clipConvexTriangleToTileBoxFlat(x0, y0, 0, x1, y1, 0, x2, y2, 0);
      if (clippedN >= 3) {
        barsBuilder.pushConvexFanFlat(CLIP_A, clippedN, pre.riverId, 1, 0);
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
  if (riverWaterTileAccelerator) {
    const fast = riverWaterTileAccelerator(state, coord);
    if (fast) return fast;
  }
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
