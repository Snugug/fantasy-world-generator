import earcut from 'earcut';
import {
  lonLatToMercatorNormalized,
  type River,
  type RiverWaterPolygon,
  type TileCoord,
  type WorldState,
} from '@fantasy-maps/core';
import type { PolygonGpuBuffers } from './polygon-buffer.js';

const TILE_EXTENT = 4096;
const TILE_BUFFER = 128;
const CLIP_MIN = -TILE_BUFFER;
const CLIP_MAX = TILE_EXTENT + TILE_BUFFER;

interface ClipPt {
  x: number;
  y: number;
  b: number;
}

/** Sutherland–Hodgman polygon clipping against an axis-aligned half-plane, linearly interpolating `b` (`mouthBlend`). */
function clipHalfPlane(
  pts: ClipPt[],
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

function clipRingToTileBox(raw: ClipPt[]): ClipPt[] {
  let pts = clipHalfPlane(
    raw,
    (p) => p.x >= CLIP_MIN,
    (a, b) => {
      const t = (CLIP_MIN - a.x) / (b.x - a.x || 1e-9);
      return { x: CLIP_MIN, y: a.y + (b.y - a.y) * t, b: a.b + (b.b - a.b) * t };
    },
  );
  pts = clipHalfPlane(
    pts,
    (p) => p.x <= CLIP_MAX,
    (a, b) => {
      const t = (CLIP_MAX - a.x) / (b.x - a.x || 1e-9);
      return { x: CLIP_MAX, y: a.y + (b.y - a.y) * t, b: a.b + (b.b - a.b) * t };
    },
  );
  pts = clipHalfPlane(
    pts,
    (p) => p.y >= CLIP_MIN,
    (a, b) => {
      const t = (CLIP_MIN - a.y) / (b.y - a.y || 1e-9);
      return { x: a.x + (b.x - a.x) * t, y: CLIP_MIN, b: a.b + (b.b - a.b) * t };
    },
  );
  pts = clipHalfPlane(
    pts,
    (p) => p.y <= CLIP_MAX,
    (a, b) => {
      const t = (CLIP_MAX - a.y) / (b.y - a.y || 1e-9);
      return { x: a.x + (b.x - a.x) * t, y: CLIP_MAX, b: a.b + (b.b - a.b) * t };
    },
  );
  return pts;
}

function projectRing(
  flat: Float32Array,
  blends: Float32Array | null,
  fallbackBlend: number,
  scale: number,
  tileX: number,
  tileY: number,
): { pts: ClipPt[]; minX: number; minY: number; maxX: number; maxY: number } {
  const n = flat.length >> 1;
  const pts: ClipPt[] = new Array(n);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) {
    const [nx, ny] = lonLatToMercatorNormalized(flat[i * 2]!, flat[i * 2 + 1]!);
    const x = (nx * scale - tileX) * TILE_EXTENT;
    const y = (ny * scale - tileY) * TILE_EXTENT;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    pts[i] = { x, y, b: blends ? (blends[i] ?? fallbackBlend) : fallbackBlend };
  }
  return { pts, minX, minY, maxX, maxY };
}

function nearestBlend(outer: ClipPt[], x: number, y: number): number {
  let bestD = Infinity;
  let bestB = 0;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i]!;
    const dx = p.x - x;
    const dy = p.y - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      bestB = p.b;
    }
  }
  return bestB;
}

class PolyBuilder {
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

  pushPolygon(
    outer: ClipPt[],
    holes: ClipPt[][],
    fid: number,
    cat: number,
    mouthTarget: number,
  ): void {
    if (outer.length < 3) return;
    const flatXY: number[] = [];
    const blends: number[] = [];
    const holeStarts: number[] = [];

    for (const p of outer) {
      flatXY.push(p.x, p.y);
      blends.push(p.b);
    }
    for (const hole of holes) {
      if (hole.length < 3) continue;
      holeStarts.push(flatXY.length >> 1);
      for (const p of hole) {
        flatXY.push(p.x, p.y);
        blends.push(p.b);
      }
    }

    const tris = earcut(flatXY, holeStarts.length > 0 ? holeStarts : undefined, 2);
    if (tris.length === 0) return;

    const nVerts = flatXY.length >> 1;
    const baseV = this.vCount;
    this.ensureVerts(nVerts * 6);
    for (let i = 0; i < nVerts; i++) {
      this.verts[this.vertLen++] = flatXY[i * 2]!;
      this.verts[this.vertLen++] = flatXY[i * 2 + 1]!;
      this.verts[this.vertLen++] = fid;
      this.verts[this.vertLen++] = cat;
      this.verts[this.vertLen++] = blends[i]!;
      this.verts[this.vertLen++] = mouthTarget;
    }
    this.vCount += nVerts;

    this.ensureIndices(tris.length);
    for (let i = 0; i < tris.length; i++) {
      this.indices[this.idxLen++] = baseV + tris[i]!;
    }
  }

  finish(): PolygonGpuBuffers {
    return {
      vertices: this.vertLen === 0 ? new Float32Array(0) : this.verts.slice(0, this.vertLen),
      indices: this.idxLen === 0 ? new Uint32Array(0) : this.indices.slice(0, this.idxLen),
    };
  }
}

function appendRiverPoly(
  waterBuilder: PolyBuilder,
  barsBuilder: PolyBuilder,
  river: River,
  poly: RiverWaterPolygon,
  scale: number,
  tileX: number,
  tileY: number,
): void {
  const outerProj = projectRing(poly.outerRing, poly.outerMouthBlend, 0, scale, tileX, tileY);
  if (outerProj.maxX < CLIP_MIN || outerProj.minX > CLIP_MAX || outerProj.maxY < CLIP_MIN || outerProj.minY > CLIP_MAX) {
    return;
  }
  const clippedOuter = clipRingToTileBox(outerProj.pts);
  if (clippedOuter.length < 3) return;

  const holes: ClipPt[][] = [];
  for (let ii = 0; ii < poly.islands.length; ii++) {
    const islFlat = poly.islands[ii]!;
    const kind = poly.islandKinds[ii] ?? 'alluvial';
    const islProj = projectRing(islFlat, null, 0, scale, tileX, tileY);
    if (islProj.maxX < CLIP_MIN || islProj.minX > CLIP_MAX || islProj.maxY < CLIP_MIN || islProj.minY > CLIP_MAX) {
      continue;
    }
    // Assign each island hole vertex the interpolated mouthBlend from the nearest outer bank vertex.
    for (const pt of islProj.pts) {
      pt.b = nearestBlend(clippedOuter, pt.x, pt.y);
    }
    const clippedIsl = clipRingToTileBox(islProj.pts);
    if (clippedIsl.length < 3) continue;
    holes.push(clippedIsl);

    // Emit gravel bars into the `river-bars` polygon layer for subtle alluvial sand/gravel styling.
    if (kind === 'gravel-bar') {
      const barRing = [...clippedIsl].reverse();
      barsBuilder.pushPolygon(barRing, [], river.id, 1, 0);
    }
  }

  const cat = poly.islandKinds.includes('gravel-bar') ? 2 : 1;
  waterBuilder.pushPolygon(clippedOuter, holes, river.id, cat, poly.mouthTarget);
}

/**
 * Directly compiles `river-water` (with smoothly interpolated per-vertex `mouthBlend` and CW island holes)
 * and `river-bars` (`gravel-bar` polygons) for tile `coord`, bypassing `geojson-vt`.
 */
export function compileRiverWaterTile(
  state: WorldState,
  coord: TileCoord,
): { riverWater: PolygonGpuBuffers; riverBars: PolygonGpuBuffers } {
  const waterBuilder = new PolyBuilder();
  const barsBuilder = new PolyBuilder();
  const scale = 2 ** coord.z;

  for (const river of state.rivers) {
    const polys = river.waterPolygons;
    if (!polys || polys.length === 0) continue;
    for (const poly of polys) {
      appendRiverPoly(waterBuilder, barsBuilder, river, poly, scale, coord.x, coord.y);
    }
  }

  return {
    riverWater: waterBuilder.finish(),
    riverBars: barsBuilder.finish(),
  };
}
