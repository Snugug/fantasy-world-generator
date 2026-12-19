//! Curvature-safe bank-offset cleanup, open-polyline swallowtail untangling, opposing-bank
//! separation, and strict post-`f32` simple-polygon validation for `RiverWaterPolygon` & lakes.

use super::bank_polygons::{ensure_ccw_with_blends, ring_signed_area};
use super::sweep_intersect::{
    count_ring_intersections_sweep, find_first_bipartite_open_crossing, find_first_open_intersection,
    find_first_ring_intersection, rings_edges_intersect_sweep,
};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Untangles any swallowtail self-intersection loop in an open bank polyline by splicing out the
/// crossed loop directly to its exact intersection point (interpolating `blends` in tandem).
pub fn untangle_open_polyline(pts: &mut Vec<Point2D>, blends: &mut Vec<f32>) {
    let mut guard = 0usize;
    while pts.len() >= 4 && guard < 48 {
        guard += 1;
        let Some((i, j, t, ip)) = find_first_open_intersection(pts) else { break };
        let b_ip = blends[i] + (blends[i + 1] - blends[i]) * (t as f32);
        pts.splice((i + 1)..=j, [ip]);
        blends.splice((i + 1)..=j, [b_ip]);
    }
}

/// Ensures `left_pts` and `right_pts` stay strictly on their respective sides of `center`
/// without crossing each other (separating any opposing-bank pinch back to minimum clearance).
pub fn separate_opposing_banks(
    surf: &HydroSurface<'_>,
    center: &[Point2D],
    left_pts: &mut Vec<Point2D>,
    left_b: &mut Vec<f32>,
    right_pts: &mut Vec<Point2D>,
    right_b: &mut Vec<f32>,
    min_half_w_m: f64,
) {
    let mut passes = 0usize;
    while passes < 4 && left_pts.len() >= 2 && right_pts.len() >= 2 {
        passes += 1;
        let Some((i, j)) = find_first_bipartite_open_crossing(left_pts, right_pts) else {
            break;
        };
        let nl = left_pts.len();
        let nr = right_pts.len();
        for &li in &[i, i + 1] {
            if li > 0 && li + 1 < nl {
                let ci = ((li as f64 / (nl - 1) as f64) * (center.len() - 1) as f64).round() as usize;
                let (nx, ny) = center_normal(surf, center, ci);
                left_pts[li] = surf.offset_m(center[ci], nx * min_half_w_m, ny * min_half_w_m);
            }
        }
        for &ri in &[j, j + 1] {
            if ri > 0 && ri + 1 < nr {
                let ci = ((ri as f64 / (nr - 1) as f64) * (center.len() - 1) as f64).round() as usize;
                let (nx, ny) = center_normal(surf, center, ci);
                right_pts[ri] = surf.offset_m(center[ci], -nx * min_half_w_m, -ny * min_half_w_m);
            }
        }
        untangle_open_polyline(left_pts, left_b);
        untangle_open_polyline(right_pts, right_b);
    }
}

#[inline]
fn center_normal(surf: &HydroSurface<'_>, pts: &[Point2D], idx: usize) -> (f64, f64) {
    let p0 = pts[idx.saturating_sub(1)];
    let p1 = pts[(idx + 1).min(pts.len() - 1)];
    let m_lon = surf.m_per_deg_lon(pts[idx][1]);
    let tx = (p1[0] - p0[0]) * m_lon;
    let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
    let tl = (tx * tx + ty * ty).sqrt().max(1.0);
    (-ty / tl, tx / tl)
}

/// Strictly interior or touching non-adjacent intersection test on quantized `f32`-rounded ring edges.
#[inline]
pub fn proper_or_touch_intersect(a: Point2D, b: Point2D, c: Point2D, d: Point2D) -> Option<(f64, Point2D)> {
    let min_ax = a[0].min(b[0]);
    let max_ax = a[0].max(b[0]);
    let min_ay = a[1].min(b[1]);
    let max_ay = a[1].max(b[1]);
    if c[0].max(d[0]) < min_ax || c[0].min(d[0]) > max_ax || c[1].max(d[1]) < min_ay || c[1].min(d[1]) > max_ay {
        return None;
    }
    let rx = b[0] - a[0];
    let ry = b[1] - a[1];
    let sx = d[0] - c[0];
    let sy = d[1] - c[1];
    let denom = rx * sy - ry * sx;
    if denom.abs() < 1e-18 {
        return None;
    }
    let qpx = c[0] - a[0];
    let qpy = c[1] - a[1];
    let t = (qpx * sy - qpy * sx) / denom;
    let u = (qpx * ry - qpy * rx) / denom;
    if t > 1e-6 && t < 1.0 - 1e-6 && u > 1e-6 && u < 1.0 - 1e-6 {
        Some((t, [a[0] + rx * t, a[1] + ry * t]))
    } else {
        None
    }
}

/// Counts non-adjacent segment-segment self-intersections on an unclosed cyclic ring (after `f32` quantization).
pub fn count_ring_self_intersections_f32(ring: &[Point2D]) -> usize {
    let q: Vec<Point2D> = ring.iter().map(|&p| [p[0] as f32 as f64, p[1] as f32 as f64]).collect();
    count_ring_intersections_sweep(&q)
}

/// Returns true iff ANY edge of ring `a` intersects ANY edge of ring `b`.
pub fn rings_edges_intersect(a: &[Point2D], b: &[Point2D]) -> bool {
    if a.len() < 3 || b.len() < 3 {
        return false;
    }
    let (mut ax0, mut ay0, mut ax1, mut ay1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &p in a {
        ax0 = ax0.min(p[0]);
        ay0 = ay0.min(p[1]);
        ax1 = ax1.max(p[0]);
        ay1 = ay1.max(p[1]);
    }
    let (mut bx0, mut by0, mut bx1, mut by1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for &p in b {
        bx0 = bx0.min(p[0]);
        by0 = by0.min(p[1]);
        bx1 = bx1.max(p[0]);
        by1 = by1.max(p[1]);
    }
    if ax1 < bx0 || bx1 < ax0 || ay1 < by0 || by1 < ay0 {
        return false;
    }
    rings_edges_intersect_sweep(a, b)
}

/// Deduplicates consecutive `f32`-identical vertices and excises any remaining cyclic
/// self-intersection (keeping the larger-area cycle) until `count_ring_self_intersections_f32 == 0`.
/// Returns `false` if the ring collapses below 3 vertices or negligible area.
pub fn validate_and_fix_simple_ring_f32(ring: &mut Vec<Point2D>, blends: Option<&mut Vec<f32>>) -> bool {
    let mut b_vec: Vec<f32> = match &blends {
        Some(b) => (**b).clone(),
        None => vec![0.0; ring.len()],
    };
    // Quantize to f32 first so we validate the EXACT coordinates emitted to Float32Array.
    for p in ring.iter_mut() {
        p[0] = p[0] as f32 as f64;
        p[1] = p[1] as f32 as f64;
    }
    dedup_ring_f32(ring, &mut b_vec);
    if ring.len() < 3 {
        return false;
    }

    let mut guard = 0usize;
    let mut clean_exited = false;
    while ring.len() >= 4 && guard < 48 {
        guard += 1;
        let Some(crossing) = find_first_ring_intersection(ring) else {
            clean_exited = true;
            break;
        };
        keep_larger_cycle(ring, &mut b_vec, crossing);
        dedup_ring_f32(ring, &mut b_vec);
    }

    if ring.len() < 3 || ring_signed_area(ring).abs() < 1e-12 {
        return false;
    }
    if !clean_exited && count_ring_intersections_sweep(ring) > 0 {
        return false;
    }
    if let Some(b_out) = blends {
        ensure_ccw_with_blends(ring, &mut b_vec);
        *b_out = b_vec;
    }
    true
}

fn dedup_ring_f32(ring: &mut Vec<Point2D>, blends: &mut Vec<f32>) {
    if ring.len() < 2 {
        return;
    }
    let mut out_p: Vec<Point2D> = Vec::with_capacity(ring.len());
    let mut out_b = Vec::with_capacity(blends.len());
    for i in 0..ring.len() {
        let p = ring[i];
        if let Some(&prev) = out_p.last() {
            if (p[0] - prev[0]).abs() + (p[1] - prev[1]).abs() < 1e-10 {
                continue;
            }
        }
        out_p.push(p);
        out_b.push(blends.get(i).copied().unwrap_or(0.0));
    }
    while out_p.len() >= 2 {
        let first = out_p[0];
        let last = *out_p.last().unwrap();
        if (first[0] - last[0]).abs() + (first[1] - last[1]).abs() < 1e-10 {
            out_p.pop();
            out_b.pop();
        } else {
            break;
        }
    }
    *ring = out_p;
    *blends = out_b;
}

/// Splits `ring` (and its per-vertex `b_vec`) at a self-intersection `(i, j, t, point)` — edge
/// `i` crossing edge `j` at parameter `t` along edge `i` — and keeps the cycle of larger area.
fn keep_larger_cycle(ring: &mut Vec<Point2D>, b_vec: &mut Vec<f32>, crossing: (usize, usize, f64, Point2D)) {
    let (i, j, t, ip_raw) = crossing;
    let n = ring.len();
    let ip = [ip_raw[0] as f32 as f64, ip_raw[1] as f32 as f64];
    let bi = b_vec[i] + (b_vec[(i + 1) % n] - b_vec[i]) * (t as f32);

    let mut loop1_p = Vec::with_capacity(n);
    let mut loop1_b = Vec::with_capacity(n);
    loop1_p.push(ip);
    loop1_b.push(bi);
    for k in (i + 1)..=j {
        loop1_p.push(ring[k]);
        loop1_b.push(b_vec[k]);
    }

    let mut loop2_p = Vec::with_capacity(n);
    let mut loop2_b = Vec::with_capacity(n);
    loop2_p.push(ip);
    loop2_b.push(bi);
    for k in (j + 1)..n {
        loop2_p.push(ring[k]);
        loop2_b.push(b_vec[k]);
    }
    for k in 0..=i {
        loop2_p.push(ring[k]);
        loop2_b.push(b_vec[k]);
    }

    if ring_signed_area(&loop1_p).abs() >= ring_signed_area(&loop2_p).abs() {
        *ring = loop1_p;
        *b_vec = loop1_b;
    } else {
        *ring = loop2_p;
        *b_vec = loop2_b;
    }
}
