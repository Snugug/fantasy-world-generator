//! City-local flat-ring geometry, polygon clipping, segment distance, and arc-length slicing
//! matching `packages/tiles/src/city-tile/local-poly-geom.ts`.

use crate::core::city_geometry::CITY_METER_SCALE;
use crate::core::geo::deg_to_rad;

#[derive(Clone, Debug)]
pub struct LocalWaterPoly {
    pub outer: Vec<f64>,
    pub holes: Vec<Vec<f64>>,
    pub min_x: f64,
    pub min_y: f64,
    pub max_x: f64,
    pub max_y: f64,
}

pub fn point_in_flat_poly(x: f64, y: f64, ring: &[f64]) -> bool {
    let n = ring.len() >> 1;
    if n < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let (xi, yi) = (ring[i * 2], ring[i * 2 + 1]);
        let (xj, yj) = (ring[j * 2], ring[j * 2 + 1]);
        if ((yi > y) != (yj > y)) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

#[inline]
pub fn dist_sq_point_to_segment(x: f64, y: f64, ax: f64, ay: f64, bx: f64, by: f64) -> f64 {
    let (dx, dy) = (bx - ax, by - ay);
    let l2 = dx * dx + dy * dy;
    let u = if l2 > 1e-9 { (((x - ax) * dx + (y - ay) * dy) / l2).clamp(0.0, 1.0) } else { 0.0 };
    let (px, py) = (ax + u * dx - x, ay + u * dy - y);
    px * px + py * py
}

pub fn dist_sq_point_to_flat_ring(x: f64, y: f64, ring: &[f64]) -> f64 {
    let n = ring.len() >> 1;
    let mut best = f64::INFINITY;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let d2 = dist_sq_point_to_segment(x, y, ring[j * 2], ring[j * 2 + 1], ring[i * 2], ring[i * 2 + 1]);
        if d2 < best { best = d2; }
        j = i;
    }
    best
}

#[allow(clippy::too_many_arguments)]
pub fn seg_seg_dist_sq(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> f64 {
    let d1 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    let d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
    if (d1 > 0.0 && d2 < 0.0) || (d1 < 0.0 && d2 > 0.0) {
        let d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
        let d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
        if (d3 > 0.0 && d4 < 0.0) || (d3 < 0.0 && d4 > 0.0) {
            return 0.0;
        }
    }
    dist_sq_point_to_segment(ax, ay, cx, cy, dx, dy)
        .min(dist_sq_point_to_segment(bx, by, cx, cy, dx, dy))
        .min(dist_sq_point_to_segment(cx, cy, ax, ay, bx, by))
        .min(dist_sq_point_to_segment(dx, dy, ax, ay, bx, by))
}

fn clip_ring_half_plane(pts: &[f64], axis: usize, bound: f64, keep_greater: bool) -> Vec<f64> {
    let n = pts.len() >> 1;
    if n < 3 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(pts.len());
    let inside = |x: f64, y: f64| {
        let v = if axis == 0 { x } else { y };
        if keep_greater { v >= bound } else { v <= bound }
    };
    let (mut px, mut py) = (pts[(n - 1) * 2], pts[(n - 1) * 2 + 1]);
    let mut p_in = inside(px, py);
    for i in 0..n {
        let (cx, cy) = (pts[i * 2], pts[i * 2 + 1]);
        let c_in = inside(cx, cy);
        if c_in != p_in {
            let (pv, cv) = if axis == 0 { (px, cx) } else { (py, cy) };
            let t = (bound - pv) / (cv - pv);
            out.push(px + (cx - px) * t);
            out.push(py + (cy - py) * t);
        }
        if c_in {
            out.push(cx);
            out.push(cy);
        }
        px = cx;
        py = cy;
        p_in = c_in;
    }
    out
}

pub fn clip_flat_ring_to_box(pts: &[f64], clip_r: f64) -> Option<Vec<f64>> {
    let cur = clip_ring_half_plane(pts, 0, -clip_r, true);
    let cur = clip_ring_half_plane(&cur, 0, clip_r, false);
    let cur = clip_ring_half_plane(&cur, 1, -clip_r, true);
    let cur = clip_ring_half_plane(&cur, 1, clip_r, false);
    (cur.len() >= 6).then_some(cur)
}

pub fn project_and_clip_ring(
    ring: &[[f64; 2]],
    origin_lon: f64,
    origin_lat: f64,
    planet_r: f64,
    clip_r: f64,
) -> Option<Vec<f64>> {
    let mut open_len = ring.len();
    if open_len >= 2 && ring[0] == ring[open_len - 1] {
        open_len -= 1;
    }
    if open_len < 3 {
        return None;
    }
    let m_per_deg_lat = planet_r * std::f64::consts::PI / 180.0;
    let m_per_deg_lon = m_per_deg_lat * deg_to_rad(origin_lat).cos().max(1e-4);
    let mut pts = Vec::with_capacity(open_len * 2);
    for &[lon, lat] in &ring[..open_len] {
        pts.push((lon - origin_lon) * m_per_deg_lon);
        pts.push((lat - origin_lat) * m_per_deg_lat);
    }
    clip_flat_ring_to_box(&pts, clip_r)
}

pub fn make_local_poly(outer: Vec<f64>, holes: Vec<Vec<f64>>) -> LocalWaterPoly {
    let (mut min_x, mut min_y, mut max_x, mut max_y) =
        (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for pair in outer.as_chunks::<2>().0 {
        min_x = min_x.min(pair[0]);
        min_y = min_y.min(pair[1]);
        max_x = max_x.max(pair[0]);
        max_y = max_y.max(pair[1]);
    }
    LocalWaterPoly { outer, holes, min_x, min_y, max_x, max_y }
}

pub fn flat_ring_abs_area(ring: &[f64]) -> f64 {
    let n = ring.len() >> 1;
    let mut area = 0.0;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        area += ring[j * 2] * ring[i * 2 + 1] - ring[i * 2] * ring[j * 2 + 1];
        j = i;
    }
    area.abs() * 0.5
}

pub fn dequantize_ring(raw: &[i16]) -> Option<LocalWaterPoly> {
    let n = raw.len() >> 1;
    if n < 3 {
        return None;
    }
    let mut outer = Vec::with_capacity(n * 2);
    for pair in raw.as_chunks::<2>().0 {
        outer.push(pair[0] as f64 / CITY_METER_SCALE);
        outer.push(pair[1] as f64 / CITY_METER_SCALE);
    }
    Some(make_local_poly(outer, Vec::new()))
}

#[inline]
pub fn is_clip_boundary_edge(ax: f64, ay: f64, bx: f64, by: f64, clip_r: f64) -> bool {
    let tol = 0.5;
    ((ax - clip_r).abs() < tol && (bx - clip_r).abs() < tol)
        || ((ax + clip_r).abs() < tol && (bx + clip_r).abs() < tol)
        || ((ay - clip_r).abs() < tol && (by - clip_r).abs() < tol)
        || ((ay + clip_r).abs() < tol && (by + clip_r).abs() < tol)
}

pub fn dist_sq_point_to_interior_edges(x: f64, y: f64, ring: &[f64], clip_r: f64) -> f64 {
    let n = ring.len() >> 1;
    let mut best = f64::INFINITY;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let (ax, ay, bx, by) = (ring[j * 2], ring[j * 2 + 1], ring[i * 2], ring[i * 2 + 1]);
        if !(clip_r > 0.0 && is_clip_boundary_edge(ax, ay, bx, by, clip_r)) {
            let d2 = dist_sq_point_to_segment(x, y, ax, ay, bx, by);
            if d2 < best { best = d2; }
        }
        j = i;
    }
    best
}

#[allow(clippy::too_many_arguments)]
pub fn segment_near_ring_edges(ax: f64, ay: f64, bx: f64, by: f64, ring: &[f64], pad_m: f64, clip_r: f64) -> bool {
    let pad2 = pad_m * pad_m;
    let (s_min_x, s_max_x) = (ax.min(bx) - pad_m, ax.max(bx) + pad_m);
    let (s_min_y, s_max_y) = (ay.min(by) - pad_m, ay.max(by) + pad_m);
    let n = ring.len() >> 1;
    let mut j = n.saturating_sub(1);
    for i in 0..n {
        let (ex0, ey0, ex1, ey1) = (ring[j * 2], ring[j * 2 + 1], ring[i * 2], ring[i * 2 + 1]);
        j = i;
        if clip_r > 0.0 && is_clip_boundary_edge(ex0, ey0, ex1, ey1, clip_r) { continue; }
        if ex0.max(ex1) < s_min_x || ex0.min(ex1) > s_max_x { continue; }
        if ey0.max(ey1) < s_min_y || ey0.min(ey1) > s_max_y { continue; }
        let d2 = seg_seg_dist_sq(ax, ay, bx, by, ex0, ey0, ex1, ey1);
        if if pad_m > 0.0 { d2 < pad2 } else { d2 <= 1e-12 } {
            return true;
        }
    }
    false
}

pub fn point_at_arc_length(run: &[[f64; 2]], cum: &[f64], s: f64) -> [f64; 2] {
    let n = run.len();
    if s <= 0.0 { return run[0]; }
    if s >= cum[n - 1] { return run[n - 1]; }
    let (mut lo, mut hi) = (0usize, n - 2);
    while lo < hi {
        let mid = (lo + hi + 1) >> 1;
        if cum[mid] <= s { lo = mid; } else { hi = mid - 1; }
    }
    let seg_len = (cum[lo + 1] - cum[lo]).max(1e-9);
    let t = ((s - cum[lo]) / seg_len).clamp(0.0, 1.0);
    [run[lo][0] + (run[lo + 1][0] - run[lo][0]) * t, run[lo][1] + (run[lo + 1][1] - run[lo][1]) * t]
}

pub fn slice_polyline_by_arc(run: &[[f64; 2]], cum: &[f64], s0: f64, s1: f64) -> Vec<[f64; 2]> {
    if s1 - s0 <= 1e-5 { return Vec::new(); }
    let mut out = vec![point_at_arc_length(run, cum, s0)];
    for i in 1..run.len().saturating_sub(1) {
        if cum[i] > s0 + 1e-5 && cum[i] < s1 - 1e-5 {
            out.push(run[i]);
        }
    }
    let end = point_at_arc_length(run, cum, s1);
    let prev = *out.last().unwrap();
    if (end[0] - prev[0]).abs() + (end[1] - prev[1]).abs() > 1e-5 {
        out.push(end);
    }
    if out.len() >= 2 { out } else { Vec::new() }
}

pub fn merge_intervals(mut raw: Vec<[f64; 2]>, gap_tol: f64) -> Vec<[f64; 2]> {
    if raw.len() <= 1 { return raw; }
    raw.sort_by(|a, b| a[0].total_cmp(&b[0]));
    let mut out = vec![raw[0]];
    for cur in raw.into_iter().skip(1) {
        let last = out.last_mut().unwrap();
        if cur[0] <= last[1] + gap_tol {
            last[1] = last[1].max(cur[1]);
        } else {
            out.push(cur);
        }
    }
    out
}

pub fn clamp_arc_outside(
    run: &[[f64; 2]],
    cum: &[f64],
    outer_s: f64,
    inner_s: f64,
    is_blocked: impl Fn(f64, f64) -> bool,
) -> f64 {
    let p = point_at_arc_length(run, cum, outer_s);
    if !is_blocked(p[0], p[1]) {
        return outer_s;
    }
    let (mut bad, mut good) = (outer_s, inner_s);
    for _ in 0..10 {
        let m = (bad + good) * 0.5;
        let pm = point_at_arc_length(run, cum, m);
        if is_blocked(pm[0], pm[1]) { bad = m; } else { good = m; }
    }
    good
}
