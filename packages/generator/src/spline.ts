export type Point2D = [number, number];

function knotStep(a: Point2D, b: Point2D): number {
  const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return Math.max(1e-4, Math.sqrt(d));
}

function evalBarryGoldman(
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  u: number,
): Point2D {
  const t0 = 0;
  const t1 = t0 + knotStep(p0, p1);
  const t2 = t1 + knotStep(p1, p2);
  const t3 = t2 + knotStep(p2, p3);

  const t = t1 + (t2 - t1) * u;

  const d10 = t1 - t0;
  const d21 = t2 - t1;
  const d32 = t3 - t2;
  const d20 = t2 - t0;
  const d31 = t3 - t1;

  const a1x = ((t1 - t) / d10) * p0[0] + ((t - t0) / d10) * p1[0];
  const a1y = ((t1 - t) / d10) * p0[1] + ((t - t0) / d10) * p1[1];

  const a2x = ((t2 - t) / d21) * p1[0] + ((t - t1) / d21) * p2[0];
  const a2y = ((t2 - t) / d21) * p1[1] + ((t - t1) / d21) * p2[1];

  const a3x = ((t3 - t) / d32) * p2[0] + ((t - t2) / d32) * p3[0];
  const a3y = ((t3 - t) / d32) * p2[1] + ((t - t2) / d32) * p3[1];

  const b1x = ((t2 - t) / d20) * a1x + ((t - t0) / d20) * a2x;
  const b1y = ((t2 - t) / d20) * a1y + ((t - t0) / d20) * a2y;

  const b2x = ((t3 - t) / d31) * a2x + ((t - t1) / d31) * a3x;
  const b2y = ((t3 - t) / d31) * a2y + ((t - t1) / d31) * a3y;

  const cx = ((t2 - t) / d21) * b1x + ((t - t1) / d21) * b2x;
  const cy = ((t2 - t) / d21) * b1y + ((t - t1) / d21) * b2y;

  return [cx, cy];
}

/**
 * Samples each span `[points[i] .. points[i+1]]` of an open centripetal Catmull-Rom curve
 * (`alpha = 0.5`), returning an array of `points.length - 1` span polylines so callers can
 * validate terrain constraints per span and fall back cleanly if needed.
 */
export function sampleCentripetalCatmullRomSpans(
  points: ReadonlyArray<Point2D>,
  subdivisionsPerSegment: number,
): Array<Array<Point2D>> {
  const n = points.length;
  if (n < 2) return [];
  const subs = Math.max(1, Math.round(subdivisionsPerSegment));

  const pStart: Point2D = [
    2 * points[0]![0] - points[1]![0],
    2 * points[0]![1] - points[1]![1],
  ];
  const pEnd: Point2D = [
    2 * points[n - 1]![0] - points[n - 2]![0],
    2 * points[n - 1]![1] - points[n - 2]![1],
  ];

  const spans: Array<Array<Point2D>> = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = i === 0 ? pStart : points[i - 1]!;
    const p1 = points[i]!;
    const p2 = points[i + 1]!;
    const p3 = i + 2 < n ? points[i + 2]! : pEnd;

    const span: Array<Point2D> = [[p1[0], p1[1]]];
    for (let s = 1; s < subs; s++) {
      span.push(evalBarryGoldman(p0, p1, p2, p3, s / subs));
    }
    span.push([p2[0], p2[1]]);
    spans.push(span);
  }
  return spans;
}

/**
 * Samples a 2D centripetal Catmull-Rom cubic spline (`alpha = 0.5`).
 */
export function sampleCentripetalCatmullRom(
  points: ReadonlyArray<Point2D>,
  subdivisionsPerSegment: number,
  closed: boolean = false,
): Array<Point2D> {
  if (points.length === 0) return [];
  if (points.length === 1) return [[points[0]![0], points[0]![1]]];
  const subs = Math.max(1, Math.round(subdivisionsPerSegment));

  if (!closed) {
    const spans = sampleCentripetalCatmullRomSpans(points, subs);
    const out: Array<Point2D> = [[points[0]![0], points[0]![1]]];
    for (const span of spans) {
      for (let k = 1; k < span.length; k++) {
        out.push(span[k]!);
      }
    }
    return out;
  }

  let m = points.length;
  const first = points[0]!;
  const last = points[m - 1]!;
  if (m >= 2 && Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) {
    m -= 1;
  }
  if (m < 3) {
    const copy: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
    if (copy.length > 0) copy.push([copy[0]![0], copy[0]![1]]);
    return copy;
  }

  const out: Array<Point2D> = [];
  for (let i = 0; i < m; i++) {
    const p0 = points[(i - 1 + m) % m]!;
    const p1 = points[i]!;
    const p2 = points[(i + 1) % m]!;
    const p3 = points[(i + 2) % m]!;

    out.push([p1[0], p1[1]]);
    for (let s = 1; s < subs; s++) {
      out.push(evalBarryGoldman(p0, p1, p2, p3, s / subs));
    }
  }
  out.push([out[0]![0], out[0]![1]]);
  return out;
}

export function chaikinSmoothOpen(
  points: ReadonlyArray<Point2D>,
  passes: number = 2,
): Array<Point2D> {
  if (points.length <= 2 || passes <= 0) {
    return points.map((p) => [p[0], p[1]]);
  }
  let cur: Array<Point2D> = points.map((p) => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const next: Array<Point2D> = [[cur[0]![0], cur[0]![1]]];
    for (let i = 0; i < cur.length - 1; i++) {
      const p0 = cur[i]!;
      const p1 = cur[i + 1]!;
      if (i > 0) {
        next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      }
      if (i < cur.length - 2) {
        next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
      }
    }
    next.push([cur[cur.length - 1]![0], cur[cur.length - 1]![1]]);
    cur = next;
  }
  return cur;
}

export function chaikinSmoothClosed(
  points: ReadonlyArray<Point2D>,
  passes: number = 2,
): Array<Point2D> {
  if (points.length === 0) return [];
  let m = points.length;
  if (
    m >= 2 &&
    Math.hypot(points[0]![0] - points[m - 1]![0], points[0]![1] - points[m - 1]![1]) <= 1e-9
  ) {
    m -= 1;
  }
  if (m < 3 || passes <= 0) {
    const copy: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
    if (copy.length > 0) copy.push([copy[0]![0], copy[0]![1]]);
    return copy;
  }

  let cur: Array<Point2D> = points.slice(0, m).map((p) => [p[0], p[1]]);
  for (let pass = 0; pass < passes; pass++) {
    const next: Array<Point2D> = [];
    const len = cur.length;
    for (let i = 0; i < len; i++) {
      const p0 = cur[i]!;
      const p1 = cur[(i + 1) % len]!;
      next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
      next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
    }
    cur = next;
  }
  cur.push([cur[0]![0], cur[0]![1]]);
  return cur;
}
