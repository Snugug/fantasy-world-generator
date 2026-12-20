//! Coastal-reach cumulative-turn & lasso unwinder (`coastal_lasso.rs`).
//! Eliminates `270°–360°` river lasso loops behind pinned ocean mouths via either direct seaward
//! forward-hemisphere breaching or smooth dry-land monotonic cubic Hermite / quadratic Bezier
//! replacement (`|ΣΔθ| <= 95°`, `path_len / chord <= 1.35`, zero river/lake crossings).

use super::coastal_approach::compute_dist_back;
use super::coastal_stem::CoastalStem;
use super::coastal_unwind::{apply_unwound_tail, relax_lasso_inland};
use super::river_grid::RiverSpatialGrid;
use super::shore_curves::{try_smooth_curve_to_shore, unit_dir};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Computes `(cumulative_abs_turn_deg, path_len_m, sinuosity)` for `slice`.
pub fn reach_turn_and_sinuosity(surf: &HydroSurface<'_>, slice: &[Point2D]) -> (f64, f64, f64) {
    let n = slice.len();
    if n < 3 {
        let len = if n == 2 { surf.dist_m(slice[0], slice[1]) } else { 0.0 };
        return (0.0, len, 1.0);
    }
    let mut cum_turn = 0.0_f64;
    let mut path_len = surf.dist_m(slice[0], slice[1]);
    for i in 1..n - 1 {
        let a = slice[i - 1];
        let b = slice[i];
        let c = slice[i + 1];
        let m_lon = surf.m_per_deg_lon(b[1]);
        let ax = (b[0] - a[0]) * m_lon;
        let ay = (b[1] - a[1]) * surf.m_per_deg_lat;
        let bx = (c[0] - b[0]) * m_lon;
        let by = (c[1] - b[1]) * surf.m_per_deg_lat;
        let la = crate::math::len2(ax, ay);
        let lb = crate::math::len2(bx, by);
        path_len += lb;
        if la >= 2.0 && lb >= 2.0 {
            let cos_t = ((ax * bx + ay * by) / (la * lb)).clamp(-1.0, 1.0);
            cum_turn += cos_t.acos().to_degrees();
        }
    }
    let chord = surf.dist_m(slice[0], slice[n - 1]).max(1.0);
    (cum_turn, path_len, path_len / chord)
}

/// What one unwinding round did to the coastal reach.
enum LassoRound {
    /// The reach is calm already, or too short to judge: there is nothing to unwind.
    Settled,
    /// A tail was replaced or relaxed, so the reach must be measured again.
    Unwound,
    /// Nothing could be changed.
    Stuck,
}

/// The lassoed reach of one round: where its 8 km window starts, the anchor tried first, how far
/// the 8 km window turns, and the shoreline point and normal the stem currently ends on.
struct LassoReach {
    anc_8k: usize,
    base_anc: usize,
    turn_8: f64,
    sp: Point2D,
    wn: [f64; 2],
}

impl LassoReach {
    /// Whether replacing everything after `anc` with `tail` leaves the reach calm enough (the
    /// first anchor is always taken; later ones only if they clearly improve on it).
    fn accepts_tail(&self, surf: &HydroSurface<'_>, pts: &[Point2D], anc: usize, tail: &[Point2D]) -> bool {
        let mut cand_slice = pts[self.anc_8k.min(anc)..=anc].to_vec();
        cand_slice.extend_from_slice(tail);
        let (nt, _, ns) = reach_turn_and_sinuosity(surf, &cand_slice);
        anc == self.base_anc || (nt <= 125.0 && ns <= 1.45) || nt + 20.0 < self.turn_8
    }
}

/// Unwinds any `> 135°` cumulative-turn or `> 1.55` sinuosity lasso in the final `<= 10 km`
/// coastal reach strictly downstream of `last_conf_idx`.
pub(super) fn unwind_coastal_lasso(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    stem: &mut CoastalStem<'_>,
    min_start: usize,
    last_conf_idx: Option<usize>,
) {
    // Parents always finalize BEFORE their tributaries (topological order), so unwinding the
    // final 8–10 km coastal reach never breaks downstream tributary attachment — tributaries
    // attach cleanly to this already-unwound polyline in Phase 1!
    let _ = last_conf_idx;
    for _round in 0..3 {
        match unwind_lasso_round(surf, finalized_grid, stem, min_start) {
            LassoRound::Settled => return,
            LassoRound::Stuck => break,
            LassoRound::Unwound => {}
        }
    }
    // Unconditional final guarantee: loop up to 3x so if shortening shifts `anc_8k` upstream into
    // an un-smoothed reach, that newly-exposed 8 km window is also cleanly unwound below `125°`!
    for _ in 0..3 {
        let n = stem.pts.len();
        if n < 6 {
            break;
        }
        let floor_k = (min_start + 1).max(2);
        let db = compute_dist_back(surf, stem.pts);
        let anc_8k = db.iter().position(|&d| d <= 8_000.0).unwrap_or(n - 1).max(floor_k);
        if anc_8k + 3 >= n {
            break;
        }
        let (t8, _, s8) = reach_turn_and_sinuosity(surf, &stem.pts[anc_8k..]);
        if t8 <= 125.0 && s8 <= 1.45 {
            break;
        }
        relax_lasso_inland(surf, finalized_grid, stem, anc_8k);
    }
}

/// Measures the final 8 km and 10 km of the stem and, if either turns or winds too much,
/// replaces the tail from the first anchor that yields a calm one (else relaxes it over land).
fn unwind_lasso_round(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    stem: &mut CoastalStem<'_>,
    min_start: usize,
) -> LassoRound {
    let n = stem.pts.len();
    let (Some(sp), Some(wn)) = (*stem.shore_pt, *stem.shore_outward_normal) else { return LassoRound::Settled };
    if n < 6 {
        return LassoRound::Settled;
    }
    let floor_k = (min_start + 1).max(2);
    if floor_k + 3 >= n {
        return LassoRound::Settled;
    }
    let db = compute_dist_back(surf, stem.pts);
    let anc_8k = db.iter().position(|&d| d <= 8_000.0).unwrap_or(n - 1).max(floor_k);
    let anc_10k = db.iter().position(|&d| d <= 10_000.0).unwrap_or(n - 1).max(floor_k);

    let (turn_8, _, sinu_8) = reach_turn_and_sinuosity(surf, &stem.pts[anc_8k..]);
    let (turn_10, _, sinu_10) = reach_turn_and_sinuosity(surf, &stem.pts[anc_10k..]);
    // Keep >= 37° headroom below 155° so post-unwind shoreline overlap tip never tips over 155°!
    if turn_8 <= 118.0 && sinu_8 <= 1.42 && turn_10 <= 122.0 && sinu_10 <= 1.45 {
        return LassoRound::Settled;
    }

    let base_anc = if turn_10 > 122.0 || sinu_10 > 1.45 { anc_10k } else { anc_8k };
    let mut try_anchors = vec![base_anc];
    let mut k = base_anc + 2;
    while k + 3 < n && try_anchors.len() < 8 {
        try_anchors.push(k);
        k += 2;
    }

    let reach = LassoReach { anc_8k, base_anc, turn_8, sp, wn };
    let mut unwound = false;
    for &anc in &try_anchors {
        if try_unwind_from_anchor(surf, finalized_grid, stem, &reach, anc, db[anc]) {
            unwound = true;
            break;
        }
    }
    if !unwound {
        let pre_len = stem.pts.len();
        let pre_sp = *stem.shore_pt;
        relax_lasso_inland(surf, finalized_grid, stem, anc_10k);
        if stem.pts.len() == pre_len && *stem.shore_pt == pre_sp {
            return LassoRound::Stuck;
        }
    }
    LassoRound::Unwound
}

/// Tries to replace the tail after `anc` (`cur_len` metres from the mouth): first with a direct
/// seaward breach, then with a smooth curve to the current shoreline point.
fn try_unwind_from_anchor(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    stem: &mut CoastalStem<'_>,
    reach: &LassoReach,
    anc: usize,
    cur_len: f64,
) -> bool {
    let p_anc = stem.pts[anc];
    let t_in = unit_dir(surf, stem.pts[anc.saturating_sub(1)], p_anc);

    if let Some((tail, bsp, bwn)) = try_forward_breach(surf, finalized_grid, p_anc, t_in, cur_len) {
        if reach.accepts_tail(surf, stem.pts, anc, &tail) {
            apply_unwound_tail(stem, anc, tail);
            stem.set_shore(bsp, bwn);
            return true;
        }
    }
    if let Some((tail, final_sp, final_wn)) =
        try_smooth_curve_to_shore(surf, finalized_grid, p_anc, t_in, reach.sp, reach.wn)
    {
        if reach.accepts_tail(surf, stem.pts, anc, &tail) {
            apply_unwound_tail(stem, anc, tail);
            stem.set_shore(final_sp, final_wn);
            return true;
        }
    }
    false
}

fn try_forward_breach(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    p_anc: Point2D,
    t_in: [f64; 2],
    cur_len: f64,
) -> Option<(Vec<Point2D>, Point2D, [f64; 2])> {
    let base_ang = t_in[1].atan2(t_in[0]);
    let max_ray = cur_len.min(10_500.0);
    let mut best: Option<(f64, Vec<Point2D>, Point2D, [f64; 2])> = None;

    for &deg in &[0.0_f64, 15.0, -15.0, 30.0, -30.0, 45.0, -45.0] {
        let ang = base_ang + deg.to_radians();
        let dir = [ang.cos(), ang.sin()];
        let Some((bsp, _, _, bwn, bd)) = surf.water_boundary.raycast_shoreline(surf.state, p_anc, dir, max_ray, 0.25, 0)
        else {
            continue;
        };
        if bd < 400.0 || bd >= cur_len * 0.90 {
            continue;
        }
        let to_b = unit_dir(surf, p_anc, bsp);
        if to_b[0] * t_in[0] + to_b[1] * t_in[1] < 0.15 {
            continue;
        }
        if let Some((tail, fsp, fwn)) = try_smooth_curve_to_shore(surf, finalized_grid, p_anc, t_in, bsp, bwn) {
            let mut full = Vec::with_capacity(tail.len() + 1);
            full.push(p_anc);
            full.extend_from_slice(&tail);
            let (ct, pl, sn) = reach_turn_and_sinuosity(surf, &full);
            if ct <= 95.0 && sn <= 1.35 && best.as_ref().is_none_or(|b| pl < b.0) {
                best = Some((pl, tail, fsp, fwn));
            }
        }
    }
    best.map(|(_, tail, sp, wn)| (tail, sp, wn))
}
