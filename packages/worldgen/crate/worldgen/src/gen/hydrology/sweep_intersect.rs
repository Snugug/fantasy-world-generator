//! Exact O(n log n) X-interval sweep-line segment intersection and vertex proximity queries
//! replacing O(n²) nested loops in bank cleanup, centerline pruning, and neck-cutoff excision.
//! Every query returns the exact lexicographically earliest `(i, j)` pair identical to brute-force scan.

use super::bank_cleanup::proper_or_touch_intersect;
use super::terrain_surface::{segment_intersection, segments_cross, HydroSurface};
use crate::gen::spline::Point2D;

#[derive(Clone, Copy)]
struct SegBox {
    idx: usize,
    min_x: f64,
    max_x: f64,
    min_y: f64,
    max_y: f64,
}

#[inline]
fn build_open_boxes(pts: &[Point2D]) -> Vec<SegBox> {
    let m = pts.len().saturating_sub(1);
    let mut boxes = Vec::with_capacity(m);
    for i in 0..m {
        let a = pts[i];
        let b = pts[i + 1];
        boxes.push(SegBox {
            idx: i,
            min_x: a[0].min(b[0]),
            max_x: a[0].max(b[0]),
            min_y: a[1].min(b[1]),
            max_y: a[1].max(b[1]),
        });
    }
    boxes.sort_unstable_by(|u, v| u.min_x.total_cmp(&v.min_x));
    boxes
}

#[inline]
fn build_ring_boxes(ring: &[Point2D]) -> Vec<SegBox> {
    let n = ring.len();
    let mut boxes = Vec::with_capacity(n);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        boxes.push(SegBox {
            idx: i,
            min_x: a[0].min(b[0]),
            max_x: a[0].max(b[0]),
            min_y: a[1].min(b[1]),
            max_y: a[1].max(b[1]),
        });
    }
    boxes.sort_unstable_by(|u, v| u.min_x.total_cmp(&v.min_x));
    boxes
}

/// Lexicographically earliest `(i, j, t, ip)` non-adjacent intersection on open polyline `pts`.
pub fn find_first_open_intersection(pts: &[Point2D]) -> Option<(usize, usize, f64, Point2D)> {
    let m = pts.len().saturating_sub(1);
    if m < 3 {
        return None;
    }
    let boxes = build_open_boxes(pts);
    let mut best: Option<(usize, usize, f64, Point2D)> = None;
    for a_pos in 0..m {
        let ba = boxes[a_pos];
        for bb in &boxes[(a_pos + 1)..m] {
            if bb.min_x > ba.max_x {
                break;
            }
            if bb.max_y < ba.min_y || bb.min_y > ba.max_y {
                continue;
            }
            let (i, j) = if ba.idx < bb.idx { (ba.idx, bb.idx) } else { (bb.idx, ba.idx) };
            if j <= i + 1 {
                continue;
            }
            if let Some((bi, bj, _, _)) = best {
                if (i, j) >= (bi, bj) {
                    continue;
                }
            }
            if let Some((t, ip)) = segment_intersection(pts[i], pts[i + 1], pts[j], pts[j + 1]) {
                best = Some((i, j, t, ip));
            }
        }
    }
    best
}

/// Lexicographically earliest `(i, j)` strictly interior self-crossing on open polyline `pts`.
pub fn find_first_open_crossing(pts: &[Point2D]) -> Option<(usize, usize)> {
    let m = pts.len().saturating_sub(1);
    if m < 3 {
        return None;
    }
    let boxes = build_open_boxes(pts);
    let mut best: Option<(usize, usize)> = None;
    for a_pos in 0..m {
        let ba = boxes[a_pos];
        for bb in &boxes[(a_pos + 1)..m] {
            if bb.min_x > ba.max_x {
                break;
            }
            if bb.max_y < ba.min_y || bb.min_y > ba.max_y {
                continue;
            }
            let (i, j) = if ba.idx < bb.idx { (ba.idx, bb.idx) } else { (bb.idx, ba.idx) };
            if j <= i + 1 {
                continue;
            }
            if let Some((bi, bj)) = best {
                if (i, j) >= (bi, bj) {
                    continue;
                }
            }
            if segments_cross(pts[i], pts[i + 1], pts[j], pts[j + 1]) {
                best = Some((i, j));
            }
        }
    }
    best
}

/// Lexicographically earliest `(i, j, t, ip)` proper/touching self-intersection on closed ring `ring`.
pub fn find_first_ring_intersection(ring: &[Point2D]) -> Option<(usize, usize, f64, Point2D)> {
    let n = ring.len();
    if n < 4 {
        return None;
    }
    let boxes = build_ring_boxes(ring);
    let mut best: Option<(usize, usize, f64, Point2D)> = None;
    for a_pos in 0..n {
        let ba = boxes[a_pos];
        for bb in &boxes[(a_pos + 1)..n] {
            if bb.min_x > ba.max_x {
                break;
            }
            if bb.max_y < ba.min_y || bb.min_y > ba.max_y {
                continue;
            }
            let (i, j) = if ba.idx < bb.idx { (ba.idx, bb.idx) } else { (bb.idx, ba.idx) };
            if j <= i + 1 || (i == 0 && j == n - 1) {
                continue;
            }
            if let Some((bi, bj, _, _)) = best {
                if (i, j) >= (bi, bj) {
                    continue;
                }
            }
            if let Some((t, ip)) = proper_or_touch_intersect(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]) {
                best = Some((i, j, t, ip));
            }
        }
    }
    best
}

/// Exact count of non-adjacent proper/touching self-intersections on closed ring `q`.
pub fn count_ring_intersections_sweep(q: &[Point2D]) -> usize {
    let n = q.len();
    if n < 4 {
        return 0;
    }
    let boxes = build_ring_boxes(q);
    let mut count = 0usize;
    for a_pos in 0..n {
        let ba = boxes[a_pos];
        for bb in &boxes[(a_pos + 1)..n] {
            if bb.min_x > ba.max_x {
                break;
            }
            if bb.max_y < ba.min_y || bb.min_y > ba.max_y {
                continue;
            }
            let (i, j) = if ba.idx < bb.idx { (ba.idx, bb.idx) } else { (bb.idx, ba.idx) };
            if j <= i + 1 || (i == 0 && j == n - 1) {
                continue;
            }
            if proper_or_touch_intersect(q[i], q[(i + 1) % n], q[j], q[(j + 1) % n]).is_some() {
                count += 1;
            }
        }
    }
    count
}

/// Lexicographically earliest `(i, j)` edge intersection between two open polylines `left` and `right`.
pub fn find_first_bipartite_open_crossing(left: &[Point2D], right: &[Point2D]) -> Option<(usize, usize)> {
    if left.len() < 2 || right.len() < 2 {
        return None;
    }
    let bl = build_open_boxes(left);
    let br = build_open_boxes(right);
    let mut best: Option<(usize, usize)> = None;
    let mut r_start = 0usize;
    for la in &bl {
        while r_start < br.len() && br[r_start].max_x < la.min_x {
            r_start += 1;
        }
        for rb in &br[r_start..] {
            if rb.min_x > la.max_x {
                break;
            }
            if rb.max_x < la.min_x || rb.max_y < la.min_y || rb.min_y > la.max_y {
                continue;
            }
            if let Some((bi, bj)) = best {
                if (la.idx, rb.idx) >= (bi, bj) {
                    continue;
                }
            }
            if segment_intersection(left[la.idx], left[la.idx + 1], right[rb.idx], right[rb.idx + 1]).is_some() {
                best = Some((la.idx, rb.idx));
            }
        }
    }
    best
}

/// True iff any edge of closed ring `a` intersects any edge of closed ring `b`.
pub fn rings_edges_intersect_sweep(a: &[Point2D], b: &[Point2D]) -> bool {
    if a.len() < 3 || b.len() < 3 {
        return false;
    }
    let ba = build_ring_boxes(a);
    let bb = build_ring_boxes(b);
    let na = a.len();
    let nb = b.len();
    let mut b_start = 0usize;
    for ea in &ba {
        while b_start < bb.len() && bb[b_start].max_x < ea.min_x {
            b_start += 1;
        }
        for eb in &bb[b_start..] {
            if eb.min_x > ea.max_x {
                break;
            }
            if eb.max_x < ea.min_x || eb.max_y < ea.min_y || eb.min_y > ea.max_y {
                continue;
            }
            if segment_intersection(a[ea.idx], a[(ea.idx + 1) % na], b[eb.idx], b[(eb.idx + 1) % nb]).is_some() {
                return true;
            }
        }
    }
    false
}

/// Exact lexicographically earliest `(i, j)` (`1 <= i`, `j >= i + min_sep`, `j < n - 1`) with
/// `surf.dist_m(pts[i], pts[j]) < cut_m(i)`, using X-sorted vertex sweep bounded by `max_cut_m`.
pub fn find_first_neck_pinch(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    cutoff_scale: f64,
    min_sep: usize,
    tail_excl_m: f64,
) -> Option<(usize, usize)> {
    let n = pts.len();
    if n < min_sep + 3 {
        return None;
    }
    let max_cut_m = 1450.0_f64;
    let mut max_abs_lat = 0.0_f64;
    for p in &pts[1..(n - 1)] {
        max_abs_lat = max_abs_lat.max(p[1].abs());
    }
    let m_lon_min = surf.m_per_deg_lon(max_abs_lat);
    let m_lat = surf.m_per_deg_lat;
    let max_dx_deg = max_cut_m / m_lon_min + 1e-6;
    let max_dy_deg = max_cut_m / m_lat + 1e-6;

    let mut cum_s = vec![0.0_f64; n];
    for i in 1..n {
        cum_s[i] = cum_s[i - 1] + surf.dist_m(pts[i - 1], pts[i]);
    }
    let total_s = cum_s[n - 1];
    let mut cut_by_i = vec![0.0_f64; n];
    for i in 1..(n - 1) {
        let ds_loc = surf.dist_m(pts[i - 1], pts[i + 1]) * 0.5;
        let base_cut = (widths[i] * cutoff_scale).max(ds_loc * 2.1);
        cut_by_i[i] = base_cut.clamp(460.0, max_cut_m);
    }

    let mut order: Vec<usize> = (1..(n - 1)).collect();
    order.sort_unstable_by(|&u, &v| pts[u][0].total_cmp(&pts[v][0]));

    let mut best: Option<(usize, usize)> = None;
    let m = order.len();
    for a_pos in 0..m {
        let u = order[a_pos];
        let ux = pts[u][0];
        let uy = pts[u][1];
        for &v in &order[(a_pos + 1)..m] {
            if pts[v][0] - ux > max_dx_deg {
                break;
            }
            if (pts[v][1] - uy).abs() > max_dy_deg {
                continue;
            }
            let (i, j) = if u < v { (u, v) } else { (v, u) };
            if j < i + min_sep || (tail_excl_m > 0.0 && total_s - cum_s[j] < tail_excl_m) {
                continue;
            }
            if let Some((bi, bj)) = best {
                if (i, j) >= (bi, bj) {
                    continue;
                }
            }
            let neck_d = surf.dist_m(pts[i], pts[j]);
            let loop_arc = cum_s[j] - cum_s[i];
            // Only pinch off genuine mature horseshoe loops (`arc / neck >= 2.55`), never shallow bends!
            if neck_d < cut_by_i[i] && loop_arc >= (neck_d * 2.55).max(1450.0) {
                best = Some((i, j));
            }
        }
    }
    best
}
