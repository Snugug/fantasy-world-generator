//! Exact geometric polyline clippers (outside arbitrary polygon, circle, and convex hull)
//! and C1 cosine-bell hub deflection matching `c71a779d` `clip-polyline-outside-{polygon,convex}.ts`.

use crate::math::len2;

const STATION_ROUTE_PAD_M: f64 = 4.0;

pub fn poly_bbox(pts: &[[f64; 2]]) -> [f64; 4] {
    let (mut x0, mut y0, mut x1, mut y1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &[x, y] in pts {
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    [x0, y0, x1, y1]
}

pub fn point_in_ring(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let n = ring.len();
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let (a, b) = (ring[i], ring[j]);
        if ((a[1] > p[1]) != (b[1] > p[1]))
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn push_kept(cur: &mut Vec<[f64; 2]>, p: [f64; 2]) {
    if let Some(&prev) = cur.last() {
        if (p[0] - prev[0]).abs() + (p[1] - prev[1]).abs() <= 1e-6 {
            return;
        }
    }
    cur.push(p);
}

fn flush_kept(cur: &mut Vec<[f64; 2]>, runs: &mut Vec<Vec<[f64; 2]>>) {
    if cur.len() >= 2 {
        runs.push(std::mem::take(cur));
    } else {
        cur.clear();
    }
}

fn ring_crossings_along_segment(a: [f64; 2], dx: f64, dy: f64, ring: &[[f64; 2]]) -> Vec<f64> {
    let n = ring.len();
    let mut ts = vec![0.0, 1.0];
    let mut j = n.saturating_sub(1);
    for k in 0..n {
        let (p, q) = (ring[j], ring[k]);
        let (ex, ey) = (q[0] - p[0], q[1] - p[1]);
        let denom = dx * ey - dy * ex;
        if denom.abs() >= 1e-12 {
            let (rx, ry) = (p[0] - a[0], p[1] - a[1]);
            let t = (rx * ey - ry * ex) / denom;
            let u = (rx * dy - ry * dx) / denom;
            if t > 1e-6 && t < 1.0 - 1e-6 && (-1e-6..=1.0 + 1e-6).contains(&u) {
                ts.push(t);
            }
        }
        j = k;
    }
    ts.sort_by(|x, y| x.total_cmp(y));
    ts
}

/// Clips a polyline keeping ONLY portions strictly outside a simple closed polygon `ring`.
pub fn clip_polyline_outside_polygon(
    pts: &[[f64; 2]],
    ring: &[[f64; 2]],
    ring_box: [f64; 4],
) -> Vec<Vec<[f64; 2]>> {
    if pts.len() < 2 || ring.len() < 3 {
        return if pts.len() >= 2 { vec![pts.to_vec()] } else { Vec::new() };
    }
    let [r_min_x, r_min_y, r_max_x, r_max_y] = ring_box;
    let (mut runs, mut cur) = (Vec::new(), Vec::new());
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        if a[0].max(b[0]) < r_min_x || a[0].min(b[0]) > r_max_x || a[1].max(b[1]) < r_min_y || a[1].min(b[1]) > r_max_y {
            if cur.is_empty() { push_kept(&mut cur, a); }
            push_kept(&mut cur, b);
            continue;
        }
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let ts = ring_crossings_along_segment(a, dx, dy, ring);
        for seg in ts.windows(2) {
            let (t0, t1) = (seg[0], seg[1]);
            if t1 - t0 < 1e-6 { continue; }
            let tm = (t0 + t1) * 0.5;
            if !point_in_ring([a[0] + dx * tm, a[1] + dy * tm], ring) {
                let p0 = [a[0] + dx * t0, a[1] + dy * t0];
                let p1 = [a[0] + dx * t1, a[1] + dy * t1];
                if let Some(&last) = cur.last() {
                    if len2(last[0] - p0[0], last[1] - p0[1]) > 0.25 {
                        flush_kept(&mut cur, &mut runs);
                    }
                }
                if cur.is_empty() { push_kept(&mut cur, p0); }
                push_kept(&mut cur, p1);
            } else {
                flush_kept(&mut cur, &mut runs);
            }
        }
    }
    flush_kept(&mut cur, &mut runs);
    runs
}

/// Clips a polyline keeping ONLY portions outside a convex polygon (Cyrus-Beck).
pub fn clip_polyline_outside_convex(pts: &[[f64; 2]], poly: &[[f64; 2]]) -> Vec<Vec<[f64; 2]>> {
    if pts.len() < 2 || poly.len() < 3 {
        return if pts.len() >= 2 { vec![pts.to_vec()] } else { Vec::new() };
    }
    let mut area = 0.0;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
        j = i;
    }
    let sign = if area >= 0.0 { 1.0 } else { -1.0 };
    let (mut runs, mut cur) = (Vec::new(), Vec::new());
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let (mut t0, mut t1) = (0.0_f64, 1.0_f64);
        let mut ej = poly.len() - 1;
        for ek in 0..poly.len() {
            if t0 > t1 { break; }
            let (p, q) = (poly[ej], poly[ek]);
            let (ex, ey) = (q[0] - p[0], q[1] - p[1]);
            let f0 = sign * (ex * (a[1] - p[1]) - ey * (a[0] - p[0]));
            let df = sign * (ex * dy - ey * dx);
            if df.abs() < 1e-12 {
                if f0 < 0.0 { t1 = -1.0; }
            } else if df > 0.0 {
                t0 = t0.max(-f0 / df);
            } else {
                t1 = t1.min(-f0 / df);
            }
            ej = ek;
        }
        if t0 >= t1 {
            if cur.is_empty() { push_kept(&mut cur, a); }
            push_kept(&mut cur, b);
            continue;
        }
        if t0 > 0.0 {
            if cur.is_empty() { push_kept(&mut cur, a); }
            push_kept(&mut cur, [a[0] + dx * t0, a[1] + dy * t0]);
        }
        flush_kept(&mut cur, &mut runs);
        if t1 < 1.0 {
            push_kept(&mut cur, [a[0] + dx * t1, a[1] + dy * t1]);
            push_kept(&mut cur, b);
        }
    }
    flush_kept(&mut cur, &mut runs);
    runs
}

/// Clips a polyline keeping ONLY portions strictly outside circle `(cx, cy, r)`.
pub fn clip_polyline_outside_circle(pts: &[[f64; 2]], cx: f64, cy: f64, r: f64) -> Vec<Vec<[f64; 2]>> {
    if pts.len() < 2 || r <= 0.0 {
        return if pts.len() >= 2 { vec![pts.to_vec()] } else { Vec::new() };
    }
    let r2 = r * r;
    let (mut runs, mut cur) = (Vec::new(), Vec::new());
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let (ax, ay, bx, by) = (a[0] - cx, a[1] - cy, b[0] - cx, b[1] - cy);
        let (a_out, b_out) = (ax * ax + ay * ay >= r2, bx * bx + by * by >= r2);
        let (dx, dy) = (bx - ax, by - ay);
        let aa = dx * dx + dy * dy;
        if aa < 1e-9 { continue; }
        let bb = 2.0 * (ax * dx + ay * dy);
        let cc = ax * ax + ay * ay - r2;
        let disc = bb * bb - 4.0 * aa * cc;
        if disc <= 0.0 {
            if a_out && b_out {
                if cur.is_empty() { push_kept(&mut cur, a); }
                push_kept(&mut cur, b);
            } else {
                flush_kept(&mut cur, &mut runs);
            }
            continue;
        }
        let sq = disc.sqrt();
        let (t0, t1) = ((-bb - sq) / (2.0 * aa), (-bb + sq) / (2.0 * aa));
        if t1 <= 0.0 || t0 >= 1.0 {
            if a_out && b_out {
                if cur.is_empty() { push_kept(&mut cur, a); }
                push_kept(&mut cur, b);
            } else {
                flush_kept(&mut cur, &mut runs);
            }
        } else if t0 <= 0.0 && t1 >= 1.0 {
            flush_kept(&mut cur, &mut runs);
        } else if t0 > 0.0 && t1 < 1.0 {
            if cur.is_empty() { push_kept(&mut cur, a); }
            push_kept(&mut cur, [a[0] + dx * t0, a[1] + dy * t0]);
            flush_kept(&mut cur, &mut runs);
            push_kept(&mut cur, [a[0] + dx * t1, a[1] + dy * t1]);
            push_kept(&mut cur, b);
        } else if t0 > 0.0 {
            if cur.is_empty() { push_kept(&mut cur, a); }
            push_kept(&mut cur, [a[0] + dx * t0, a[1] + dy * t0]);
            flush_kept(&mut cur, &mut runs);
        } else {
            flush_kept(&mut cur, &mut runs);
            push_kept(&mut cur, [a[0] + dx * t1, a[1] + dy * t1]);
            push_kept(&mut cur, b);
        }
    }
    flush_kept(&mut cur, &mut runs);
    runs
}

pub fn min_dist_sq_polyline_to_point(pts: &[[f64; 2]], px: f64, py: f64) -> f64 {
    let mut best = f64::INFINITY;
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let l2 = dx * dx + dy * dy;
        let u = if l2 > 1e-9 { (((px - a[0]) * dx + (py - a[1]) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
        let d2 = (px - (a[0] + u * dx)).powi(2) + (py - (a[1] + u * dy)).powi(2);
        if d2 < best { best = d2; }
    }
    best
}

/// Smooth C1 cosine-bell diffeomorphism with adaptive segment subdivision inside `origin ± deflect_r`.
pub fn deflect_polyline_to_hub(
    pts: &[[f64; 2]],
    origin_x: f64,
    origin_y: f64,
    shift_x: f64,
    shift_y: f64,
    deflect_r: f64,
    max_step: f64,
) -> Vec<[f64; 2]> {
    if pts.len() < 2 || deflect_r <= 0.0 {
        return pts.to_vec();
    }
    let step = max_step.max(1e-3);
    let mut sub = Vec::with_capacity(pts.len() + 16);
    sub.push(pts[0]);
    for win in pts.windows(2) {
        let (a, b) = (win[0], win[1]);
        if a[0].max(b[0]) >= origin_x - deflect_r
            && a[0].min(b[0]) <= origin_x + deflect_r
            && a[1].max(b[1]) >= origin_y - deflect_r
            && a[1].min(b[1]) <= origin_y + deflect_r
        {
            let steps = (len2(b[0] - a[0], b[1] - a[1]) / step).ceil().clamp(1.0, 48.0) as usize;
            for s in 1..=steps {
                let t = s as f64 / steps as f64;
                sub.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            }
        } else {
            sub.push(b);
        }
    }
    for p in &mut sub {
        let r = len2(p[0] - origin_x, p[1] - origin_y);
        if r < deflect_r {
            let w = 0.5 * (1.0 + (std::f64::consts::PI * r / deflect_r).cos());
            p[0] += w * shift_x;
            p[1] += w * shift_y;
        }
    }
    sub
}

/// Expands a station footprint polygon outward by `4 m * sqrt(2)` fence pad into target coordinates.
pub fn fenced_station_outline(outline_m: &[[f64; 2]], origin_x: f64, origin_y: f64, scale: f64) -> Option<Vec<[f64; 2]>> {
    if outline_m.len() < 3 {
        return None;
    }
    let inv_n = 1.0 / outline_m.len() as f64;
    let (mut mx, mut my) = (0.0, 0.0);
    for &[x, y] in outline_m {
        mx += x * inv_n;
        my += y * inv_n;
    }
    let pad = STATION_ROUTE_PAD_M * std::f64::consts::SQRT_2;
    Some(
        outline_m
            .iter()
            .map(|&[x, y]| {
                let d = len2(x - mx, y - my);
                let k = if d > 1e-9 { (d + pad) / d } else { 1.0 };
                [origin_x + (mx + (x - mx) * k) * scale, origin_y - (my + (y - my) * k) * scale]
            })
            .collect(),
    )
}
