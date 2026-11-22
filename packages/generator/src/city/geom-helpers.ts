export type Pt = [number, number];

export function polygonSignedArea(pts: ReadonlyArray<Pt>): number {
  let area = 0;
  for (let i = 0, n = pts.length, j = n - 1; i < n; j = i++) {
    area += pts[j]![0] * pts[i]![1] - pts[i]![0] * pts[j]![1];
  }
  return area * 0.5;
}

export function ensureWinding(pts: ReadonlyArray<Pt>, wantCcw: boolean): Pt[] {
  const copy: Pt[] = pts.map((p) => [p[0], p[1]]);
  const area = polygonSignedArea(copy);
  if ((area > 0) !== wantCcw) {
    copy.reverse();
  }
  return copy;
}

export function ensureClosedUniqueRing(pts: ReadonlyArray<Pt>, minArea: number = 1.0): Pt[] | null {
  const clean: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
    const prev = clean[clean.length - 1];
    if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1]) >= 0.25) {
      clean.push([p[0], p[1]]);
    }
  }
  if (clean.length >= 2) {
    const first = clean[0]!;
    const last = clean[clean.length - 1]!;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.25) {
      clean.pop();
    }
  }
  if (clean.length < 3) return null;
  const area = polygonSignedArea(clean);
  if (Math.abs(area) < minArea) return null;
  if (area < 0) clean.reverse();
  return clean;
}

export function polygonCentroid(pts: ReadonlyArray<Pt>): Pt {
  const n = pts.length;
  if (n === 0) return [0, 0];
  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const x0 = pts[j]![0];
    const y0 = pts[j]![1];
    const x1 = pts[i]![0];
    const y1 = pts[i]![1];
    const cross = x0 * y1 - x1 * y0;
    area2 += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(area2) < 1e-4) {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p[0];
      sy += p[1];
    }
    return [sx / n, sy / n];
  }
  return [cx / (3 * area2), cy / (3 * area2)];
}

export function pointInPoly(x: number, y: number, ring: ReadonlyArray<Pt>): boolean {
  const n = ring.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i]![0];
    const yi = ring[i]![1];
    const xj = ring[j]![0];
    const yj = ring[j]![1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function ringBbox(pts: ReadonlyArray<Pt>): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

/** Sutherland-Hodgman polygon clip against axis-aligned box [-bound, bound]^2. */
export function clipRingToSquareBox(pts: ReadonlyArray<Pt>, bound: number): Pt[] {
  let out: Pt[] = pts.map((p) => [p[0], p[1]]);
  const clipEdge = (
    poly: Pt[],
    inside: (p: Pt) => boolean,
    intersect: (a: Pt, b: Pt) => Pt,
  ): Pt[] => {
    if (poly.length === 0) return [];
    const res: Pt[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const aIn = inside(a);
      const bIn = inside(b);
      if (aIn && bIn) {
        res.push(b);
      } else if (aIn && !bIn) {
        res.push(intersect(a, b));
      } else if (!aIn && bIn) {
        res.push(intersect(a, b), b);
      }
    }
    return res;
  };

  out = clipEdge(
    out,
    (p) => p[0] >= -bound,
    (a, b) => {
      const t = (-bound - a[0]) / (b[0] - a[0] || 1e-9);
      return [-bound, a[1] + t * (b[1] - a[1])];
    },
  );
  out = clipEdge(
    out,
    (p) => p[0] <= bound,
    (a, b) => {
      const t = (bound - a[0]) / (b[0] - a[0] || 1e-9);
      return [bound, a[1] + t * (b[1] - a[1])];
    },
  );
  out = clipEdge(
    out,
    (p) => p[1] >= -bound,
    (a, b) => {
      const t = (-bound - a[1]) / (b[1] - a[1] || 1e-9);
      return [a[0] + t * (b[0] - a[0]), -bound];
    },
  );
  out = clipEdge(
    out,
    (p) => p[1] <= bound,
    (a, b) => {
      const t = (bound - a[1]) / (b[1] - a[1] || 1e-9);
      return [a[0] + t * (b[0] - a[0]), bound];
    },
  );
  return out;
}

export function rotateTranslate(
  localPts: ReadonlyArray<Pt>,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return localPts.map(([lx, ly]) => [cx + lx * c - ly * s, cy + lx * s + ly * c]);
}

export function rectPoly(w: number, h: number, angleRad: number, cx: number, cy: number): Pt[] {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const hwc = hw * c;
  const hws = hw * s;
  const hhc = hh * c;
  const hhs = hh * s;
  return [
    [cx - hwc + hhs, cy - hws - hhc],
    [cx + hwc + hhs, cy + hws - hhc],
    [cx + hwc - hhs, cy + hws + hhc],
    [cx - hwc - hhs, cy - hws + hhc],
  ];
}

export function trapezoidPoly(
  wBottom: number,
  wTop: number,
  h: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const hb = wBottom * 0.5;
  const ht = wTop * 0.5;
  const hh = h * 0.5;
  return rotateTranslate(
    [
      [-hb, -hh],
      [hb, -hh],
      [ht, hh],
      [-ht, hh],
    ],
    angleRad,
    cx,
    cy,
  );
}

export function regularPoly(
  sides: number,
  radius: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i < sides; i++) {
    const a = angleRad + (i / sides) * Math.PI * 2;
    pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius]);
  }
  return pts;
}

export function ellipsePoly(
  rx: number,
  ry: number,
  segments: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const local: Pt[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    local.push([Math.cos(a) * rx, Math.sin(a) * ry]);
  }
  return rotateTranslate(local, angleRad, cx, cy);
}

export function lShapePoly(
  w: number,
  h: number,
  armFracX: number,
  armFracY: number,
  angleRad: number,
  cx: number,
  cy: number,
): Pt[] {
  const hw = w * 0.5;
  const hh = h * 0.5;
  const cutX = -hw + w * armFracX;
  const cutY = -hh + h * armFracY;
  return rotateTranslate(
    [
      [-hw, -hh],
      [hw, -hh],
      [hw, cutY],
      [cutX, cutY],
      [cutX, hh],
      [-hw, hh],
    ],
    angleRad,
    cx,
    cy,
  );
}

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
