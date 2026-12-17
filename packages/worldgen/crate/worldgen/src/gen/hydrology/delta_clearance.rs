//! Finite-width sibling distributary clearance enforcement for planar river deltas
//! (`delta_clearance.rs`). Prevents non-collar bank re-touches and crossings during tracing,
//! post-trace smoothing, mouth-incidence alignment, sharp-bend relaxation, and final emission.

use super::delta_fan::angle_diff;
use super::terrain_surface::{closest_point_on_segment, segments_cross, HydroSurface};
use crate::gen::spline::Point2D;

pub struct ExistingDeltaArm<'a> {
    pub pts: &'a [Point2D],
    pub widths: &'a [f64],
}

/// The widest channel among `arms` (meters; 80 where an arm has no widths).
fn widest(arms: &[ExistingDeltaArm<'_>]) -> f64 {
    arms.iter().flat_map(|a| a.widths.iter().copied().chain((a.widths.len() < a.pts.len()).then_some(80.0))).fold(0.0, f64::max)
}

/// Degrees of longitude and latitude that a distance of `reach_m` meters can not exceed between a
/// point of `pts` and any other point (`dist_m` measures longitude at the pair's mid latitude, at
/// most `reach_m` of latitude away from the point).
fn reach_deg(surf: &HydroSurface<'_>, reach_m: f64, pts: &[Point2D]) -> [f64; 2] {
    let r_lat = reach_m / surf.m_per_deg_lat;
    let max_abs_lat = pts.iter().fold(0.0_f64, |m, p| m.max(p[1].abs()));
    [reach_m / surf.m_per_deg_lon((max_abs_lat + r_lat).min(90.0)), r_lat]
}

/// True when segment `c-d` can neither cross segment `a-b` (their boxes are apart) nor come within
/// `reach` (degrees, from [`reach_deg`]) of any of `probes`: no clearance test on it can fail.
fn out_of_reach(c: Point2D, d: Point2D, a: Point2D, b: Point2D, probes: &[Point2D], reach: [f64; 2]) -> bool {
    let (lo_x, hi_x, lo_y, hi_y) = (c[0].min(d[0]), c[0].max(d[0]), c[1].min(d[1]), c[1].max(d[1]));
    let boxes_apart = a[0].max(b[0]) < lo_x || a[0].min(b[0]) > hi_x || a[1].max(b[1]) < lo_y || a[1].min(b[1]) > hi_y;
    boxes_apart
        && probes.iter().all(|p| {
            p[0] < lo_x - reach[0] || p[0] > hi_x + reach[0] || p[1] < lo_y - reach[1] || p[1] > hi_y + reach[1]
        })
}

/// True iff segment `a -> b` (with local width `w_self` on an arm rooted at `fork_start`)
/// crosses or violates finite-width clearance `(w_self + w_other)*0.5 + max(w_self*1.1, 280m)`
/// against any sibling/ancestor arm in `existing_arms` outside the shared fork collar.
#[allow(clippy::too_many_arguments)]
pub fn violates_arm_clearance(
    surf: &HydroSurface<'_>,
    a: Point2D,
    b: Point2D,
    fork_start: Point2D,
    w_self: f64,
    existing_arms: &[ExistingDeltaArm<'_>],
    step_idx: usize,
) -> bool {
    let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
    let d_fork_b = surf.dist_m(b, fork_start);
    let d_fork_mid = surf.dist_m(mid, fork_start);
    // No separation required below exceeds `full_sep` (nor `ribbon_sep`) at the widest other arm.
    let w_max = w_self + widest(existing_arms);
    let reach = reach_deg(surf, (w_max * 0.52).max(w_max * 0.5 + (w_self * 1.1).max(280.0)), &[a, b]);

    for arm in existing_arms {
        let m = arm.pts.len();
        if m < 2 {
            continue;
        }
        let shares_fork = surf.dist_m(arm.pts[0], fork_start) < 60.0
            || surf.dist_m(arm.pts[m - 1], fork_start) < 60.0;

        for k in 0..m - 1 {
            let c = arm.pts[k];
            let d = arm.pts[k + 1];
            if out_of_reach(c, d, a, b, &[b, mid], reach) {
                continue;
            }
            let incident_to_fork = shares_fork
                && (surf.dist_m(c, fork_start) < 60.0 || surf.dist_m(d, fork_start) < 60.0);

            // 1. Exact centerline crossing check.
            if !incident_to_fork && (step_idx >= 3 || !shares_fork) && segments_cross(a, b, c, d) {
                return true;
            }

            // 2. Finite-width point-to-segment clearance check.
            let w_other = 0.5 * (arm.widths.get(k).copied().unwrap_or(80.0) + arm.widths.get(k + 1).copied().unwrap_or(80.0));
            let collar_r = (w_self.max(w_other) * 3.0).max(650.0);
            let peel_r = (w_self.max(w_other) * 5.8).clamp(1350.0, 2200.0);
            let ribbon_sep = (w_self + w_other) * 0.52;
            let full_sep = (w_self + w_other) * 0.5 + (w_self * 1.1).max(280.0);

            let qa = closest_point_on_segment(a, c, d);
            let dist_a = surf.dist_m(a, qa);
            for &(pt, df_pt) in &[(b, d_fork_b), (mid, d_fork_mid)] {
                if shares_fork && df_pt <= collar_r {
                    continue;
                }
                let q = closest_point_on_segment(pt, c, d);
                let df_q = surf.dist_m(q, fork_start);
                if shares_fork && df_q <= collar_r {
                    continue;
                }
                let dist = surf.dist_m(pt, q);
                if shares_fork && df_pt <= peel_r && df_q <= peel_r {
                    // Inside the tangent Y-fork shoulder peel zone: allow monotonic outward separation
                    // once past ribbon touch clearance, smoothly ramping up to `full_sep`.
                    let u = ((df_pt - collar_r) / (peel_r - collar_r).max(1.0)).clamp(0.0, 1.0);
                    let req = ribbon_sep + u * (full_sep - ribbon_sep);
                    if dist < ribbon_sep || (dist < req && dist <= dist_a + 6.0) {
                        return true;
                    }
                } else if dist < full_sep {
                    return true;
                }
            }
        }
    }
    false
}

/// Verifies a full post-smoothed / post-relaxed delta arm against `existing_arms` for ANY crossing
/// or non-collar ribbon re-touch (`dist < (w_self + w_other) * 0.5 + 35 m` beyond `max(3*w, 650 m)`).
pub fn arm_retouches_existing(
    surf: &HydroSurface<'_>,
    arm_pts: &[Point2D],
    arm_widths: &[f64],
    fork_start: Point2D,
    existing_arms: &[ExistingDeltaArm<'_>],
) -> bool {
    let w_other_max = widest(existing_arms);
    let w_self_max = arm_widths.iter().copied().fold(0.0, f64::max);
    let reach = reach_deg(surf, (w_self_max + w_other_max) * 0.5 + 35.0, arm_pts);
    for i in 0..arm_pts.len().saturating_sub(1) {
        let a = arm_pts[i];
        let b = arm_pts[i + 1];
        let w_self = 0.5 * (arm_widths[i] + arm_widths[i + 1]);
        let mid = [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
        let d_fork_b = surf.dist_m(b, fork_start);
        let d_fork_m = surf.dist_m(mid, fork_start);

        for other in existing_arms {
            let m = other.pts.len();
            if m < 2 {
                continue;
            }
            let shares_fork = surf.dist_m(other.pts[0], fork_start) < 60.0
                || surf.dist_m(other.pts[m - 1], fork_start) < 60.0;
            for k in 0..m - 1 {
                let c = other.pts[k];
                let d = other.pts[k + 1];
                if out_of_reach(c, d, a, b, &[b, mid], reach) {
                    continue;
                }
                let incident = shares_fork && (surf.dist_m(c, fork_start) < 60.0 || surf.dist_m(d, fork_start) < 60.0);
                if !incident && (i >= 2 || !shares_fork) && segments_cross(a, b, c, d) {
                    return true;
                }
                let w_other = 0.5
                    * (other.widths.get(k).copied().unwrap_or(80.0) + other.widths.get(k + 1).copied().unwrap_or(80.0));
                let collar_r = (w_self.max(w_other) * 3.0).max(650.0);
                let min_sep = (w_self + w_other) * 0.5 + 35.0;
                for &(pt, df) in &[(b, d_fork_b), (mid, d_fork_m)] {
                    if shares_fork && df <= collar_r {
                        continue;
                    }
                    let q = closest_point_on_segment(pt, c, d);
                    if shares_fork && surf.dist_m(q, fork_start) <= collar_r {
                        continue;
                    }
                    if surf.dist_m(pt, q) < min_sep {
                        return true;
                    }
                }
            }
        }
    }
    false
}

/// Chooses the best seaward-aligned delta apex vertex in a small local window around `apex_idx`
/// (strictly `> min_apex_idx` and `>= 7 km` from `shore_pt`) so a local meander limb never aborts a delta.
pub(super) fn pick_seaward_apex_idx(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    shore_pt: Point2D,
    apex_idx: usize,
    min_apex_idx: usize,
) -> usize {
    let n = pts.len();
    let win_lo = apex_idx.saturating_sub(6).max(min_apex_idx + 1).max(2);
    let win_hi = (apex_idx + 6).min(n.saturating_sub(5));
    let mut best_k = apex_idx;
    let mut best_align = f64::INFINITY;
    for k in win_lo..=win_hi {
        let pk = pts[k];
        if surf.dist_m(pk, shore_pt) < 7_000.0 {
            continue;
        }
        let pk_prev = if surf.dist_m(pts[k - 1], pk) >= 30.0 { pts[k - 1] } else { pts[k.saturating_sub(2)] };
        let ml = surf.m_per_deg_lon(pk[1]);
        let s_ang = ((shore_pt[1] - pk[1]) * surf.m_per_deg_lat).atan2((shore_pt[0] - pk[0]) * ml);
        let t_ang = ((pk[1] - pk_prev[1]) * surf.m_per_deg_lat).atan2((pk[0] - pk_prev[0]) * ml);
        let err = angle_diff(t_ang, s_ang).abs() + (k.abs_diff(apex_idx) as f64) * 0.04;
        if err < best_align {
            best_align = err;
            best_k = k;
        }
    }
    best_k
}
