/**
 * Flat CSR uniform grid over normalized Mercator cell coordinates for fast
 * Euclidean radius queries (`within`) in the map hit-tester.
 */

export class MercatorPointGrid {
  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly minX: number;
  private readonly minY: number;
  private readonly invCellW: number;
  private readonly invCellH: number;
  private readonly gridN: number;
  private readonly offsets: Uint32Array;
  private readonly ids: Uint32Array;

  constructor(xs: Float64Array, ys: Float64Array) {
    const n = xs.length;
    this.xs = xs;
    this.ys = ys;
    if (n === 0) {
      this.minX = 0;
      this.minY = 0;
      this.invCellW = 1;
      this.invCellH = 1;
      this.gridN = 1;
      this.offsets = new Uint32Array(2);
      this.ids = new Uint32Array(0);
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < n; i++) {
      const x = xs[i]!;
      const y = ys[i]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const gridN = Math.max(1, Math.min(128, Math.round(Math.sqrt(n / 4))));
    const spanX = Math.max(1e-9, maxX - minX);
    const spanY = Math.max(1e-9, maxY - minY);
    this.minX = minX;
    this.minY = minY;
    this.gridN = gridN;
    this.invCellW = gridN / spanX;
    this.invCellH = gridN / spanY;
    const { offsets, ids } = buildCsrBuckets(xs, ys, minX, minY, this.invCellW, this.invCellH, gridN);
    this.offsets = offsets;
    this.ids = ids;
  }

  /** Returns indices of all stored points within Euclidean distance `radius` of `(qx, qy)`. */
  within(qx: number, qy: number, radius: number): number[] {
    const n = this.xs.length;
    if (n === 0 || radius < 0) return [];
    const maxIdx = this.gridN - 1;
    const cx0 = clampInt(Math.floor((qx - radius - this.minX) * this.invCellW), 0, maxIdx);
    const cx1 = clampInt(Math.floor((qx + radius - this.minX) * this.invCellW), 0, maxIdx);
    const cy0 = clampInt(Math.floor((qy - radius - this.minY) * this.invCellH), 0, maxIdx);
    const cy1 = clampInt(Math.floor((qy + radius - this.minY) * this.invCellH), 0, maxIdx);
    const r2 = radius * radius;
    const out: number[] = [];
    for (let cy = cy0; cy <= cy1; cy++) {
      const row = cy * this.gridN;
      for (let cx = cx0; cx <= cx1; cx++) {
        const start = this.offsets[row + cx]!;
        const end = this.offsets[row + cx + 1]!;
        for (let k = start; k < end; k++) {
          const id = this.ids[k]!;
          const dx = this.xs[id]! - qx;
          const dy = this.ys[id]! - qy;
          if (dx * dx + dy * dy <= r2) out.push(id);
        }
      }
    }
    return out;
  }
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function buildCsrBuckets(
  xs: Float64Array,
  ys: Float64Array,
  minX: number,
  minY: number,
  invCellW: number,
  invCellH: number,
  gridN: number,
): { offsets: Uint32Array; ids: Uint32Array } {
  const n = xs.length;
  const maxIdx = gridN - 1;
  const bucketCount = gridN * gridN;
  const counts = new Uint32Array(bucketCount);
  const bucketOf = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const cx = clampInt(Math.floor((xs[i]! - minX) * invCellW), 0, maxIdx);
    const cy = clampInt(Math.floor((ys[i]! - minY) * invCellH), 0, maxIdx);
    const b = cy * gridN + cx;
    bucketOf[i] = b;
    counts[b]!++;
  }
  const offsets = new Uint32Array(bucketCount + 1);
  for (let b = 0; b < bucketCount; b++) offsets[b + 1] = offsets[b]! + counts[b]!;
  const cursor = offsets.slice(0, bucketCount);
  const ids = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const b = bucketOf[i]!;
    ids[cursor[b]!++] = i;
  }
  return { offsets, ids };
}
