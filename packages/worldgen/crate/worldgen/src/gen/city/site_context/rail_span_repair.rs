//! Repairing a stretch of a rail branch that dips into water between two dry vertices on the
//! same bank: a dry Hermite or straight bridge, else projection onto the bank and smoothing.

use super::rail_bank_guard::{is_rail_wet, points_on_same_bank, project_onto_dry_bank, segment_hits_water};
use super::site_queries::SiteQueries;
use crate::gen::city::geom_helpers::Pt;

/// A cubic Hermite (or, at `scale == 0`, straight) run of `steps` steps from `p0` to `p1`
/// with end tangents `m0` and `m1`, if every step of it stays out of the water.
fn dry_bridge(q: &SiteQueries, p0: Pt, p1: Pt, m0: Pt, m1: Pt, scale: f64, steps: usize) -> Option<Vec<Pt>> {
    let mut cand: Vec<Pt> = Vec::with_capacity(steps + 1);
    cand.push(p0);
    let mut all_dry = true;
    for s in 1..steps {
        let u = s as f64 / steps as f64;
        let u2 = u * u;
        let u3 = u2 * u;
        let pt = if scale == 0.0 {
            [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u]
        } else {
            let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
            let h10 = u3 - 2.0 * u2 + u;
            let h01 = -2.0 * u3 + 3.0 * u2;
            let h11 = u3 - u2;
            [
                h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
                h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
            ]
        };
        if segment_hits_water(q, *cand.last().unwrap(), pt, 5.5) {
            all_dry = false;
            break;
        }
        cand.push(pt);
    }
    if all_dry && !segment_hits_water(q, *cand.last().unwrap(), p1, 5.5) {
        cand.push(p1);
        return Some(cand);
    }
    None
}

/// Pass 1: replaces `branch[lo..=hi]` with the first dry bridge found, trying ever flatter
/// end tangents and last a straight chord. Returns whether one was found.
fn bridge_span_dry(q: &SiteQueries, branch: &mut [Pt], lo: usize, hi: usize) -> bool {
    let m = branch.len();
    let p0 = branch[lo];
    let p1 = branch[hi];
    let steps = hi - lo;
    let chord = crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]).max(1.0);
    let t0_vec = if lo > 0 { [p0[0] - branch[lo - 1][0], p0[1] - branch[lo - 1][1]] } else { [p1[0] - p0[0], p1[1] - p0[1]] };
    let t1_vec = if hi + 1 < m { [branch[hi + 1][0] - p1[0], branch[hi + 1][1] - p1[1]] } else { [p1[0] - p0[0], p1[1] - p0[1]] };
    let l0 = crate::math::len2(t0_vec[0], t0_vec[1]).max(1e-6);
    let l1 = crate::math::len2(t1_vec[0], t1_vec[1]).max(1e-6);

    for &scale in &[0.35_f64, 0.22, 0.12, 0.0] {
        let m0 = [(t0_vec[0] / l0) * chord * scale, (t0_vec[1] / l0) * chord * scale];
        let m1 = [(t1_vec[0] / l1) * chord * scale, (t1_vec[1] / l1) * chord * scale];
        if let Some(cand) = dry_bridge(q, p0, p1, m0, m1, scale, steps) {
            for (k, pt) in cand.into_iter().enumerate() {
                branch[lo + k] = pt;
            }
            return true;
        }
    }
    false
}

/// Pass 2: moves every wet or wrong-bank vertex strictly inside the span onto the dry bank of
/// its start, falling back to the chord point, its projection, or the nearer end.
fn project_span_onto_bank(q: &SiteQueries, branch: &mut [Pt], lo: usize, hi: usize) {
    let p0 = branch[lo];
    let p1 = branch[hi];
    let steps = hi - lo;
    let target_comp = q.bank_grid.as_ref().map_or(0, |bg| bg.component_at(p0[0], p0[1]));
    for (k, p) in branch.iter_mut().enumerate().take(hi).skip(lo + 1) {
        let at = *p;
        let wrong_bank = target_comp > 0
            && q.bank_grid.as_ref().is_some_and(|bg| {
                let c = bg.component_at(at[0], at[1]);
                c > 0 && c != target_comp
            });
        if is_rail_wet(q, at[0], at[1], 5.5) || wrong_bank {
            if let Some(moved) = project_onto_dry_bank(q, at, p0, target_comp) {
                *p = moved;
            } else {
                let u = (k - lo) as f64 / steps as f64;
                let lin = [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u];
                if !is_rail_wet(q, lin[0], lin[1], 5.5) {
                    *p = lin;
                } else if let Some(moved) = project_onto_dry_bank(q, lin, p0, target_comp) {
                    *p = moved;
                } else {
                    *p = if u < 0.5 { p0 } else { p1 };
                }
            }
        }
    }
}

/// Four passes of Laplacian smoothing over the span's inner vertices, keeping each move dry.
fn smooth_span_dry(q: &SiteQueries, branch: &mut [Pt], lo: usize, hi: usize) {
    let steps = hi - lo;
    for _ in 0..4 {
        let prev = branch[lo..=hi].to_vec();
        for s in 1..steps {
            let a = prev[s - 1];
            let b = prev[s];
            let c = prev[s + 1];
            let cand = [0.25 * a[0] + 0.5 * b[0] + 0.25 * c[0], 0.25 * a[1] + 0.5 * b[1] + 0.25 * c[1]];
            if !is_rail_wet(q, cand[0], cand[1], 7.0) {
                branch[lo + s] = cand;
            }
        }
    }
}

/// Repairs a same-bank wet span `branch[lo..=hi]` via a dry cubic Hermite / straight chord
/// (Pass 1) or same-bank dry projection + spiral fallback + dry Laplacian smooth (Pass 2).
pub(super) fn repair_same_bank_span(q: &SiteQueries, branch: &mut [Pt], lo: usize, hi: usize) {
    if hi <= lo + 1 {
        return;
    }
    let p0 = branch[lo];
    let p1 = branch[hi];
    if is_rail_wet(q, p0[0], p0[1], 5.0) || is_rail_wet(q, p1[0], p1[1], 5.0) || !points_on_same_bank(q, p0, p1) {
        return;
    }
    if bridge_span_dry(q, branch, lo, hi) {
        return;
    }

    project_span_onto_bank(q, branch, lo, hi);
    smooth_span_dry(q, branch, lo, hi);
}
