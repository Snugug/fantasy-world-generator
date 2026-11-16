/**
 * Crossing predicate: true when segment AB properly crosses segment CD. Every predicate used
 * with SegmentGrid must return false whenever the two segments' bounding boxes are disjoint
 * (the rail and road `segmentsProperlyCross2D` both reject on an inclusive bbox test first).
 */
export type SegmentCrossTest = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
) => boolean;

/** Query bboxes are padded by this much (> the 1e-8 endpoint epsilon in the crossing tests). */
const QUERY_PAD = 1e-6;
/** Segments or queries that cover more buckets than this skip the grid (always / fully scanned). */
const MAX_BUCKET_SPAN = 64;
const MAX_GRID_DIM = 512;

/**
 * Append-only uniform-grid index of 2D segments. `crossesAny` returns exactly what a linear
 * scan of every added segment with the same predicate and endpoint skip would return: it only
 * skips segments whose bounding box is disjoint from the query's, which the predicate rejects
 * anyway. The answer is a pure boolean, so the order in which candidates are tested does not
 * matter.
 *
 * Bucket coordinates come from a monotone (non-decreasing) map of x and y, clamped to the grid,
 * so two bboxes that overlap (inclusively) always share a bucket. Non-finite coordinates and
 * very large segments go to an always-tested list; very large queries fall back to a full scan.
 */
export class SegmentGrid {
  private readonly cols: number;
  private readonly rows: number;
  private readonly minX: number;
  private readonly minY: number;
  private readonly invCell: number;
  private readonly buckets: number[][];
  /** Segments tested on every query (non-finite coordinates or too many buckets). */
  private readonly wide: number[] = [];
  private readonly ax: number[] = [];
  private readonly ay: number[] = [];
  private readonly bx: number[] = [];
  private readonly by: number[] = [];
  private readonly u: number[] = [];
  private readonly v: number[] = [];
  private stamp = new Uint32Array(1024);
  private queryId = 0;

  constructor(
    minX: number,
    minY: number,
    maxX: number,
    maxY: number,
    cellSize: number,
    private readonly cross: SegmentCrossTest,
  ) {
    const ok =
      Number.isFinite(minX) &&
      Number.isFinite(minY) &&
      Number.isFinite(maxX) &&
      Number.isFinite(maxY) &&
      Number.isFinite(cellSize) &&
      cellSize > 0 &&
      maxX >= minX &&
      maxY >= minY;
    const size = ok ? Math.max(cellSize, (maxX - minX) / MAX_GRID_DIM, (maxY - minY) / MAX_GRID_DIM) : 1;
    this.minX = ok ? minX : 0;
    this.minY = ok ? minY : 0;
    this.invCell = 1 / size;
    this.cols = ok ? Math.max(1, Math.min(MAX_GRID_DIM, Math.ceil((maxX - minX) / size) + 1)) : 1;
    this.rows = ok ? Math.max(1, Math.min(MAX_GRID_DIM, Math.ceil((maxY - minY) / size) + 1)) : 1;
    this.buckets = new Array(this.cols * this.rows);
    for (let i = 0; i < this.buckets.length; i++) this.buckets[i] = [];
  }

  get size(): number {
    return this.ax.length;
  }

  private col(x: number): number {
    const c = Math.floor((x - this.minX) * this.invCell);
    return c < 0 ? 0 : c >= this.cols ? this.cols - 1 : c;
  }

  private row(y: number): number {
    const r = Math.floor((y - this.minY) * this.invCell);
    return r < 0 ? 0 : r >= this.rows ? this.rows - 1 : r;
  }

  /** Adds segment AB. `u`/`v` are endpoint ids for the query's endpoint skip (-1: none). */
  add(ax: number, ay: number, bx: number, by: number, u: number = -1, v: number = -1): void {
    const idx = this.ax.length;
    this.ax.push(ax);
    this.ay.push(ay);
    this.bx.push(bx);
    this.by.push(by);
    this.u.push(u);
    this.v.push(v);
    if (idx >= this.stamp.length) {
      const next = new Uint32Array(this.stamp.length * 2);
      next.set(this.stamp);
      this.stamp = next;
    }
    if (!(Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(bx) && Number.isFinite(by))) {
      this.wide.push(idx);
      return;
    }
    const c0 = this.col(ax < bx ? ax : bx);
    const c1 = this.col(ax > bx ? ax : bx);
    const r0 = this.row(ay < by ? ay : by);
    const r1 = this.row(ay > by ? ay : by);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > MAX_BUCKET_SPAN) {
      this.wide.push(idx);
      return;
    }
    for (let r = r0; r <= r1; r++) {
      const base = r * this.cols;
      for (let c = c0; c <= c1; c++) this.buckets[base + c]!.push(idx);
    }
  }

  /**
   * True when AB properly crosses any added segment, skipping segments that share an endpoint
   * id with `u`/`v` (pass ids that never occur, e.g. -2, to skip nothing).
   */
  crossesAny(ax: number, ay: number, bx: number, by: number, u: number = -2, v: number = -2): boolean {
    const n = this.ax.length;
    if (n === 0) return false;
    const minX = (ax < bx ? ax : bx) - QUERY_PAD;
    const maxX = (ax > bx ? ax : bx) + QUERY_PAD;
    const minY = (ay < by ? ay : by) - QUERY_PAD;
    const maxY = (ay > by ? ay : by) + QUERY_PAD;
    if (!(Number.isFinite(minX) && Number.isFinite(maxX) && Number.isFinite(minY) && Number.isFinite(maxY))) {
      return this.scanAll(ax, ay, bx, by, u, v);
    }
    const c0 = this.col(minX);
    const c1 = this.col(maxX);
    const r0 = this.row(minY);
    const r1 = this.row(maxY);
    if ((c1 - c0 + 1) * (r1 - r0 + 1) > MAX_BUCKET_SPAN) {
      return this.scanAll(ax, ay, bx, by, u, v);
    }
    for (let i = 0; i < this.wide.length; i++) {
      if (this.test(this.wide[i]!, ax, ay, bx, by, u, v)) return true;
    }
    const single = c0 === c1 && r0 === r1;
    let q = 0;
    if (!single) {
      q = ++this.queryId;
      if (q === 0xffffffff) {
        this.stamp.fill(0);
        this.queryId = q = 1;
      }
    }
    const stamp = this.stamp;
    for (let r = r0; r <= r1; r++) {
      const base = r * this.cols;
      for (let c = c0; c <= c1; c++) {
        const bucket = this.buckets[base + c]!;
        for (let k = 0; k < bucket.length; k++) {
          const idx = bucket[k]!;
          if (!single) {
            if (stamp[idx] === q) continue;
            stamp[idx] = q;
          }
          if (this.test(idx, ax, ay, bx, by, u, v)) return true;
        }
      }
    }
    return false;
  }

  private scanAll(ax: number, ay: number, bx: number, by: number, u: number, v: number): boolean {
    for (let i = 0; i < this.ax.length; i++) {
      if (this.test(i, ax, ay, bx, by, u, v)) return true;
    }
    return false;
  }

  private test(idx: number, ax: number, ay: number, bx: number, by: number, u: number, v: number): boolean {
    const su = this.u[idx]!;
    const sv = this.v[idx]!;
    if (su === u || su === v || sv === u || sv === v) return false;
    return this.cross(ax, ay, bx, by, this.ax[idx]!, this.ay[idx]!, this.bx[idx]!, this.by[idx]!);
  }
}

/** Grid cell size for a set of node coordinates: `factor` times the mean node spacing. */
export function segmentGridForNodes(
  nodeX: ArrayLike<number>,
  nodeY: ArrayLike<number>,
  factor: number,
  cross: SegmentCrossTest,
): SegmentGrid {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const n = nodeX.length;
  for (let i = 0; i < n; i++) {
    const x = nodeX[i]!;
    const y = nodeY[i]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const spacing = Math.sqrt(((maxX - minX) * (maxY - minY)) / Math.max(1, n));
  return new SegmentGrid(minX, minY, maxX, maxY, spacing * factor, cross);
}
