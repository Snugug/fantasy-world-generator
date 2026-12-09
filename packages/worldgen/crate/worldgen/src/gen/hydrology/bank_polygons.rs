//! Asymmetric bank-ribbon polygon sweeping, streamlined hydrodynamic island rings, winding-order
//! enforcement, and island-containment validation for `RiverWaterPolygon`.

use super::terrain_surface::HydroSurface;
use crate::core::{RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

/// Signed shoelace area in lon/lat space (> 0 is CCW, < 0 is CW).
pub fn ring_signed_area(pts: &[Point2D]) -> f64 {
    if pts.len() < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..pts.len() {
        let a = pts[i];
        let b = pts[(i + 1) % pts.len()];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    sum * 0.5
}

pub fn point_in_ring(p: Point2D, ring: &[Point2D]) -> bool {
    let mut inside = false;
    let n = ring.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        let intersect = ((yi > p[1]) != (yj > p[1]))
            && (p[0] < (xj - xi) * (p[1] - yi) / (yj - yi + 1e-18) + xi);
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Ensures a polygon ring has strictly positive (CCW) signed area, reversing `blends` in tandem.
pub fn ensure_ccw_with_blends(pts: &mut Vec<Point2D>, blends: &mut Vec<f32>) {
    if ring_signed_area(pts) < 0.0 {
        pts.reverse();
        blends.reverse();
    }
}

/// Ensures an island hole ring has strictly negative (CW) signed area.
pub fn ensure_cw(pts: &mut Vec<Point2D>) {
    if ring_signed_area(pts) > 0.0 {
        pts.reverse();
    }
}

pub fn pack_ring_f32(pts: &[Point2D]) -> Float32Array {
    let mut flat = Vec::with_capacity(pts.len() * 2);
    for &p in pts {
        flat.push(p[0] as f32);
        flat.push(p[1] as f32);
    }
    Float32Array::from(flat)
}

/// Sweeps asymmetric left & right bank offsets along `pts` into a clean CCW `RiverWaterPolygon`
/// with smoothly clamped miters and optional validated CW dry-land island holes.
pub fn sweep_river_ribbon(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    left_half_w_m: &[f64],
    right_half_w_m: &[f64],
    mouth_blends: &[f64],
    mouth_target: u8,
    raw_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
) -> Option<RiverWaterPolygon> {
    let n = pts.len();
    if n < 2 {
        return None;
    }
    let mut left_pts = Vec::with_capacity(n);
    let mut right_pts = Vec::with_capacity(n);
    let mut left_b = Vec::with_capacity(n);
    let mut right_b = Vec::with_capacity(n);

    for i in 0..n {
        let p = pts[i];
        let m_lon = surf.m_per_deg_lon(p[1]);
        let (tx, ty, miter_scale) = if i == 0 {
            let dx = (pts[1][0] - p[0]) * m_lon;
            let dy = (pts[1][1] - p[1]) * surf.m_per_deg_lat;
            let l = (dx * dx + dy * dy).sqrt().max(1.0);
            (dx / l, dy / l, 1.0)
        } else if i == n - 1 {
            let dx = (p[0] - pts[n - 2][0]) * m_lon;
            let dy = (p[1] - pts[n - 2][1]) * surf.m_per_deg_lat;
            let l = (dx * dx + dy * dy).sqrt().max(1.0);
            (dx / l, dy / l, 1.0)
        } else {
            let d0x = (p[0] - pts[i - 1][0]) * m_lon;
            let d0y = (p[1] - pts[i - 1][1]) * surf.m_per_deg_lat;
            let l0 = (d0x * d0x + d0y * d0y).sqrt().max(1.0);
            let d1x = (pts[i + 1][0] - p[0]) * m_lon;
            let d1y = (pts[i + 1][1] - p[1]) * surf.m_per_deg_lat;
            let l1 = (d1x * d1x + d1y * d1y).sqrt().max(1.0);
            let u0x = d0x / l0;
            let u0y = d0y / l0;
            let u1x = d1x / l1;
            let u1y = d1y / l1;
            let sx = u0x + u1x;
            let sy = u0y + u1y;
            let sl = (sx * sx + sy * sy).sqrt();
            if sl < 1e-4 {
                (u0x, u0y, 1.0)
            } else {
                let bx = sx / sl;
                let by = sy / sl;
                let cos_half = (bx * u0x + by * u0y).max(0.55);
                (bx, by, (1.0 / cos_half).min(1.65))
            }
        };
        let nx = -ty;
        let ny = tx;
        let lw = left_half_w_m[i].max(4.0) * miter_scale;
        let rw = right_half_w_m[i].max(4.0) * miter_scale;
        let b = mouth_blends.get(i).copied().unwrap_or(0.0).clamp(0.0, 1.0) as f32;

        left_pts.push(surf.offset_m(p, nx * lw, ny * lw));
        right_pts.push(surf.offset_m(p, -nx * rw, -ny * rw));
        left_b.push(b);
        right_b.push(b);
    }

    // Prevent inner-bend bank pinch-folding, then apply Chaikin corner-cutting (endpoints pinned)
    // so banks curve silky-smooth at street zoom (z13+) with zero angular doglegs.
    smooth_bank_fold(surf, &mut left_pts, pts);
    smooth_bank_fold(surf, &mut right_pts, pts);
    let (left_pts, left_b) = chaikin_smooth_open(&left_pts, &left_b);
    let (right_pts, right_b) = chaikin_smooth_open(&right_pts, &right_b);

    let m = left_pts.len();
    let mut outer = Vec::with_capacity(m * 2);
    let mut blends = Vec::with_capacity(m * 2);
    outer.extend_from_slice(&left_pts);
    blends.extend_from_slice(&left_b);
    for i in (0..right_pts.len()).rev() {
        outer.push(right_pts[i]);
        blends.push(right_b[i]);
    }
    ensure_ccw_with_blends(&mut outer, &mut blends);
    if ring_signed_area(&outer).abs() < 1e-11 {
        return None;
    }

    // Keep only islands whose vertices lie strictly inside `outer` and do not overlap prior islands.
    let mut accepted_rings: Vec<Vec<Point2D>> = Vec::new();
    let mut islands = Vec::new();
    let mut island_kinds = Vec::new();
    for (mut isl, kind) in raw_islands {
        if isl.len() < 4 || ring_signed_area(&isl).abs() < 1e-12 {
            continue;
        }
        ensure_cw(&mut isl);
        let inside_outer = isl.iter().all(|&p| point_in_ring(p, &outer));
        if !inside_outer {
            continue;
        }
        let overlaps = accepted_rings.iter().any(|prev| {
            isl.iter().any(|&p| point_in_ring(p, prev)) || prev.iter().any(|&p| point_in_ring(p, &isl))
        });
        if overlaps {
            continue;
        }
        islands.push(pack_ring_f32(&isl));
        island_kinds.push(kind);
        accepted_rings.push(isl);
    }

    Some(RiverWaterPolygon {
        outer_ring: pack_ring_f32(&outer),
        outer_mouth_blend: Float32Array::from(blends),
        mouth_target,
        islands,
        island_kinds,
    })
}

fn smooth_bank_fold(surf: &HydroSurface<'_>, bank: &mut [Point2D], center: &[Point2D]) {
    let n = bank.len();
    if n < 4 {
        return;
    }
    for _ in 0..2 {
        for i in 1..n - 1 {
            let m_lon = surf.m_per_deg_lon(center[i][1]);
            let cdx = (center[i + 1][0] - center[i - 1][0]) * m_lon;
            let cdy = (center[i + 1][1] - center[i - 1][1]) * surf.m_per_deg_lat;
            let bdx = (bank[i + 1][0] - bank[i - 1][0]) * m_lon;
            let bdy = (bank[i + 1][1] - bank[i - 1][1]) * surf.m_per_deg_lat;
            if cdx * bdx + cdy * bdy < 0.0 {
                bank[i] = [
                    0.35 * bank[i - 1][0] + 0.30 * center[i][0] + 0.35 * bank[i + 1][0],
                    0.35 * bank[i - 1][1] + 0.30 * center[i][1] + 0.35 * bank[i + 1][1],
                ];
            }
        }
    }
}

/// Builds a streamlined hydrodynamic island ring (rounded upstream prow peaking around ~30%
/// of island length, long tapered downstream tail) centered parallel to `spine` at constant lateral
/// offset `center_offset_m` (preventing S-worm distortion on short gravel bars) and peak half-width
/// `max_half_w_m`.
pub fn build_streamlined_island(
    surf: &HydroSurface<'_>,
    spine: &[Point2D],
    center_offset_m: f64,
    max_half_w_m: f64,
    salt: f64,
) -> Vec<Point2D> {
    if spine.len() < 2 || max_half_w_m < 14.0 {
        return Vec::new();
    }
    // Resample short spines to >= 9 uniform arc-length stations so teardrop prows & tails stay crisp.
    let mut cum = vec![0.0_f64; spine.len()];
    for i in 1..spine.len() {
        cum[i] = cum[i - 1] + surf.dist_m(spine[i - 1], spine[i]);
    }
    let total_len = *cum.last().unwrap_or(&0.0);
    if total_len < max_half_w_m * 2.2 {
        return Vec::new();
    }
    let samples = ((total_len / (max_half_w_m * 1.4).max(160.0)).ceil() as usize).clamp(9, 28);
    let mut resampled = Vec::with_capacity(samples);
    let mut seg = 0usize;
    for k in 0..samples {
        let s = (k as f64 / (samples - 1) as f64) * total_len;
        while seg + 2 < spine.len() && cum[seg + 1] < s {
            seg += 1;
        }
        let sl = (cum[seg + 1] - cum[seg]).max(1e-9);
        let t = ((s - cum[seg]) / sl).clamp(0.0, 1.0);
        resampled.push([
            spine[seg][0] + (spine[seg + 1][0] - spine[seg][0]) * t,
            spine[seg][1] + (spine[seg + 1][1] - spine[seg][1]) * t,
        ]);
    }

    let n = resampled.len();
    let mut left = Vec::with_capacity(n);
    let mut right = Vec::with_capacity(n);

    for i in 0..n {
        let u = i as f64 / (n - 1) as f64;
        // Hydrodynamic lemniscate/airfoil profile: blunter upstream prow (peak at u ~ 0.30), slender tail.
        let envelope = if u <= 0.0 || u >= 1.0 {
            0.0
        } else {
            let prow = u.powf(0.56);
            let tail = (1.0 - u).powf(1.24);
            (prow * tail / (0.311_f64.powf(0.56) * 0.689_f64.powf(1.24))).clamp(0.0, 1.0)
        };
        let p = resampled[i];
        let p0 = resampled[i.saturating_sub(1)];
        let p1 = resampled[(i + 1).min(n - 1)];
        let m_lon = surf.m_per_deg_lon(p[1]);
        let tx = (p1[0] - p0[0]) * m_lon;
        let ty = (p1[1] - p0[1]) * surf.m_per_deg_lat;
        let tl = (tx * tx + ty * ty).sqrt().max(1.0);
        let nx = -ty / tl;
        let ny = tx / tl;

        let wob = 1.0 + 0.08 * surf.bank_roughness(p[0], p[1], (max_half_w_m * 5.0).max(450.0), salt);
        let hw = max_half_w_m * envelope * wob;
        // Keep bar centerline parallel to flow (constant offset across body) so bars stay true lozenges.
        let c = surf.offset_m(p, nx * center_offset_m, ny * center_offset_m);
        if i == 0 || i == n - 1 {
            left.push(c);
        } else {
            left.push(surf.offset_m(c, nx * hw, ny * hw));
            right.push(surf.offset_m(c, -nx * hw, -ny * hw));
        }
    }

    let mut ring = Vec::with_capacity(left.len() + right.len());
    ring.extend_from_slice(&left);
    for &p in right.iter().rev() {
        ring.push(p);
    }
    let mut ring = chaikin_smooth_closed(&ring);
    ensure_cw(&mut ring);
    ring
}

fn chaikin_smooth_open(pts: &[Point2D], blends: &[f32]) -> (Vec<Point2D>, Vec<f32>) {
    let n = pts.len();
    if n < 3 {
        return (pts.to_vec(), blends.to_vec());
    }
    let mut out_p = Vec::with_capacity(n * 2);
    let mut out_b = Vec::with_capacity(n * 2);
    out_p.push(pts[0]);
    out_b.push(blends[0]);
    for i in 0..n - 1 {
        let a = pts[i];
        let b = pts[i + 1];
        let ba = blends[i];
        let bb = blends[i + 1];
        if i > 0 {
            out_p.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
            out_b.push(0.75 * ba + 0.25 * bb);
        }
        if i + 1 < n - 1 {
            out_p.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
            out_b.push(0.25 * ba + 0.75 * bb);
        }
    }
    out_p.push(pts[n - 1]);
    out_b.push(blends[n - 1]);
    (out_p, out_b)
}

fn chaikin_smooth_closed(ring: &[Point2D]) -> Vec<Point2D> {
    let n = ring.len();
    if n < 4 {
        return ring.to_vec();
    }
    let mut out = Vec::with_capacity(n * 2);
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]]);
        out.push([0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    out
}
