//! Systemic coastal-grazing elimination (near-mouth clean breach exit + upstream inland
//! deflection) for non-delta ocean mouths. Delegates estuary & final-approach smoothing to
//! `coastal_relax.rs`.

use super::coastal_lasso::unwind_coastal_lasso;
use super::coastal_relax::{relax_estuary_funnel, straighten_final_approach};
use super::coastal_stem::CoastalStem;
use super::coastal_unwind::deflect_remaining_grazes;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::RiverMouthKind;
use crate::gen::spline::Point2D;

/// Resolves near-mouth & upstream ocean coastline grazing so ZERO non-delta rivers run parallel
/// behind a coastline stroke or trap hairline coastal slivers, and relaxes estuary mouth bends
/// into smooth flared funnels.
pub(super) fn resolve_ocean_coastal_approach(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    stem: &mut CoastalStem<'_>,
    mouth_kind: RiverMouthKind,
    prepended_lake_start: bool,
    last_conf_idx: Option<usize>,
) {
    if stem.pts.len() < 5 || mouth_kind == RiverMouthKind::Delta {
        return;
    }
    let min_start = if prepended_lake_start { 3 } else { 2 };

    // Phase 0: Unwind any multi-kilometer coastal lasso (`|ΣΔθ| > 135°` or `path_len / chord > 1.55`)
    // strictly downstream of `last_conf_idx` BEFORE breach/funnel relaxation!
    unwind_coastal_lasso(surf, finalized_grid, stem, min_start, last_conf_idx);

    // Phase A: First-breach clean coastal exit within the final ~11 km (strictly downstream of
    // any tributary confluence so parent-tributary topology is preserved!).
    let breach_floor = last_conf_idx
        .map(|c| c + 3)
        .unwrap_or(min_start + 2)
        .max((stem.pts.len() * 3) / 10)
        .max(5);
    try_first_breach_exit(surf, stem, mouth_kind, breach_floor);

    // Phase B: Deflect any remaining upstream or confluence-protected grazing bends cleanly INLAND
    // along `-wn` so every vertex >= 500 m upstream of the mouth clears the ocean shoreline!
    deflect_remaining_grazes(surf, stem.pts, stem.widths, mouth_kind, min_start);

    // Phase C: Relax estuary funnel S-bends (`R1`, `R13`) & straighten oblique/hooked simple/ria
    // final approaches (`R31`, `R32`, `R43`) into smooth perpendicular ocean entries.
    if let (Some(sp), Some(wn)) = (*stem.shore_pt, *stem.shore_outward_normal) {
        if mouth_kind == RiverMouthKind::Estuary {
            relax_estuary_funnel(surf, stem.pts, stem.widths, min_start, last_conf_idx, sp, wn);
        } else {
            straighten_final_approach(surf, stem.pts, min_start, last_conf_idx, sp, wn);
        }
    }

    // Re-check for any residual coastal lasso after breach/deflection/funnel relaxation.
    unwind_coastal_lasso(surf, finalized_grid, stem, min_start, last_conf_idx);

    // Phase D: Safety truncation if any relaxation introduced an earlier exact shoreline crossing.
    if stem.pts.len() >= 4 {
        let scan_s = min_start.min(stem.pts.len() - 2);
        if let Some((seg_i, _, sp, _, _, wn)) =
            surf.water_boundary.find_first_shoreline_crossing(surf.state, stem.pts, scan_s, 0)
        {
            if seg_i + 2 < stem.pts.len() {
                let keep = seg_i + 2;
                stem.truncate(keep);
                *stem.pts.last_mut().unwrap() = sp;
                stem.set_shore(sp, wn);
                // Re-verify coastal lasso after Phase D early-crossing truncation shifted the 8 km window!
                unwind_coastal_lasso(surf, finalized_grid, stem, min_start, last_conf_idx);
            }
        }
    }
}

#[inline]
pub(super) fn effective_half_width(widths: &[f64], dist_back: &[f64], k: usize, mouth_kind: RiverMouthKind) -> f64 {
    let base_hw = (widths[k] * 0.5).max(10.0);
    let db = dist_back[k];
    match mouth_kind {
        RiverMouthKind::Estuary => (base_hw * (1.0 + 3.0 * (-db / 9_000.0).exp())).min(1250.0),
        RiverMouthKind::Ria => (base_hw * (1.0 + 1.65 * (-db / 7_000.0).exp())).min(680.0),
        _ => base_hw * (1.0 + 0.55 * (-db / 2_400.0).exp()),
    }
}

pub(super) fn compute_dist_back(surf: &HydroSurface<'_>, pts: &[Point2D]) -> Vec<f64> {
    let n = pts.len();
    let mut db = vec![0.0_f64; n];
    for i in (0..n.saturating_sub(1)).rev() {
        db[i] = db[i + 1] + surf.dist_m(pts[i], pts[i + 1]);
    }
    db
}

/// A place where a stem grazing the coast can break straight out to sea: the anchor vertex the
/// exit leaves from, and the shoreline point and outward normal it aims for (both move to the
/// true crossing if the exit meets the shoreline early).
struct BreachExit {
    p_anc: Point2D,
    sp: Point2D,
    wn: [f64; 2],
    cell_hint: usize,
}

/// First-breach clean coastal exit: where the lower stem first comes within breaching distance of
/// the ocean, cut it there and run it out to the shoreline along a short dry curve.
fn try_first_breach_exit(
    surf: &HydroSurface<'_>,
    stem: &mut CoastalStem<'_>,
    mouth_kind: RiverMouthKind,
    breach_floor: usize,
) {
    let n = stem.pts.len();
    if n < 6 || breach_floor + 2 >= n {
        return;
    }
    let db = compute_dist_back(surf, stem.pts);
    let Some((k_br, sp, wn, cell_hint)) = find_grazing_breach(surf, stem, &db, mouth_kind, breach_floor) else { return };
    let pts = &*stem.pts;

    let mut k_anc = k_br;
    let mut back_m = 0.0;
    while k_anc > breach_floor.saturating_sub(2).max(2) && back_m < 550.0 {
        back_m += surf.dist_m(pts[k_anc - 1], pts[k_anc]);
        k_anc -= 1;
    }
    let mut exit = BreachExit { p_anc: pts[k_anc], sp, wn, cell_hint };
    let dist_anc = surf.dist_m(exit.p_anc, sp).max(60.0);
    let steps = ((dist_anc / 240.0).ceil() as usize).clamp(2, 6);

    let tail_pts = match exit.dry_curve(surf, dist_anc, steps) {
        Some(curve) => curve,
        None => exit.straight_to_shore(surf),
    };

    let f_tail = stem.flux[k_br].max(stem.flux[k_anc]);
    let w_tail = stem.widths[k_br].max(stem.widths[k_anc]);
    let s_tail = stem.slopes[k_br];
    let b_tail = stem.mouth_blends[k_br];
    let keep = k_anc + 1;
    stem.truncate(keep);
    for p in tail_pts {
        stem.pts.push(p);
        stem.flux.push(f_tail);
        stem.widths.push(w_tail);
        stem.slopes.push(s_tail);
        stem.mouth_blends.push(b_tail);
    }
    stem.set_shore(exit.sp, exit.wn);
}

/// The first vertex from `breach_floor` on, 0.5–12.5 km from the mouth, that lies within
/// breaching distance of the ocean shoreline: `(vertex, shoreline point, outward normal, cell hint)`.
fn find_grazing_breach(
    surf: &HydroSurface<'_>,
    stem: &CoastalStem<'_>,
    db: &[f64],
    mouth_kind: RiverMouthKind,
    breach_floor: usize,
) -> Option<(usize, Point2D, [f64; 2], usize)> {
    let pts = &*stem.pts;
    let n = pts.len();
    let mut cell_hint = surf.nearest_cell(pts[breach_floor][0], pts[breach_floor][1], 0);

    for k in breach_floor..n.saturating_sub(2) {
        if db[k] < 520.0 || db[k] > 12_500.0 {
            continue;
        }
        cell_hint = surf.nearest_cell(pts[k][0], pts[k][1], cell_hint);
        if !surf.is_near_ocean_cell(cell_hint) {
            continue;
        }
        let eff_hw = effective_half_width(stem.widths, db, k, mouth_kind);
        let breach_r = (eff_hw * 1.35).max(165.0);
        if let Some((sp, _, _, wn, d)) = surf.water_boundary.nearest_ring_point_and_normal(surf.state, pts[k], breach_r, 0) {
            if d < breach_r {
                return Some((k, sp, wn, cell_hint));
            }
        }
    }
    None
}

impl BreachExit {
    /// The first curve from the anchor to the shoreline point that stays dry: quadratic Beziers
    /// pulled progressively less far landward of the shoreline, then the straight chord.
    fn dry_curve(&mut self, surf: &HydroSurface<'_>, dist_anc: f64, steps: usize) -> Option<Vec<Point2D>> {
        for &pull_frac in &[0.42_f64, 0.28, 0.16, 0.0] {
            let land_pre = surf.offset_m(
                self.sp,
                -self.wn[0] * (dist_anc * pull_frac).min(380.0),
                -self.wn[1] * (dist_anc * pull_frac).min(380.0),
            );
            if let Some(cand) = self.dry_curve_through(surf, land_pre, pull_frac > 0.0, steps) {
                return Some(cand);
            }
        }
        None
    }

    /// One candidate exit of `steps` points (a Bezier through `land_pre` when `curved`, else the
    /// chord). `None` if a point before the last leaves dry land; if the last step crosses the
    /// shoreline early, the exit ends on that crossing instead.
    fn dry_curve_through(&mut self, surf: &HydroSurface<'_>, land_pre: Point2D, curved: bool, steps: usize) -> Option<Vec<Point2D>> {
        let (p_anc, sp) = (self.p_anc, self.sp);
        let mut cand = Vec::with_capacity(steps);
        let mut prev = p_anc;
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let om = 1.0 - t;
            let p = if s == steps {
                sp
            } else if curved {
                [
                    om * om * p_anc[0] + 2.0 * om * t * land_pre[0] + t * t * sp[0],
                    om * om * p_anc[1] + 2.0 * om * t * land_pre[1] + t * t * sp[1],
                ]
            } else {
                [p_anc[0] + (sp[0] - p_anc[0]) * t, p_anc[1] + (sp[1] - p_anc[1]) * t]
            };
            if s < steps {
                let c = surf.nearest_cell(p[0], p[1], self.cell_hint);
                if !surf.is_strictly_inland(p, c)
                    || surf.water_boundary.exact_segment_crossing(surf.state, prev, p, 0).is_some()
                {
                    return None;
                }
            } else if let Some((t_hit, hit_sp, _, _, hit_wn)) =
                surf.water_boundary.exact_segment_crossing(surf.state, prev, p, 0)
            {
                if t_hit < 0.98 {
                    self.sp = hit_sp;
                    self.wn = hit_wn;
                    cand.push(hit_sp);
                    break;
                }
            }
            cand.push(p);
            prev = p;
        }
        if cand.is_empty() {
            return None;
        }
        Some(cand)
    }

    /// The exit of last resort: straight from the anchor to the shoreline (ending on the true
    /// crossing where the chord has one).
    fn straight_to_shore(&mut self, surf: &HydroSurface<'_>) -> Vec<Point2D> {
        if let Some((_, hit_sp, _, _, hit_wn)) = surf.water_boundary.exact_segment_crossing(surf.state, self.p_anc, self.sp, 0) {
            self.sp = hit_sp;
            self.wn = hit_wn;
        }
        vec![self.sp]
    }
}
