//! Systemic coastal-grazing elimination (near-mouth clean breach exit + upstream inland
//! deflection) for non-delta ocean mouths. Delegates estuary & final-approach smoothing to
//! `coastal_relax.rs`.

use super::coastal_lasso::unwind_coastal_lasso;
use super::coastal_relax::{relax_estuary_funnel, straighten_final_approach};
use super::coastal_unwind::deflect_remaining_grazes;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::RiverMouthKind;
use crate::gen::spline::Point2D;

/// Resolves near-mouth & upstream ocean coastline grazing so ZERO non-delta rivers run parallel
/// behind a coastline stroke or trap hairline coastal slivers, and relaxes estuary mouth bends
/// into smooth flared funnels.
#[allow(clippy::too_many_arguments)]
pub fn resolve_ocean_coastal_approach(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    slopes: &mut Vec<f64>,
    mouth_blends: &mut Vec<f64>,
    mouth_kind: RiverMouthKind,
    prepended_lake_start: bool,
    last_conf_idx: Option<usize>,
    shore_pt: &mut Option<Point2D>,
    shore_outward_normal: &mut Option<[f64; 2]>,
) {
    if pts.len() < 5 || mouth_kind == RiverMouthKind::Delta {
        return;
    }
    let min_start = if prepended_lake_start { 3 } else { 2 };

    // Phase 0: Unwind any multi-kilometer coastal lasso (`|ΣΔθ| > 135°` or `path_len / chord > 1.55`)
    // strictly downstream of `last_conf_idx` BEFORE breach/funnel relaxation!
    unwind_coastal_lasso(
        surf,
        finalized_grid,
        pts,
        flux,
        widths,
        slopes,
        mouth_blends,
        min_start,
        last_conf_idx,
        shore_pt,
        shore_outward_normal,
    );

    // Phase A: First-breach clean coastal exit within the final ~11 km (strictly downstream of
    // any tributary confluence so parent-tributary topology is preserved!).
    let breach_floor = last_conf_idx
        .map(|c| c + 3)
        .unwrap_or(min_start + 2)
        .max((pts.len() * 3) / 10)
        .max(5);
    try_first_breach_exit(
        surf,
        pts,
        flux,
        widths,
        slopes,
        mouth_blends,
        mouth_kind,
        breach_floor,
        shore_pt,
        shore_outward_normal,
    );

    // Phase B: Deflect any remaining upstream or confluence-protected grazing bends cleanly INLAND
    // along `-wn` so every vertex >= 500 m upstream of the mouth clears the ocean shoreline!
    deflect_remaining_grazes(surf, pts, widths, mouth_kind, min_start);

    // Phase C: Relax estuary funnel S-bends (`R1`, `R13`) & straighten oblique/hooked simple/ria
    // final approaches (`R31`, `R32`, `R43`) into smooth perpendicular ocean entries.
    if let (Some(sp), Some(wn)) = (*shore_pt, *shore_outward_normal) {
        if mouth_kind == RiverMouthKind::Estuary {
            relax_estuary_funnel(surf, pts, widths, min_start, last_conf_idx, sp, wn);
        } else {
            straighten_final_approach(surf, pts, min_start, last_conf_idx, sp, wn);
        }
    }

    // Re-check for any residual coastal lasso after breach/deflection/funnel relaxation.
    unwind_coastal_lasso(
        surf,
        finalized_grid,
        pts,
        flux,
        widths,
        slopes,
        mouth_blends,
        min_start,
        last_conf_idx,
        shore_pt,
        shore_outward_normal,
    );

    // Phase D: Safety truncation if any relaxation introduced an earlier exact shoreline crossing.
    if pts.len() >= 4 {
        let scan_s = min_start.min(pts.len() - 2);
        if let Some((seg_i, _, sp, _, _, wn)) =
            surf.water_boundary.find_first_shoreline_crossing(surf.state, pts, scan_s, 0)
        {
            if seg_i + 2 < pts.len() {
                let keep = seg_i + 2;
                pts.truncate(keep);
                flux.truncate(keep);
                widths.truncate(keep);
                slopes.truncate(keep);
                mouth_blends.truncate(keep);
                *pts.last_mut().unwrap() = sp;
                *shore_pt = Some(sp);
                *shore_outward_normal = Some(wn);
                // Re-verify coastal lasso after Phase D early-crossing truncation shifted the 8 km window!
                unwind_coastal_lasso(
                    surf,
                    finalized_grid,
                    pts,
                    flux,
                    widths,
                    slopes,
                    mouth_blends,
                    min_start,
                    last_conf_idx,
                    shore_pt,
                    shore_outward_normal,
                );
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

#[allow(clippy::too_many_arguments)]
fn try_first_breach_exit(
    surf: &HydroSurface<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    slopes: &mut Vec<f64>,
    mouth_blends: &mut Vec<f64>,
    mouth_kind: RiverMouthKind,
    breach_floor: usize,
    shore_pt: &mut Option<Point2D>,
    shore_outward_normal: &mut Option<[f64; 2]>,
) {
    let n = pts.len();
    if n < 6 || breach_floor + 2 >= n {
        return;
    }
    let db = compute_dist_back(surf, pts);
    let mut cell_hint = surf.nearest_cell(pts[breach_floor][0], pts[breach_floor][1], 0);

    let mut breach: Option<(usize, Point2D, [f64; 2])> = None;
    for k in breach_floor..n.saturating_sub(2) {
        if db[k] < 520.0 || db[k] > 12_500.0 {
            continue;
        }
        cell_hint = surf.nearest_cell(pts[k][0], pts[k][1], cell_hint);
        if !surf.is_near_ocean_cell(cell_hint) {
            continue;
        }
        let eff_hw = effective_half_width(widths, &db, k, mouth_kind);
        let breach_r = (eff_hw * 1.35).max(165.0);
        if let Some((sp, _, _, wn, d)) = surf.water_boundary.nearest_ring_point_and_normal(surf.state, pts[k], breach_r, 0) {
            if d < breach_r {
                breach = Some((k, sp, wn));
                break;
            }
        }
    }

    let Some((k_br, mut sp, mut wn)) = breach else { return };

    let mut k_anc = k_br;
    let mut back_m = 0.0;
    while k_anc > breach_floor.saturating_sub(2).max(2) && back_m < 550.0 {
        back_m += surf.dist_m(pts[k_anc - 1], pts[k_anc]);
        k_anc -= 1;
    }
    let p_anc = pts[k_anc];
    let dist_anc = surf.dist_m(p_anc, sp).max(60.0);
    let steps = ((dist_anc / 240.0).ceil() as usize).clamp(2, 6);

    let mut curve: Option<Vec<Point2D>> = None;
    for &pull_frac in &[0.42_f64, 0.28, 0.16, 0.0] {
        let land_pre = surf.offset_m(
            sp,
            -wn[0] * (dist_anc * pull_frac).min(380.0),
            -wn[1] * (dist_anc * pull_frac).min(380.0),
        );
        let mut cand = Vec::with_capacity(steps);
        let mut ok = true;
        let mut prev = p_anc;
        for s in 1..=steps {
            let t = s as f64 / steps as f64;
            let om = 1.0 - t;
            let p = if s == steps {
                sp
            } else if pull_frac > 0.0 {
                [
                    om * om * p_anc[0] + 2.0 * om * t * land_pre[0] + t * t * sp[0],
                    om * om * p_anc[1] + 2.0 * om * t * land_pre[1] + t * t * sp[1],
                ]
            } else {
                [p_anc[0] + (sp[0] - p_anc[0]) * t, p_anc[1] + (sp[1] - p_anc[1]) * t]
            };
            if s < steps {
                let c = surf.nearest_cell(p[0], p[1], cell_hint);
                if !surf.is_strictly_inland(p, c)
                    || surf.water_boundary.exact_segment_crossing(surf.state, prev, p, 0).is_some()
                {
                    ok = false;
                    break;
                }
            } else if let Some((t_hit, hit_sp, _, _, hit_wn)) =
                surf.water_boundary.exact_segment_crossing(surf.state, prev, p, 0)
            {
                if t_hit < 0.98 {
                    sp = hit_sp;
                    wn = hit_wn;
                    cand.push(hit_sp);
                    break;
                }
            }
            cand.push(p);
            prev = p;
        }
        if ok && !cand.is_empty() {
            curve = Some(cand);
            break;
        }
    }

    let tail_pts = curve.unwrap_or_else(|| {
        if let Some((_, hit_sp, _, _, hit_wn)) = surf.water_boundary.exact_segment_crossing(surf.state, p_anc, sp, 0) {
            sp = hit_sp;
            wn = hit_wn;
        }
        vec![sp]
    });

    let f_tail = flux[k_br].max(flux[k_anc]);
    let w_tail = widths[k_br].max(widths[k_anc]);
    let s_tail = slopes[k_br];
    let b_tail = mouth_blends[k_br];
    let keep = k_anc + 1;
    pts.truncate(keep);
    flux.truncate(keep);
    widths.truncate(keep);
    slopes.truncate(keep);
    mouth_blends.truncate(keep);
    for p in tail_pts {
        pts.push(p);
        flux.push(f_tail);
        widths.push(w_tail);
        slopes.push(s_tail);
        mouth_blends.push(b_tail);
    }
    *shore_pt = Some(sp);
    *shore_outward_normal = Some(wn);
}
