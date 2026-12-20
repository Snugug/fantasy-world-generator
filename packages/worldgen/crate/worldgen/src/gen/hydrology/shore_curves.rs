//! Smooth dry-land curves from an anchor on a river to a point on the ocean shoreline: cubic
//! Hermite and quadratic Bezier candidates, each validated against rivers, lakes and the coast.

use super::coastal_lasso::reach_turn_and_sinuosity;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// The first smooth curve from `p_anc` (heading `t_in`) to the shoreline point `sp` (outward
/// normal `wn`) that validates; returns its points and the shoreline point and normal it ends on.
pub(super) fn try_smooth_curve_to_shore(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    p_anc: Point2D,
    t_in: [f64; 2],
    sp: Point2D,
    wn: [f64; 2],
) -> Option<(Vec<Point2D>, Point2D, [f64; 2])> {
    let chord_m = surf.dist_m(p_anc, sp).max(120.0);
    let chord_dir = unit_dir(surf, p_anc, sp);
    let steps = ((chord_m / 280.0).round() as usize).clamp(4, 34);
    let m_lon = surf.m_per_deg_lon(sp[1]);

    // Blend `t_in` toward `chord_dir` so Hermite handle never loops backward.
    let dot0 = t_in[0] * chord_dir[0] + t_in[1] * chord_dir[1];
    let d0 = if dot0 < 0.35 {
        norm2([t_in[0] * 0.25 + chord_dir[0] * 0.75, t_in[1] * 0.25 + chord_dir[1] * 0.75])
    } else {
        t_in
    };
    let dot1 = wn[0] * chord_dir[0] + wn[1] * chord_dir[1];
    let d1 = if dot1 < 0.25 {
        norm2([wn[0] * 0.35 + chord_dir[0] * 0.65, wn[1] * 0.35 + chord_dir[1] * 0.65])
    } else {
        wn
    };

    // Candidate 1: Cubic Hermite curves with progressively gentler handles.
    for &h_frac in &[0.55_f64, 0.38, 0.22, 0.0] {
        let handle = (chord_m * h_frac).min(3200.0);
        let tan0 = [d0[0] * handle / m_lon, d0[1] * handle / surf.m_per_deg_lat];
        let tan1 = [d1[0] * handle / m_lon, d1[1] * handle / surf.m_per_deg_lat];
        let raw = hermite_curve_points(p_anc, sp, tan0, tan1, steps, h_frac > 0.0);
        if let Some(res) = validate_coastal_candidate(surf, finalized_grid, p_anc, &raw, sp, wn) {
            return Some(res);
        }
    }

    // Candidate 2: Quadratic Bezier guided landward of `sp` along `-wn`.
    for &pull_frac in &[0.32_f64, 0.18] {
        let land_pre = surf.offset_m(sp, -wn[0] * (chord_m * pull_frac).min(1400.0), -wn[1] * (chord_m * pull_frac).min(1400.0));
        let raw = bezier_curve_points(p_anc, land_pre, sp, steps);
        if let Some(res) = validate_coastal_candidate(surf, finalized_grid, p_anc, &raw, sp, wn) {
            return Some(res);
        }
    }
    None
}

/// `steps` points after `p_anc` ending exactly on `sp`: along the cubic Hermite with end
/// tangents `tan0`/`tan1` when `curved`, else along the straight chord.
fn hermite_curve_points(p_anc: Point2D, sp: Point2D, tan0: [f64; 2], tan1: [f64; 2], steps: usize, curved: bool) -> Vec<Point2D> {
    let mut raw = Vec::with_capacity(steps);
    for s in 1..=steps {
        let u = s as f64 / steps as f64;
        let p = if s == steps {
            sp
        } else if curved {
            let u2 = u * u;
            let u3 = u2 * u;
            let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
            let h10 = u3 - 2.0 * u2 + u;
            let h01 = -2.0 * u3 + 3.0 * u2;
            let h11 = u3 - u2;
            [
                h00 * p_anc[0] + h10 * tan0[0] + h01 * sp[0] + h11 * tan1[0],
                h00 * p_anc[1] + h10 * tan0[1] + h01 * sp[1] + h11 * tan1[1],
            ]
        } else {
            [p_anc[0] + (sp[0] - p_anc[0]) * u, p_anc[1] + (sp[1] - p_anc[1]) * u]
        };
        raw.push(p);
    }
    raw
}

/// `steps` points after `p_anc` ending exactly on `sp`, along the quadratic Bezier through
/// the control point `land_pre`.
fn bezier_curve_points(p_anc: Point2D, land_pre: Point2D, sp: Point2D, steps: usize) -> Vec<Point2D> {
    let mut raw = Vec::with_capacity(steps);
    for s in 1..=steps {
        let t = s as f64 / steps as f64;
        let om = 1.0 - t;
        let p = if s == steps {
            sp
        } else {
            [
                om * om * p_anc[0] + 2.0 * om * t * land_pre[0] + t * t * sp[0],
                om * om * p_anc[1] + 2.0 * om * t * land_pre[1] + t * t * sp[1],
            ]
        };
        raw.push(p);
    }
    raw
}

fn validate_coastal_candidate(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    p_anc: Point2D,
    raw: &[Point2D],
    sp: Point2D,
    wn: [f64; 2],
) -> Option<(Vec<Point2D>, Point2D, [f64; 2])> {
    let mut out = Vec::with_capacity(raw.len());
    let mut prev = p_anc;
    let mut final_sp = sp;
    let mut final_wn = wn;

    for (idx, &cand) in raw.iter().enumerate() {
        let is_last = idx + 1 == raw.len();
        if finalized_grid.crosses_any_river(prev, cand, None, 0) {
            return None;
        }
        // Check if this segment crosses the ocean shoreline cleanly (accept as an early breach!).
        if let Some((t_hit, hit_sp, _, _, hit_wn)) = surf.water_boundary.exact_segment_crossing(surf.state, prev, cand, 0) {
            if !is_last || t_hit < 0.98 {
                if finalized_grid.crosses_any_river(prev, hit_sp, None, 0) {
                    return None;
                }
                out.push(hit_sp);
                final_sp = hit_sp;
                final_wn = hit_wn;
                break;
            }
        }
        if !is_last {
            if !surf.water_boundary.is_inside_landmass(surf.state, cand)
                || surf.water_boundary.containing_lake(surf.state, cand).is_some()
            {
                return None;
            }
        }
        out.push(cand);
        prev = cand;
    }
    if out.is_empty() {
        return None;
    }
    let mut full = Vec::with_capacity(out.len() + 1);
    full.push(p_anc);
    full.extend_from_slice(&out);
    let (ct, _, sn) = reach_turn_and_sinuosity(surf, &full);
    if ct <= 110.0 && sn <= 1.38 {
        Some((out, final_sp, final_wn))
    } else {
        None
    }
}

#[inline]
pub(super) fn unit_dir(surf: &HydroSurface<'_>, a: Point2D, b: Point2D) -> [f64; 2] {
    let m_lon = surf.m_per_deg_lon((a[1] + b[1]) * 0.5);
    norm2([(b[0] - a[0]) * m_lon, (b[1] - a[1]) * surf.m_per_deg_lat])
}

#[inline]
fn norm2(v: [f64; 2]) -> [f64; 2] {
    let l = crate::math::len2(v[0], v[1]).max(1e-9);
    [v[0] / l, v[1] / l]
}
