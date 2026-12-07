//! Port of packages/generator/src/spline.ts.

use fmg_js::math::hypot2;
use fmg_js::{max, round};

pub type Point2D = [f64; 2];

fn knot_step(a: Point2D, b: Point2D) -> f64 {
    let d = hypot2(b[0] - a[0], b[1] - a[1]);
    max(1e-4, d.sqrt())
}

fn eval_barry_goldman(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D, u: f64) -> Point2D {
    let t0 = 0.0;
    let t1 = t0 + knot_step(p0, p1);
    let t2 = t1 + knot_step(p1, p2);
    let t3 = t2 + knot_step(p2, p3);

    let t = t1 + (t2 - t1) * u;

    let d10 = t1 - t0;
    let d21 = t2 - t1;
    let d32 = t3 - t2;
    let d20 = t2 - t0;
    let d31 = t3 - t1;

    let a1x = ((t1 - t) / d10) * p0[0] + ((t - t0) / d10) * p1[0];
    let a1y = ((t1 - t) / d10) * p0[1] + ((t - t0) / d10) * p1[1];

    let a2x = ((t2 - t) / d21) * p1[0] + ((t - t1) / d21) * p2[0];
    let a2y = ((t2 - t) / d21) * p1[1] + ((t - t1) / d21) * p2[1];

    let a3x = ((t3 - t) / d32) * p2[0] + ((t - t2) / d32) * p3[0];
    let a3y = ((t3 - t) / d32) * p2[1] + ((t - t2) / d32) * p3[1];

    let b1x = ((t2 - t) / d20) * a1x + ((t - t0) / d20) * a2x;
    let b1y = ((t2 - t) / d20) * a1y + ((t - t0) / d20) * a2y;

    let b2x = ((t3 - t) / d31) * a2x + ((t - t1) / d31) * a3x;
    let b2y = ((t3 - t) / d31) * a2y + ((t - t1) / d31) * a3y;

    let cx = ((t2 - t) / d21) * b1x + ((t - t1) / d21) * b2x;
    let cy = ((t2 - t) / d21) * b1y + ((t - t1) / d21) * b2y;

    [cx, cy]
}

/// Samples each span `[points[i] .. points[i+1]]` of an open centripetal Catmull-Rom curve.
pub fn sample_centripetal_catmull_rom_spans(points: &[Point2D], subdivisions_per_segment: f64) -> Vec<Vec<Point2D>> {
    let n = points.len();
    if n < 2 {
        return Vec::new();
    }
    let subs = max(1.0, round(subdivisions_per_segment)) as usize;

    let p_start: Point2D = [2.0 * points[0][0] - points[1][0], 2.0 * points[0][1] - points[1][1]];
    let p_end: Point2D = [2.0 * points[n - 1][0] - points[n - 2][0], 2.0 * points[n - 1][1] - points[n - 2][1]];

    let mut spans = Vec::with_capacity(n - 1);
    for i in 0..n - 1 {
        let p0 = if i == 0 { p_start } else { points[i - 1] };
        let p1 = points[i];
        let p2 = points[i + 1];
        let p3 = if i + 2 < n { points[i + 2] } else { p_end };

        let mut span: Vec<Point2D> = Vec::with_capacity(subs + 1);
        span.push([p1[0], p1[1]]);
        for s in 1..subs {
            span.push(eval_barry_goldman(p0, p1, p2, p3, s as f64 / subs as f64));
        }
        span.push([p2[0], p2[1]]);
        spans.push(span);
    }
    spans
}

/// Samples a 2D centripetal Catmull-Rom cubic spline (`alpha = 0.5`).
pub fn sample_centripetal_catmull_rom(points: &[Point2D], subdivisions_per_segment: f64, closed: bool) -> Vec<Point2D> {
    if points.is_empty() {
        return Vec::new();
    }
    if points.len() == 1 {
        return vec![[points[0][0], points[0][1]]];
    }
    let subs = max(1.0, round(subdivisions_per_segment));

    if !closed {
        let spans = sample_centripetal_catmull_rom_spans(points, subs);
        let mut out: Vec<Point2D> = vec![[points[0][0], points[0][1]]];
        for span in &spans {
            out.extend_from_slice(&span[1..]);
        }
        return out;
    }

    let mut m = points.len();
    let first = points[0];
    let last = points[m - 1];
    if m >= 2 && hypot2(first[0] - last[0], first[1] - last[1]) <= 1e-9 {
        m -= 1;
    }
    if m < 3 {
        let mut copy: Vec<Point2D> = points[..m].to_vec();
        if !copy.is_empty() {
            copy.push(copy[0]);
        }
        return copy;
    }

    let subs = subs as usize;
    let mut out: Vec<Point2D> = Vec::with_capacity(m * subs + 1);
    for i in 0..m {
        let p0 = points[(i + m - 1) % m];
        let p1 = points[i];
        let p2 = points[(i + 1) % m];
        let p3 = points[(i + 2) % m];

        out.push([p1[0], p1[1]]);
        for s in 1..subs {
            out.push(eval_barry_goldman(p0, p1, p2, p3, s as f64 / subs as f64));
        }
    }
    out.push(out[0]);
    out
}

/// `chaikinSmoothOpen(points, passes = 2)`.
pub fn chaikin_smooth_open(points: &[Point2D], passes: u32) -> Vec<Point2D> {
    if points.len() <= 2 || passes == 0 {
        return points.to_vec();
    }
    let mut cur: Vec<Point2D> = points.to_vec();
    for _ in 0..passes {
        let mut next: Vec<Point2D> = Vec::with_capacity(cur.len() * 2);
        next.push(cur[0]);
        for i in 0..cur.len() - 1 {
            let p0 = cur[i];
            let p1 = cur[i + 1];
            if i > 0 {
                next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
            }
            if i < cur.len() - 2 {
                next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
            }
        }
        next.push(cur[cur.len() - 1]);
        cur = next;
    }
    cur
}

/// `chaikinSmoothClosed(points, passes = 2)`.
pub fn chaikin_smooth_closed(points: &[Point2D], passes: u32) -> Vec<Point2D> {
    if points.is_empty() {
        return Vec::new();
    }
    let mut m = points.len();
    if m >= 2 && hypot2(points[0][0] - points[m - 1][0], points[0][1] - points[m - 1][1]) <= 1e-9 {
        m -= 1;
    }
    if m < 3 || passes == 0 {
        let mut copy: Vec<Point2D> = points[..m].to_vec();
        if !copy.is_empty() {
            copy.push(copy[0]);
        }
        return copy;
    }

    let mut cur: Vec<Point2D> = points[..m].to_vec();
    for _ in 0..passes {
        let len = cur.len();
        let mut next: Vec<Point2D> = Vec::with_capacity(len * 2);
        for i in 0..len {
            let p0 = cur[i];
            let p1 = cur[(i + 1) % len];
            next.push([0.75 * p0[0] + 0.25 * p1[0], 0.75 * p0[1] + 0.25 * p1[1]]);
            next.push([0.25 * p0[0] + 0.75 * p1[0], 0.25 * p0[1] + 0.75 * p1[1]]);
        }
        cur = next;
    }
    cur.push(cur[0]);
    cur
}
