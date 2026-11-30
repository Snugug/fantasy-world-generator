// `uShapePoly`, `crossPoly`, `teardropPoly`, `gearPoly`, `insetPoly`, `distPointToSegmentSq` and what goes with them.
import { polygonCentroid, type Pt, rotateTranslate } from './clip-ring-to-square-box.js';

export function uShapePoly(
  w: number,
  h: number,
  wingFrac: number,
  baseFrac: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const wingW = w * wingFrac;
  const baseY = -hh + h * baseFrac;
  return rotateTranslate(
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, hh],
      [hw - wingW, hh],
      [hw - wingW, baseY],
      [-hw + wingW, baseY],
      [-hw + wingW, hh],
      [-hw, hh],
    ],
    angleRad,
    cx,
    cy,
  );
}

export function crossPoly(
  armLen: number,
  armW: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const hl = armLen * 0.5;
  const hw = armW * 0.5;
  return rotateTranslate(
    [
      [-hw, -hl],
      [hw, -hl],
      [hw, -hw],
      [hl, -hw],
      [hl, hw],
      [hw, hw],
      [hw, hl],
      [-hw, hl],
      [-hw, hw],
      [-hl, hw],
      [-hl, -hw],
      [-hw, -hw],
    ],
    angleRad,
    cx,
    cy,
  );
}

export function teardropPoly(
  len: number,
  width: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const hl = len * 0.5;
  const hw = width * 0.5;
  return rotateTranslate(
    [
      [-hl * 0.9, 0],
      [-hl * 0.4, -hw * 0.85],
      [hl * 0.25, -hw],
      [hl * 0.85, -hw * 0.45],
      [hl, 0],
      [hl * 0.85, hw * 0.45],
      [hl * 0.25, hw],
      [-hl * 0.4, hw * 0.85],
    ],
    angleRad,
    cx,
    cy,
  );
}

export function gearPoly(
  teeth: number,
  outerR: number,
  innerR: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const pts: Pt[] = [];
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a0 = angleRad + i * step;
    const a1 = a0 + step * 0.24;
    const a2 = a0 + step * 0.52;
    const a3 = a0 + step * 0.76;
    pts.push(
      [cx + Math.cos(a0) * innerR, cy + Math.sin(a0) * innerR],
      [cx + Math.cos(a1) * outerR, cy + Math.sin(a1) * outerR],
      [cx + Math.cos(a2) * outerR, cy + Math.sin(a2) * outerR],
      [cx + Math.cos(a3) * innerR, cy + Math.sin(a3) * innerR],
    );
  }
  return pts;
}

export function insetPoly(ring: ReadonlyArray<Pt>, scaleFactor: number, anchor?: Pt): Pt[] {
  const [ax, ay] = anchor ?? polygonCentroid(ring);
  return ring.map(([x, y]) => [ax + (x - ax) * scaleFactor, ay + (y - ay) * scaleFactor]);
}

export function distPointToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return (px - ax) ** 2 + (py - ay) ** 2;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) ** 2 + (py - cy) ** 2;
}

export function distPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  return Math.sqrt(distPointToSegmentSq(px, py, ax, ay, bx, by));
}

export function segmentIntersection(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): { t: number; u: number; x: number; y: number } | null {
  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < 1e-9) return null;
  const qpx = cx - ax;
  const qpy = cy - ay;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, x: ax + t * rX, y: ay + t * rY };
}

export function polylineLength(pts: ReadonlyArray<Pt>): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]);
  }
  return len;
}

/** Fast spatial occupancy grid for O(1) overlap rejection when placing buildings & landmarks. */
export class CircleOccupancyGrid {
  private readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly largeThreshold: number;
  private maxSmallR = 0;
  private readonly large: Array<{ x: number; y: number; r: number }> = [];
  private readonly buckets = new Map<number, Array<{ x: number; y: number; r: number }>>();

  constructor(cellSize: number = 28) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
    this.largeThreshold = cellSize * 0.75;
  }

  private key(gx: number, gy: number): number {
    return ((gx + 2048) << 13) ^ (gy + 2048);
  }

  overlaps(x: number, y: number, r: number, padding: number = 0): boolean {
    const extra = r + padding;
    for (let i = 0; i < this.large.length; i++) {
      const item = this.large[i]!;
      const minD = item.r + extra;
      const dx = item.x - x;
      const dy = item.y - y;
      if (dx * dx + dy * dy < minD * minD) return true;
    }
    if (this.maxSmallR === 0) return false;
    const inv = this.invCellSize;
    const reach = extra + this.maxSmallR;
    const minGx = Math.floor((x - reach) * inv);
    const maxGx = Math.floor((x + reach) * inv);
    const minGy = Math.floor((y - reach) * inv);
    const maxGy = Math.floor((y + reach) * inv);

    for (let gy = minGy; gy <= maxGy; gy++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        const list = this.buckets.get(this.key(gx, gy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const item = list[i]!;
          const minD = item.r + extra;
          const dx = item.x - x;
          const dy = item.y - y;
          if (dx * dx + dy * dy < minD * minD) return true;
        }
      }
    }
    return false;
  }

  insert(x: number, y: number, r: number): void {
    if (r > this.largeThreshold) {
      this.large.push({ x, y, r });
      return;
    }
    if (r > this.maxSmallR) this.maxSmallR = r;
    const gx = Math.floor(x * this.invCellSize);
    const gy = Math.floor(y * this.invCellSize);
    const k = this.key(gx, gy);
    let list = this.buckets.get(k);
    if (!list) {
      list = [];
      this.buckets.set(k, list);
    }
    list.push({ x, y, r });
  }
}
