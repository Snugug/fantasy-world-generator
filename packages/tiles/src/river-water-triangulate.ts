import {
  lonLatToMercatorNormalized,
  type RiverWaterPolygon,
  type WorldState,
} from '@fantasy-maps/core';
import { runEarcut2D } from './polygon-buffer.js';
import { buildOuterEdgeBuckets, projectBlendWithBuckets } from './y-strip-ring.js';

export interface MercPt {
  x: number;
  y: number;
  b: number;
}

export interface PreTriangulatedRiverPoly {
  riverId: number;
  mouthTarget: 0 | 1 | 2;
  minNx: number;
  minNy: number;
  maxNx: number;
  maxNy: number;
  /** Stride-9 triangles in normalized Mercator space: `[x0, y0, b0, x1, y1, b1, x2, y2, b2]`. */
  waterTris: Float64Array;
  /** Stride-6 gravel-bar triangles in normalized Mercator space: `[x0, y0, x1, y1, x2, y2]`. */
  barTris: Float64Array;
}

const preTriangulatedCache = new WeakMap<WorldState, PreTriangulatedRiverPoly[]>();

export type RiverTriangulateAccelerator = (state: WorldState) => PreTriangulatedRiverPoly[] | null;

let riverTriangulateAccelerator: RiverTriangulateAccelerator | null = null;

/** Installs an optional WASM accelerator for `getPreTriangulatedRivers` (e.g. parallel Rayon triangulation). */
export function setRiverTriangulateAccelerator(fn: RiverTriangulateAccelerator | null): void {
  riverTriangulateAccelerator = fn;
}

function signedRingArea(pts: readonly MercPt[]): number {
  let area = 0;
  const n = pts.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    area += pts[j]!.x * pts[i]!.y - pts[i]!.x * pts[j]!.y;
  }
  return area * 0.5;
}

function triCross(a: MercPt, b: MercPt, c: MercPt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

/**
 * Computes an island vertex's `mouthBlend` by continuous orthogonal projection onto the
 * unclipped outer bank edges (eliminating discrete Voronoi jumps & tile-dependent clipping bias).
 */
export function projectBlendOntoOuterEdges(outer: readonly MercPt[], px: number, py: number): number {
  const n = outer.length;
  if (n === 0) return 0;
  if (n === 1) return outer[0]!.b;
  let bestD2 = Infinity;
  let bestB = outer[0]!.b;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const a = outer[j]!;
    const b = outer[i]!;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq > 1e-24 ? Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq)) : 0;
    const qx = a.x + vx * t;
    const qy = a.y + vy * t;
    const dx = px - qx;
    const dy = py - qy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestB = a.b + (b.b - a.b) * t;
    }
  }
  return bestB;
}

/**
 * Attempts structured station quad-strip triangulation for island-free ribbons whose outer ring
 * follows `[left_0..left_{m-1}, right_{m-1}..right_0]`, keeping `mouthBlend` isolines strictly
 * cross-channel with zero oblique earcut diagonals. Returns `null` if the ring is non-ribbon or
 * any station quad would invert, falling back cleanly to world-space `earcut`.
 */
function tryTriangulateStationStrip(outer: readonly MercPt[]): Float64Array | null {
  const n = outer.length;
  if (n < 4 || (n & 1) !== 0) return null;
  const m = n >> 1;
  const polyArea = signedRingArea(outer);
  if (Math.abs(polyArea) < 1e-20) return null;
  const orient = polyArea > 0 ? 1 : -1;

  // Verify station pairing: cross-channel pairs must not have huge opposite-end blend jumps.
  let maxPairBlendDiff = 0;
  for (let i = 0; i < m; i++) {
    const diff = Math.abs(outer[i]!.b - outer[n - 1 - i]!.b);
    if (diff > maxPairBlendDiff) maxPairBlendDiff = diff;
  }
  if (maxPairBlendDiff > 0.35) return null;

  const tris = new Float64Array((m - 1) * 2 * 9);
  let outIdx = 0;
  let sumTriArea = 0;

  const writeTri = (a: MercPt, b: MercPt, c: MercPt): void => {
    tris[outIdx++] = a.x;
    tris[outIdx++] = a.y;
    tris[outIdx++] = a.b;
    tris[outIdx++] = b.x;
    tris[outIdx++] = b.y;
    tris[outIdx++] = b.b;
    tris[outIdx++] = c.x;
    tris[outIdx++] = c.y;
    tris[outIdx++] = c.b;
  };

  for (let i = 0; i < m - 1; i++) {
    const l0 = outer[i]!;
    const l1 = outer[i + 1]!;
    const r1 = outer[n - 2 - i]!;
    const r0 = outer[n - 1 - i]!;

    // Diag A: (l0, r1) -> (l0, l1, r1) + (l0, r1, r0)
    const a1 = triCross(l0, l1, r1) * orient;
    const a2 = triCross(l0, r1, r0) * orient;
    const okA = a1 >= -1e-20 && a2 >= -1e-20 && a1 + a2 > 1e-22;

    // Diag B: (l1, r0) -> (l0, l1, r0) + (l1, r1, r0)
    const b1 = triCross(l0, l1, r0) * orient;
    const b2 = triCross(l1, r1, r0) * orient;
    const okB = b1 >= -1e-20 && b2 >= -1e-20 && b1 + b2 > 1e-22;

    if (!okA && !okB) return null;

    let useA = okA;
    if (okA && okB) {
      const dA2 = (l0.x - r1.x) ** 2 + (l0.y - r1.y) ** 2;
      const dB2 = (l1.x - r0.x) ** 2 + (l1.y - r0.y) ** 2;
      useA = dA2 <= dB2;
    }

    if (useA) {
      writeTri(l0, l1, r1);
      writeTri(l0, r1, r0);
      sumTriArea += 0.5 * (a1 + a2);
    } else {
      writeTri(l0, l1, r0);
      writeTri(l1, r1, r0);
      sumTriArea += 0.5 * (b1 + b2);
    }
  }

  // Confirm total strip area matches polygon area (guards against any self-overlapping ribbon fold).
  if (Math.abs(sumTriArea - Math.abs(polyArea)) > Math.abs(polyArea) * 0.05 + 1e-14) {
    return null;
  }
  return tris;
}

function projectFlatToMercator(flat: Float32Array, blends: Float32Array | null): MercPt[] {
  const rawN = flat.length >> 1;
  if (rawN < 3) return [];
  let n = rawN;
  if (
    n > 3 &&
    Math.abs(flat[0]! - flat[(n - 1) * 2]!) < 1e-12 &&
    Math.abs(flat[1]! - flat[(n - 1) * 2 + 1]!) < 1e-12
  ) {
    n -= 1;
  }
  const pts: MercPt[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const [nx, ny] = lonLatToMercatorNormalized(flat[i * 2]!, flat[i * 2 + 1]!);
    const rawB = blends ? blends[i] : 0;
    const b = rawB !== undefined && Number.isFinite(rawB) ? Math.max(0, Math.min(1, rawB)) : 0;
    pts[i] = { x: nx, y: ny, b };
  }
  return pts;
}

function triangulateWithEarcut(outer: readonly MercPt[], holes: readonly (readonly MercPt[])[]): Float64Array {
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
  const indices = runEarcut2D(flatXY, holeStarts.length > 0 ? holeStarts : undefined);
  if (indices.length === 0) return new Float64Array(0);
  const tris = new Float64Array((indices.length / 3) * 9);
  let outIdx = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const i0 = indices[i]!;
    const i1 = indices[i + 1]!;
    const i2 = indices[i + 2]!;
    tris[outIdx++] = flatXY[i0 * 2]!;
    tris[outIdx++] = flatXY[i0 * 2 + 1]!;
    tris[outIdx++] = blends[i0]!;
    tris[outIdx++] = flatXY[i1 * 2]!;
    tris[outIdx++] = flatXY[i1 * 2 + 1]!;
    tris[outIdx++] = blends[i1]!;
    tris[outIdx++] = flatXY[i2 * 2]!;
    tris[outIdx++] = flatXY[i2 * 2 + 1]!;
    tris[outIdx++] = blends[i2]!;
  }
  return tris;
}

function preTriangulateSinglePoly(
  riverId: number,
  poly: RiverWaterPolygon,
): PreTriangulatedRiverPoly | null {
  const outer = projectFlatToMercator(poly.outerRing, poly.outerMouthBlend);
  if (outer.length < 3) return null;

  let minNx = Infinity;
  let minNy = Infinity;
  let maxNx = -Infinity;
  let maxNy = -Infinity;
  for (const p of outer) {
    if (p.x < minNx) minNx = p.x;
    if (p.y < minNy) minNy = p.y;
    if (p.x > maxNx) maxNx = p.x;
    if (p.y > maxNy) maxNy = p.y;
  }

  const holes: MercPt[][] = [];
  const barTriList: number[] = [];

  const outerBuckets = poly.islands.length > 0 && outer.length > 48
    ? buildOuterEdgeBuckets(outer, minNy, maxNy)
    : null;
  for (let ii = 0; ii < poly.islands.length; ii++) {
    const islPts = projectFlatToMercator(poly.islands[ii]!, null);
    if (islPts.length < 3) continue;
    for (const pt of islPts) {
      pt.b =
        (outerBuckets ? projectBlendWithBuckets(outer, outerBuckets, pt.x, pt.y) : null) ??
        projectBlendOntoOuterEdges(outer, pt.x, pt.y);
    }
    holes.push(islPts);

    if ((poly.islandKinds[ii] ?? 'alluvial') === 'gravel-bar') {
      const flatBar: number[] = [];
      for (let k = islPts.length - 1; k >= 0; k--) {
        flatBar.push(islPts[k]!.x, islPts[k]!.y);
      }
      const bIdx = runEarcut2D(flatBar);
      for (let k = 0; k < bIdx.length; k += 3) {
        const i0 = bIdx[k]!;
        const i1 = bIdx[k + 1]!;
        const i2 = bIdx[k + 2]!;
        barTriList.push(
          flatBar[i0 * 2]!,
          flatBar[i0 * 2 + 1]!,
          flatBar[i1 * 2]!,
          flatBar[i1 * 2 + 1]!,
          flatBar[i2 * 2]!,
          flatBar[i2 * 2 + 1]!,
        );
      }
    }
  }

  const waterTris =
    holes.length === 0
      ? (tryTriangulateStationStrip(outer) ?? triangulateWithEarcut(outer, []))
      : triangulateWithEarcut(outer, holes);
  if (waterTris.length === 0) return null;

  return {
    riverId,
    mouthTarget: poly.mouthTarget,
    minNx,
    minNy,
    maxNx,
    maxNy,
    waterTris,
    barTris: barTriList.length > 0 ? Float64Array.from(barTriList) : new Float64Array(0),
  };
}

/** Seeds the per-world pre-triangulated river cache (used by tile workers hydrated from world.worker). */
export function seedPreTriangulatedRivers(state: WorldState, polys: readonly PreTriangulatedRiverPoly[]): void {
  preTriangulatedCache.set(state, polys as PreTriangulatedRiverPoly[]);
}

/** Pre-triangulates all `RiverWaterPolygon`s in `state` ONCE in normalized Mercator space (cached via `WeakMap`). */
export function getPreTriangulatedRivers(state: WorldState): readonly PreTriangulatedRiverPoly[] {
  let cached = preTriangulatedCache.get(state);
  if (cached) return cached;
  if (riverTriangulateAccelerator) {
    const accel = riverTriangulateAccelerator(state);
    if (accel) {
      preTriangulatedCache.set(state, accel);
      return accel;
    }
  }
  cached = [];
  for (const river of state.rivers) {
    const polys = river.waterPolygons;
    if (!polys || polys.length === 0) continue;
    for (const poly of polys) {
      const pre = preTriangulateSinglePoly(river.id, poly);
      if (pre) cached.push(pre);
    }
  }
  preTriangulatedCache.set(state, cached);
  return cached;
}
