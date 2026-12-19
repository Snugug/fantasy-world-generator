//! Offshore hairpin elimination (`> 88°`) for maritime sea lanes and river-to-sea estuary
//! connectors.

use super::land_clearance_at::DEG_TO_RAD;
use super::sea_loop_prune::prune_sea_self_crossings;
use super::sea_smooth::turn_angle_deg;
use super::segment_stays_ocean::segment_stays_ocean;
use crate::core::WorldState;
use crate::gen::spline::Point2D;

/// Collapse 2- or 3-vertex offshore bounce/detour around `i` when ocean-safe. Returns the index
/// the collapsed span now starts at.
fn collapse_detour_around(state: &WorldState, pts: &mut Vec<Point2D>, hints: &mut Vec<usize>, i: usize) -> Option<usize> {
    let n_cur = pts.len();
    for (lo, hi) in [
        (i.saturating_sub(2), i + 1),
        (i - 1, (i + 2).min(n_cur - 1)),
        (i.saturating_sub(2), (i + 2).min(n_cur - 1)),
        (i.saturating_sub(3), (i + 3).min(n_cur - 1)),
    ] {
        if hi > lo + 1 && segment_stays_ocean(state, pts[lo], pts[hi], hints[lo]) {
            pts.drain((lo + 1)..hi);
            hints.drain((lo + 1)..hi);
            return Some(lo);
        }
    }
    None
}

/// Pull `b = pts[i]` toward chord midpoint `0.5*(a + c)` by the largest tried weight that eases
/// the turn (`ang` degrees) and keeps both segments in ocean.
fn pull_hairpin_toward_chord(state: &WorldState, pts: &mut [Point2D], hints: &[usize], i: usize, ang: f64) -> bool {
    let (a, b, c) = (pts[i - 1], pts[i], pts[i + 1]);
    let mid = [0.5 * (a[0] + c[0]), 0.5 * (a[1] + c[1])];
    for &w in &[0.85_f64, 0.65, 0.45, 0.25] {
        let cand = [((b[0] * (1.0 - w) + mid[0] * w) as f32 as f64), ((b[1] * (1.0 - w) + mid[1] * w) as f32 as f64)];
        if turn_angle_deg(a, cand, c) < ang - 5.0
            && segment_stays_ocean(state, a, cand, hints[i - 1])
            && segment_stays_ocean(state, cand, c, hints[i + 1])
        {
            pts[i] = cand;
            return true;
        }
    }
    false
}

/// Isosceles equal-length bevel `(q, r)` of the corner at `i` ONLY when it strictly reduces BOTH
/// turn angles (from `ang` degrees) and stays in ocean.
fn bevel_hairpin(state: &WorldState, pts: &mut Vec<Point2D>, hints: &mut Vec<usize>, i: usize, ang: f64) -> bool {
    let (a, b, c) = (pts[i - 1], pts[i], pts[i + 1]);
    let cos_lat = f64::cos(b[1] * DEG_TO_RAD).max(0.15);
    let la = crate::math::len2((a[0] - b[0]) * cos_lat, a[1] - b[1]);
    let lb = crate::math::len2((c[0] - b[0]) * cos_lat, c[1] - b[1]);
    let min_l = la.min(lb);
    if min_l > 1e-6 {
        for &frac in &[0.40_f64, 0.28, 0.16] {
            let fa = (min_l * frac / la).min(0.45);
            let fb = (min_l * frac / lb).min(0.45);
            let q = [((b[0] + (a[0] - b[0]) * fa) as f32 as f64), ((b[1] + (a[1] - b[1]) * fa) as f32 as f64)];
            let r = [((b[0] + (c[0] - b[0]) * fb) as f32 as f64), ((b[1] + (c[1] - b[1]) * fb) as f32 as f64)];
            if crate::math::len2(q[0] - r[0], q[1] - r[1]) < 1e-6 {
                continue;
            }
            let ang_q = turn_angle_deg(a, q, r);
            let ang_r = turn_angle_deg(q, r, c);
            if ang_q < ang - 6.0
                && ang_r < ang - 6.0
                && segment_stays_ocean(state, a, q, hints[i - 1])
                && segment_stays_ocean(state, q, r, hints[i])
                && segment_stays_ocean(state, r, c, hints[i + 1])
            {
                let h = hints[i];
                pts[i] = q;
                pts.insert(i + 1, r);
                hints.insert(i + 1, h);
                return true;
            }
        }
    }
    false
}

/// One walk along the polyline fixing each hairpin by the first of deletion, detour collapse,
/// inward pull or bevel that is ocean-safe. Returns whether any point changed.
fn fix_hairpins_once(state: &WorldState, pts: &mut Vec<Point2D>, hints: &mut Vec<usize>, max_deg: f64, max_pts: usize) -> bool {
    let mut changed = false;
    let mut i = 1usize;
    while i + 1 < pts.len() {
        let a = pts[i - 1];
        let b = pts[i];
        let c = pts[i + 1];
        let ang = turn_angle_deg(a, b, c);
        if ang <= max_deg {
            i += 1;
            continue;
        }
        // 1. Direct deletion if `a -> c` stays in ocean.
        if segment_stays_ocean(state, a, c, hints[i - 1]) {
            pts.remove(i);
            hints.remove(i);
            changed = true;
            if i > 1 {
                i -= 1;
            }
            continue;
        }
        // 1b. Collapse 2- or 3-vertex offshore bounce/detour around `i` when ocean-safe.
        if let Some(lo) = collapse_detour_around(state, pts, hints, i) {
            changed = true;
            i = lo.max(1);
            continue;
        }
        // 2. Pull `b` toward chord midpoint `0.5*(a + c)`.
        if pull_hairpin_toward_chord(state, pts, hints, i, ang) {
            changed = true;
            i += 1;
            continue;
        }
        // 3. Isosceles equal-length bevel `(q, r)` ONLY when it strictly reduces BOTH turn angles.
        if pts.len() < max_pts && bevel_hairpin(state, pts, hints, i, ang) {
            changed = true;
            i += 1;
        }
        i += 1;
    }
    changed
}

/// Eliminates any interior offshore hairpin (`turn_angle_deg > max_deg`, e.g. `88°`) via ocean-safe
/// multi-step shortcutting, vertex removal, inward pull, or angle-reducing corner beveling,
/// strictly capping vertex count to prevent exponential growth, then re-checks for zero self-crossings.
pub(super) fn eliminate_offshore_hairpins(
    state: &WorldState,
    pts: &mut Vec<Point2D>,
    hints: &mut Vec<usize>,
    max_deg: f64,
) -> bool {
    let mut changed_any = false;
    let max_pts = (pts.len() * 2 + 32).min(480);
    for _pass in 0..8 {
        if pts.len() < 3 {
            break;
        }
        let mut changed = fix_hairpins_once(state, pts, hints, max_deg, max_pts);
        if prune_sea_self_crossings(state, pts, hints) {
            changed = true;
        }
        if !changed {
            break;
        }
        changed_any = true;
    }
    changed_any
}
