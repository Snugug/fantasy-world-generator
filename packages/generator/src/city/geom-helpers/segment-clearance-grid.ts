// `SegmentClearanceGrid`.
import { distPointToSegmentSq } from './circle-occupancy-grid.js';

/**
 * Fast spatial grid of line segments with clearance radii.
 * Uses exact point-to-segment distance on query and stores integer segment indices
 * in coarse grid buckets, avoiding thousands of discretized circle allocations.
 */
export class SegmentClearanceGrid {
  private readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly ax: number[] = [];
  private readonly ay: number[] = [];
  private readonly bx: number[] = [];
  private readonly by: number[] = [];
  private readonly r: number[] = [];
  private maxSegR = 0;
  private readonly buckets = new Map<number, number[]>();

  constructor(cellSize: number = 56) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  private key(gx: number, gy: number): number {
    return ((gx + 2048) << 13) ^ (gy + 2048);
  }

  private pushToCell(k: number, idx: number): void {
    let list = this.buckets.get(k);
    if (!list) {
      list = [];
      this.buckets.set(k, list);
    }
    list.push(idx);
  }

  insertSegment(ax: number, ay: number, bx: number, by: number, r: number): void {
    const idx = this.ax.length;
    this.ax.push(ax);
    this.ay.push(ay);
    this.bx.push(bx);
    this.by.push(by);
    this.r.push(r);
    if (r > this.maxSegR) this.maxSegR = r;

    const inv = this.invCellSize;
    const gx0 = Math.floor(ax * inv);
    const gy0 = Math.floor(ay * inv);
    const gx1 = Math.floor(bx * inv);
    const gy1 = Math.floor(by * inv);
    if (gx0 === gx1 && gy0 === gy1) {
      this.pushToCell(this.key(gx0, gy0), idx);
      return;
    }

    const dx = bx - ax;
    const dy = by - ay;
    const steps = (Math.abs(gx1 - gx0) + Math.abs(gy1 - gy0) + 1) * 2;
    let prevK = Number.NaN;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const gx = Math.floor((ax + dx * t) * inv);
      const gy = Math.floor((ay + dy * t) * inv);
      const k = this.key(gx, gy);
      if (k === prevK) continue;
      prevK = k;
      this.pushToCell(k, idx);
    }
  }

  overlaps(x: number, y: number, rad: number, padding: number = 0): boolean {
    if (this.ax.length === 0) return false;
    const extra = rad + padding;
    const reach = extra + this.maxSegR + this.cellSize * 0.36;
    const inv = this.invCellSize;
    const minGx = Math.floor((x - reach) * inv);
    const maxGx = Math.floor((x + reach) * inv);
    const minGy = Math.floor((y - reach) * inv);
    const maxGy = Math.floor((y + reach) * inv);

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const list = this.buckets.get(this.key(gx, gy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i]!;
          const minD = this.r[idx]! + extra;
          const ax = this.ax[idx]!;
          const bx = this.bx[idx]!;
          if ((ax < bx ? ax : bx) - minD > x || (ax > bx ? ax : bx) + minD < x) continue;
          const ay = this.ay[idx]!;
          const by = this.by[idx]!;
          if ((ay < by ? ay : by) - minD > y || (ay > by ? ay : by) + minD < y) continue;
          if (distPointToSegmentSq(x, y, ax, ay, bx, by) < minD * minD) return true;
        }
      }
    }
    return false;
  }
}
