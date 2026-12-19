//! Asymmetric bank-ribbon polygon sweeping, streamlined hydrodynamic island rings, winding-order
//! enforcement, and island-containment validation for `RiverWaterPolygon`.

use super::bank_offsets::BankOffsets;
use super::bank_cleanup::{
    rings_edges_intersect, separate_opposing_banks, untangle_open_polyline, validate_and_fix_simple_ring_f32,
};
pub use super::ring_geom::{ensure_ccw_with_blends, ensure_cw, pack_ring_f32, point_in_ring, ring_signed_area};
use super::terrain_surface::HydroSurface;
use crate::core::{RiverIslandKind, RiverWaterPolygon};
use crate::gen::spline::Point2D;
use fmg_js::jsb::Float32Array;

/// Sweeps asymmetric left & right bank offsets along `pts` into a guaranteed simple (0-SI) CCW
/// `RiverWaterPolygon` with curvature-bounded inner offsets, rounded outer-bend arcs, swallowtail
/// untangling, and post-`f32` validated CW dry-land island holes.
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
    let BankOffsets { mut left_pts, mut right_pts, mut left_b, mut right_b, min_w } =
        BankOffsets::sweep(surf, pts, left_half_w_m, right_half_w_m, mouth_blends);

    // Untangle any inner-bank swallowtails & separate opposing banks BEFORE Chaikin smoothing.
    untangle_open_polyline(&mut left_pts, &mut left_b);
    untangle_open_polyline(&mut right_pts, &mut right_b);
    let min_clear = (min_w * 0.35).clamp(3.0, 24.0);
    separate_opposing_banks(surf, pts, &mut left_pts, &mut left_b, &mut right_pts, &mut right_b, min_clear);
    let (left_pts, left_b) = chaikin_smooth_open(&left_pts, &left_b);
    let (right_pts, right_b) = chaikin_smooth_open(&right_pts, &right_b);

    let mut outer = Vec::with_capacity(left_pts.len() + right_pts.len());
    let mut blends = Vec::with_capacity(left_pts.len() + right_pts.len());
    outer.extend_from_slice(&left_pts);
    blends.extend_from_slice(&left_b);
    for i in (0..right_pts.len()).rev() {
        outer.push(right_pts[i]);
        blends.push(right_b[i]);
    }
    ensure_ccw_with_blends(&mut outer, &mut blends);
    if !validate_and_fix_simple_ring_f32(&mut outer, Some(&mut blends)) {
        return None;
    }

    let (islands, island_kinds) = pack_islands_inside(raw_islands, &outer);

    Some(RiverWaterPolygon {
        outer_ring: pack_ring_f32(&outer),
        outer_mouth_blend: Float32Array::from(blends),
        mouth_target,
        islands,
        island_kinds,
    })
}

/// Keep only strictly simple CW islands lying strictly inside `outer` with zero edge crossings.
fn pack_islands_inside(
    raw_islands: Vec<(Vec<Point2D>, RiverIslandKind)>,
    outer: &[Point2D],
) -> (Vec<Float32Array>, Vec<RiverIslandKind>) {
    let mut accepted_rings: Vec<Vec<Point2D>> = Vec::new();
    let mut islands = Vec::new();
    let mut island_kinds = Vec::new();
    for (mut isl, kind) in raw_islands {
        if isl.len() < 4 || !validate_and_fix_simple_ring_f32(&mut isl, None) {
            continue;
        }
        ensure_cw(&mut isl);
        let inside_outer = isl.iter().all(|&p| point_in_ring(p, outer)) && !rings_edges_intersect(&isl, outer);
        if !inside_outer {
            continue;
        }
        let overlaps = accepted_rings.iter().any(|prev| {
            isl.iter().any(|&p| point_in_ring(p, prev))
                || prev.iter().any(|&p| point_in_ring(p, &isl))
                || rings_edges_intersect(&isl, prev)
        });
        if overlaps {
            continue;
        }
        islands.push(pack_ring_f32(&isl));
        island_kinds.push(kind);
        accepted_rings.push(isl);
    }
    (islands, island_kinds)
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
    let samples = ((total_len / (max_half_w_m * 0.9).max(90.0)).ceil() as usize).clamp(24, 40);
    let resampled = resample_spine_uniform(spine, &cum, samples);

    let n = resampled.len();
    let mut left = Vec::with_capacity(n);
    let mut right = Vec::with_capacity(n);

    for i in 0..n {
        let u = i as f64 / (n - 1) as f64;
        // Smooth teardrop profile: gentle O(u^0.85) prow ramp (zero instant 82% flat-chop!) peaking ~u=0.38.
        let envelope = teardrop_envelope(u);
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
        let c = surf.offset_m(p, nx * center_offset_m, ny * center_offset_m);
        if i == 0 || i == n - 1 {
            left.push(c);
        } else {
            left.push(surf.offset_m(c, nx * hw, ny * hw));
            right.push(surf.offset_m(c, -nx * hw, -ny * hw));
        }
    }

    // Smooth each flank with pinned upstream prow (idx 0) and downstream tail (idx n-1) -> zero flat prow chop!
    let dummy_b = vec![0.0_f32; left.len()];
    let (left_sm, _) = chaikin_smooth_open(&left, &dummy_b);
    let mut right_full = Vec::with_capacity(right.len() + 2);
    right_full.push(left[0]);
    right_full.extend_from_slice(&right);
    right_full.push(*left.last().unwrap());
    let dummy_rb = vec![0.0_f32; right_full.len()];
    let (right_sm, _) = chaikin_smooth_open(&right_full, &dummy_rb);

    let mut ring = Vec::with_capacity(left_sm.len() + right_sm.len());
    ring.extend_from_slice(&left_sm);
    for &p in right_sm[1..right_sm.len() - 1].iter().rev() {
        ring.push(p);
    }
    ensure_cw(&mut ring);
    ring
}

/// `samples` points evenly spaced by arc length along `spine`, whose cumulative length at each
/// vertex is `cum`.
fn resample_spine_uniform(spine: &[Point2D], cum: &[f64], samples: usize) -> Vec<Point2D> {
    let total_len = *cum.last().unwrap_or(&0.0);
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
    resampled
}

/// Smooth hydrodynamic teardrop envelope in `[0, 1]` with gradual prow entry (zero abrupt jump).
#[inline]
pub fn teardrop_envelope(u: f64) -> f64 {
    if u <= 0.0 || u >= 1.0 {
        return 0.0;
    }
    let s = (u.powf(0.82) * std::f64::consts::PI).sin().max(0.0);
    (s * (1.0 - 0.28 * u) / 0.905).clamp(0.0, 1.0)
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
