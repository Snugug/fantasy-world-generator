// `Pt`, `polygonSignedArea`, `ensureWinding`, `ensureClosedUniqueRing`, `polygonCentroid`, `pointInPoly` and what goes with them.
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
