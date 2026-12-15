// 64-strip Y-bucketed CSR spatial index for flat `[x0, y0, x1, y1, ...]` polygon rings.
// Turns O(N) point-in-polygon and segment-vs-ring clipping queries into O(1) strip lookups.

const STRIP_COUNT = 64;

export class YStripFlatRing {
  readonly ring: Float32Array;
  readonly n: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly invDy: number;
  readonly stripOffsets: Uint32Array;
  readonly stripEdges: Uint32Array;
  private readonly edgeMinX: Float32Array;
  private readonly edgeMaxX: Float32Array;
  private readonly edgeMinY: Float32Array;
  private readonly edgeMaxY: Float32Array;

  private constructor(
    ring: Float32Array,
    n: number,
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    invDy: number,
    stripOffsets: Uint32Array,
    stripEdges: Uint32Array,
    edgeMinX: Float32Array,
    edgeMaxX: Float32Array,
    edgeMinY: Float32Array,
    edgeMaxY: Float32Array,
  ) {
    this.ring = ring;
    this.n = n;
    this.minX = minX;
    this.minY = minY;
    this.maxX = maxX;
    this.maxY = maxY;
    this.invDy = invDy;
    this.stripOffsets = stripOffsets;
    this.stripEdges = stripEdges;
    this.edgeMinX = edgeMinX;
    this.edgeMaxX = edgeMaxX;
    this.edgeMinY = edgeMinY;
    this.edgeMaxY = edgeMaxY;
  }

  static fromFlat(ring: Float32Array): YStripFlatRing | null {
    const n = ring.length >> 1;
    if (n < 3) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = ring[i * 2]!;
      const y = ring[i * 2 + 1]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const spanY = maxY - minY;
    const invDy = spanY > 1e-12 ? STRIP_COUNT / spanY : 0;

    const edgeMinX = new Float32Array(n);
    const edgeMaxX = new Float32Array(n);
    const edgeMinY = new Float32Array(n);
    const edgeMaxY = new Float32Array(n);
    const counts = new Uint32Array(STRIP_COUNT);
    const s0Arr = new Uint8Array(n);
    const s1Arr = new Uint8Array(n);

    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = ring[i * 2]!;
      const yi = ring[i * 2 + 1]!;
      const xj = ring[j * 2]!;
      const yj = ring[j * 2 + 1]!;
      edgeMinX[i] = xi < xj ? xi : xj;
      edgeMaxX[i] = xi > xj ? xi : xj;
      const eMinY = yi < yj ? yi : yj;
      const eMaxY = yi > yj ? yi : yj;
      edgeMinY[i] = eMinY;
      edgeMaxY[i] = eMaxY;
      let s0 = invDy > 0 ? Math.floor((eMinY - minY) * invDy) : 0;
      let s1 = invDy > 0 ? Math.floor((eMaxY - minY) * invDy) : 0;
      if (s0 < 0) s0 = 0;
      else if (s0 >= STRIP_COUNT) s0 = STRIP_COUNT - 1;
      if (s1 < 0) s1 = 0;
      else if (s1 >= STRIP_COUNT) s1 = STRIP_COUNT - 1;
      s0Arr[i] = s0;
      s1Arr[i] = s1;
      for (let s = s0; s <= s1; s++) counts[s] = counts[s]! + 1;
    }

    const stripOffsets = new Uint32Array(STRIP_COUNT + 1);
    for (let s = 0; s < STRIP_COUNT; s++) {
      stripOffsets[s + 1] = stripOffsets[s]! + counts[s]!;
    }
    const stripEdges = new Uint32Array(stripOffsets[STRIP_COUNT]!);
    const cursor = stripOffsets.slice(0, STRIP_COUNT);
    for (let i = 0; i < n; i++) {
      const s0 = s0Arr[i]!;
      const s1 = s1Arr[i]!;
      for (let s = s0; s <= s1; s++) {
        const pos = cursor[s]!;
        stripEdges[pos] = i;
        cursor[s] = pos + 1;
      }
    }

    return new YStripFlatRing(
      ring,
      n,
      minX,
      minY,
      maxX,
      maxY,
      invDy,
      stripOffsets,
      stripEdges,
      edgeMinX,
      edgeMaxX,
      edgeMinY,
      edgeMaxY,
    );
  }

  /** Exact ray-cast point-in-polygon using only edges crossing `y`'s strip. */
  contains(x: number, y: number): boolean {
    if (x < this.minX || x > this.maxX || y < this.minY || y > this.maxY) return false;
    let strip = this.invDy > 0 ? Math.floor((y - this.minY) * this.invDy) : 0;
    if (strip < 0) strip = 0;
    else if (strip >= STRIP_COUNT) strip = STRIP_COUNT - 1;
    const start = this.stripOffsets[strip]!;
    const end = this.stripOffsets[strip + 1]!;
    const ring = this.ring;
    const n = this.n;
    const eMaxX = this.edgeMaxX;
    let inside = false;
    for (let k = start; k < end; k++) {
      const i = this.stripEdges[k]!;
      if (eMaxX[i]! < x) continue;
      const j = i === 0 ? n - 1 : i - 1;
      const yi = ring[i * 2 + 1]!;
      const yj = ring[j * 2 + 1]!;
      if ((yi > y) !== (yj > y)) {
        const xi = ring[i * 2]!;
        const xj = ring[j * 2]!;
        if (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi) {
          inside = !inside;
        }
      }
    }
    return inside;
  }

  /** Collects exact `[t0, t1]` intervals along segment `(ax, ay) -> (bx, by)` inside this ring. */
  clipSegment(
    ax: number,
    ay: number,
    bx: number,
    by: number,
    out: Array<[number, number]>,
  ): void {
    const sMinX = ax < bx ? ax : bx;
    const sMaxX = ax > bx ? ax : bx;
    const sMinY = ay < by ? ay : by;
    const sMaxY = ay > by ? ay : by;
    if (sMaxX < this.minX || sMinX > this.maxX || sMaxY < this.minY || sMinY > this.maxY) return;

    let st0 = this.invDy > 0 ? Math.floor((sMinY - this.minY) * this.invDy) : 0;
    let st1 = this.invDy > 0 ? Math.floor((sMaxY - this.minY) * this.invDy) : 0;
    if (st0 < 0) st0 = 0;
    else if (st0 >= STRIP_COUNT) st0 = STRIP_COUNT - 1;
    if (st1 < 0) st1 = 0;
    else if (st1 >= STRIP_COUNT) st1 = STRIP_COUNT - 1;

    const rx = bx - ax;
    const ry = by - ay;
    const ring = this.ring;
    const n = this.n;
    const eMinX = this.edgeMinX;
    const eMaxX = this.edgeMaxX;
    const eMinY = this.edgeMinY;
    const eMaxY = this.edgeMaxY;
    const hits: number[] = [0, 1];

    for (let st = st0; st <= st1; st++) {
      const start = this.stripOffsets[st]!;
      const end = this.stripOffsets[st + 1]!;
      for (let k = start; k < end; k++) {
        const i = this.stripEdges[k]!;
        if (eMaxX[i]! < sMinX || eMinX[i]! > sMaxX || eMaxY[i]! < sMinY || eMinY[i]! > sMaxY) {
          continue;
        }
        const j = i === 0 ? n - 1 : i - 1;
        const cx = ring[j * 2]!;
        const cy = ring[j * 2 + 1]!;
        const sx = ring[i * 2]! - cx;
        const sy = ring[i * 2 + 1]! - cy;
        const denom = rx * sy - ry * sx;
        if (Math.abs(denom) < 1e-15) continue;
        const qpx = cx - ax;
        const qpy = cy - ay;
        const t = (qpx * sy - qpy * sx) / denom;
        const u = (qpx * ry - qpy * rx) / denom;
        if (t > 1e-6 && t < 1 - 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
          hits.push(t);
        }
      }
    }

    if (hits.length > 2) hits.sort((p, q) => p - q);
    for (let k = 0; k < hits.length - 1; k++) {
      const t0 = hits[k]!;
      const t1 = hits[k + 1]!;
      if (t1 - t0 < 1e-6) continue;
      const tm = (t0 + t1) * 0.5;
      if (this.contains(ax + rx * tm, ay + ry * tm)) {
        out.push([t0, t1]);
      }
    }
  }
}

const ringIndexCache = new WeakMap<Float32Array, YStripFlatRing | null>();

/** Returns a memoized `YStripFlatRing` for `ring`, shared across coastline clipping & river tiling. */
export function getYStripFlatRing(ring: Float32Array): YStripFlatRing | null {
  let hit = ringIndexCache.get(ring);
  if (hit === undefined) {
    hit = YStripFlatRing.fromFlat(ring);
    ringIndexCache.set(ring, hit);
  }
  return hit;
}

export interface OuterEdgeYBuckets {
  buckets: number[][];
  invDy: number;
  minNy: number;
  count: number;
}

/** Fast Y-bucketed index over `outer` Mercator edges for nearest-bank blend projection. */
export function buildOuterEdgeBuckets(
  outer: readonly { x: number; y: number; b: number }[],
  minNy: number,
  maxNy: number,
): OuterEdgeYBuckets {
  const count = 64;
  const spanY = maxNy - minNy;
  const invDy = spanY > 1e-12 ? count / spanY : 0;
  const buckets: number[][] = Array.from({ length: count }, () => []);
  const n = outer.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const ya = outer[j]!.y;
    const yb = outer[i]!.y;
    let s0 = invDy > 0 ? Math.floor(((ya < yb ? ya : yb) - minNy) * invDy) : 0;
    let s1 = invDy > 0 ? Math.floor(((ya > yb ? ya : yb) - minNy) * invDy) : 0;
    if (s0 < 0) s0 = 0;
    else if (s0 >= count) s0 = count - 1;
    if (s1 < 0) s1 = 0;
    else if (s1 >= count) s1 = count - 1;
    for (let s = s0; s <= s1; s++) buckets[s]!.push(i);
  }
  return { buckets, invDy, minNy, count };
}

export function projectBlendWithBuckets(
  outer: readonly { x: number; y: number; b: number }[],
  idx: OuterEdgeYBuckets,
  px: number,
  py: number,
): number | null {
  const n = outer.length;
  let c = idx.invDy > 0 ? Math.floor((py - idx.minNy) * idx.invDy) : 0;
  if (c < 0) c = 0;
  else if (c >= idx.count) c = idx.count - 1;
  let bestD2 = Infinity;
  let bestB = outer[0]!.b;
  const stepY = idx.invDy > 0 ? 1 / idx.invDy : Infinity;
  for (let rad = 0; rad < idx.count; rad++) {
    if (rad > 1 && (rad - 1) * stepY * ((rad - 1) * stepY) > bestD2) break;
    const sLo = rad === 0 ? c : c - rad;
    const sHi = rad === 0 ? c : c + rad;
    for (let side = 0; side < (rad === 0 ? 1 : 2); side++) {
      const s = side === 0 ? sLo : sHi;
      if (s < 0 || s >= idx.count) continue;
      const bkt = idx.buckets[s]!;
      for (let k = 0; k < bkt.length; k++) {
        const i = bkt[k]!;
        const j = i === 0 ? n - 1 : i - 1;
        const a = outer[j]!;
        const b = outer[i]!;
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const lenSq = vx * vx + vy * vy;
        const t = lenSq > 1e-24 ? Math.max(0, Math.min(1, ((px - a.x) * vx + (py - a.y) * vy) / lenSq)) : 0;
        const dx = px - (a.x + vx * t);
        const dy = py - (a.y + vy * t);
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestB = a.b + (b.b - a.b) * t;
        }
      }
    }
  }
  return Number.isFinite(bestD2) ? bestB : null;
}
