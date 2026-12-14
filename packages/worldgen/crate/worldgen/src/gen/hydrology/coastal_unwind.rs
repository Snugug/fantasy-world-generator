//! Rendered-land coastal lasso unwinding (visibility string-pulling + Laplacian smoothing)
//! and inland ocean-grazing deflection helpers.

use super::coastal_approach::{compute_dist_back, effective_half_width};
use super::coastal_lasso::reach_turn_and_sinuosity;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::RiverMouthKind;
use crate::gen::spline::Point2D;

/// Rendered-land, crossing-free visibility string-pulling + Laplacian unwinding (truncating
/// cleanly at any early ocean shoreline crossing) when peninsulas/lakes block a single Hermite chord.
#[allow(clippy::too_many_arguments)]
pub(super) fn relax_lasso_inland(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    slopes: &mut Vec<f64>,
    mouth_blends: &mut Vec<f64>,
    anc: usize,
    shore_pt: &mut Option<Point2D>,
    shore_outward_normal: &mut Option<[f64; 2]>,
) {
    let is_land = |p: Point2D| -> bool {
        surf.water_boundary.is_inside_landmass(surf.state, p)
            && surf.water_boundary.containing_lake(surf.state, p).is_none()
    };
    let seg_clear_land = |a: Point2D, b: Point2D, allow_end_shore: bool| -> bool {
        if finalized_grid.crosses_any_river(a, b, None, 0) {
            return false;
        }
        if !allow_end_shore && surf.water_boundary.exact_segment_crossing(surf.state, a, b, 0).is_some() {
            return false;
        }
        if allow_end_shore {
            if let Some((t_hit, _, _, _, _)) = surf.water_boundary.exact_segment_crossing(surf.state, a, b, 0) {
                if t_hit < 0.96 {
                    return false;
                }
            }
        }
        let d = surf.dist_m(a, b);
        let steps = ((d / 220.0).ceil() as usize).clamp(2, 24);
        for s in 1..steps {
            let t = s as f64 / steps as f64;
            let p = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            if !is_land(p) {
                return false;
            }
        }
        true
    };

    // Pass A0: Direct ocean bay-breach from `pts[anc..n-2]` across any concave bay/peninsula!
    // If a dry, river-free chord from `pts[i]` to a later vertex `pts[j]` hits the ocean shoreline
    // (`waterbody 0`), breaching straight into that bay collapses 270° bay-wrapping lassos in 1 step!
    if anc + 3 < pts.len() {
        let last_i = pts.len() - 1;
        let mut best_breach: Option<(usize, Point2D, [f64; 2])> = None;
        for i in (anc..(last_i.saturating_sub(2))).step_by(2) {
            for j in ((i + 3)..=last_i).rev().step_by(3) {
                if let Some((t_hit, hit_sp, _, _, hit_wn)) =
                    surf.water_boundary.exact_segment_crossing(surf.state, pts[i], pts[j], 0)
                {
                    if t_hit > 0.04 && t_hit < 0.96 && !finalized_grid.crosses_any_river(pts[i], hit_sp, None, 0) {
                        let d = surf.dist_m(pts[i], hit_sp);
                        if d >= 200.0 && d <= 9_000.0 {
                            let steps = ((d / 200.0).ceil() as usize).clamp(2, 24);
                            let dry = (1..steps).all(|s| {
                                let t = s as f64 / steps as f64;
                                is_land([pts[i][0] + (hit_sp[0] - pts[i][0]) * t, pts[i][1] + (hit_sp[1] - pts[i][1]) * t])
                            });
                            if dry {
                                best_breach = Some((i, hit_sp, hit_wn));
                                break;
                            }
                        }
                    }
                }
            }
            if best_breach.is_some() {
                break;
            }
        }
        if let Some((bi, hit_sp, hit_wn)) = best_breach {
            let d = surf.dist_m(pts[bi], hit_sp);
            let segs = ((d / 300.0).round() as usize).clamp(2, 20);
            let f_end = *flux.last().unwrap_or(&flux[bi]);
            let w_end = *widths.last().unwrap_or(&widths[bi]);
            let s_end = slopes[bi];
            let b_end = *mouth_blends.last().unwrap_or(&0.0);
            let keep = bi + 1;
            let p0 = pts[bi];
            let f0 = flux[bi];
            let w0 = widths[bi];
            let b0 = mouth_blends[bi];
            pts.truncate(keep);
            flux.truncate(keep);
            widths.truncate(keep);
            slopes.truncate(keep);
            mouth_blends.truncate(keep);
            for s in 1..=segs {
                let t = s as f64 / segs as f64;
                pts.push([p0[0] + (hit_sp[0] - p0[0]) * t, p0[1] + (hit_sp[1] - p0[1]) * t]);
                flux.push(f0 + (f_end - f0) * t);
                widths.push(w0 + (w_end - w0) * t);
                slopes.push(s_end);
                mouth_blends.push(b0 + (b_end - b0) * t);
            }
            *shore_pt = Some(hit_sp);
            *shore_outward_normal = Some(hit_wn);
        }
    }

    // Pass A: Greedy rendered-land visibility string-pulling on `pts[anc..]` collapses multi-km lassos!
    if anc + 3 < pts.len() {
        let mut keep_idx = Vec::with_capacity(pts.len() - anc);
        let mut i = anc;
        let last_i = pts.len() - 1;
        keep_idx.push(i);
        while i < last_i {
            let mut next_i = i + 1;
            for j in ((i + 2)..=last_i).rev() {
                if seg_clear_land(pts[i], pts[j], j == last_i) {
                    next_i = j;
                    break;
                }
            }
            keep_idx.push(next_i);
            i = next_i;
        }
        if keep_idx.len() < pts.len() - anc {
            let mut sub_pts = Vec::new();
            let mut sub_f = Vec::new();
            let mut sub_w = Vec::new();
            let mut sub_s = Vec::new();
            let mut sub_b = Vec::new();
            for win in keep_idx.windows(2) {
                let (ia, ib) = (win[0], win[1]);
                let d = surf.dist_m(pts[ia], pts[ib]);
                let segs = ((d / 320.0).round() as usize).clamp(1, 20);
                for s in 1..=segs {
                    let t = s as f64 / segs as f64;
                    sub_pts.push([pts[ia][0] + (pts[ib][0] - pts[ia][0]) * t, pts[ia][1] + (pts[ib][1] - pts[ia][1]) * t]);
                    sub_f.push(flux[ia] + (flux[ib] - flux[ia]) * t);
                    sub_w.push(widths[ia] + (widths[ib] - widths[ia]) * t);
                    sub_s.push(slopes[ib]);
                    sub_b.push(mouth_blends[ia] + (mouth_blends[ib] - mouth_blends[ia]) * t);
                }
            }
            let keep = anc + 1;
            pts.truncate(keep);
            flux.truncate(keep);
            widths.truncate(keep);
            slopes.truncate(keep);
            mouth_blends.truncate(keep);
            pts.extend(sub_pts);
            flux.extend(sub_f);
            widths.extend(sub_w);
            slopes.extend(sub_s);
            mouth_blends.extend(sub_b);
        }
    }

    // Pass B: Rendered-land Laplacian smoothing eliminates any residual vertex wiggle or sharp turn!
    for _pass in 0..48 {
        let n = pts.len();
        if anc + 3 >= n {
            break;
        }
        let (ct, _, sn) = reach_turn_and_sinuosity(surf, &pts[anc..]);
        if ct <= 108.0 && sn <= 1.35 {
            break;
        }
        let prev = pts.clone();
        let mut moved = false;
        for i in (anc + 1)..(n - 1) {
            let mid = [0.5 * (prev[i - 1][0] + prev[i + 1][0]), 0.5 * (prev[i - 1][1] + prev[i + 1][1])];
            let c = [prev[i][0] + (mid[0] - prev[i][0]) * 0.65, prev[i][1] + (mid[1] - prev[i][1]) * 0.65];
            if is_land(c)
                && !finalized_grid.crosses_any_river(pts[i - 1], c, None, 0)
                && !finalized_grid.crosses_any_river(c, prev[i + 1], None, 0)
            {
                pts[i] = c;
                moved = true;
            }
        }
        if let Some((seg_i, _, hit_sp, _, _, hit_wn)) =
            surf.water_boundary.find_first_shoreline_crossing(surf.state, pts, anc, 0)
        {
            if seg_i + 2 < pts.len() {
                let keep = seg_i + 2;
                pts.truncate(keep);
                flux.truncate(keep);
                widths.truncate(keep);
                slopes.truncate(keep);
                mouth_blends.truncate(keep);
                *pts.last_mut().unwrap() = hit_sp;
                *shore_pt = Some(hit_sp);
                *shore_outward_normal = Some(hit_wn);
                moved = true;
            }
        }
        if !moved {
            break;
        }
    }
}

/// Deflects inland vertices that still graze too close to the rendered ocean shoreline away from sea.
pub(super) fn deflect_remaining_grazes(
    surf: &HydroSurface<'_>,
    pts: &mut [Point2D],
    widths: &[f64],
    mouth_kind: RiverMouthKind,
    min_start: usize,
) {
    let n = pts.len();
    if n < 6 {
        return;
    }
    for _pass in 0..4 {
        let db = compute_dist_back(surf, pts);
        let mut cell_hint = surf.nearest_cell(pts[min_start][0], pts[min_start][1], 0);
        let mut moved_any = false;
        let mut moved = vec![false; n];
        for k in min_start..n.saturating_sub(2) {
            if db[k] < 500.0 {
                continue;
            }
            cell_hint = surf.nearest_cell(pts[k][0], pts[k][1], cell_hint);
            if !surf.is_near_ocean_cell(cell_hint) {
                continue;
            }
            let eff_hw = effective_half_width(widths, &db, k, mouth_kind);
            let min_clear = (eff_hw * 1.48).max(185.0);
            let Some((_, _, _, wn, d)) = surf.water_boundary.nearest_ring_point_and_normal(surf.state, pts[k], min_clear, 0)
            else {
                continue;
            };
            let need = (min_clear * 1.18 - d).clamp(30.0, 420.0);
            for &(off_idx, wt) in &[(-2isize, 0.25_f64), (-1, 0.60), (0, 1.0), (1, 0.60), (2, 0.25)] {
                let ti = k as isize + off_idx;
                if ti < min_start as isize || ti >= (n - 2) as isize {
                    continue;
                }
                let u = ti as usize;
                for &scale in &[1.0_f64, 0.65, 0.35] {
                    let cand = surf.offset_m(pts[u], -wn[0] * need * wt * scale, -wn[1] * need * wt * scale);
                    let cu = surf.nearest_cell(cand[0], cand[1], cell_hint);
                    if surf.is_strictly_inland(cand, cu) {
                        pts[u] = cand;
                        moved[u] = true;
                        moved_any = true;
                        break;
                    }
                }
            }
        }
        if !moved_any {
            break;
        }
        let prev = pts.to_vec();
        for k in (min_start + 1)..n.saturating_sub(2) {
            if !moved[k] && !moved[k - 1] && !moved[k + 1] {
                continue;
            }
            let cand = [
                0.25 * prev[k - 1][0] + 0.50 * prev[k][0] + 0.25 * prev[k + 1][0],
                0.25 * prev[k - 1][1] + 0.50 * prev[k][1] + 0.25 * prev[k + 1][1],
            ];
            let c = surf.nearest_cell(cand[0], cand[1], 0);
            if surf.is_strictly_inland(cand, c) && !surf.water_boundary.has_shoreline_within(cand, 175.0, 0) {
                pts[k] = cand;
            }
        }
    }
}

/// Replaces `pts[anc + 1..]` with an unwound coastal tail while linearly interpolating discharge,
/// width, slope, and mouth blend.
pub(super) fn apply_unwound_tail(
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    slopes: &mut Vec<f64>,
    mouth_blends: &mut Vec<f64>,
    anc: usize,
    tail: Vec<Point2D>,
) {
    let f0 = flux[anc];
    let f1 = (*flux.last().unwrap_or(&f0)).max(f0);
    let w0 = widths[anc];
    let w1 = *widths.last().unwrap_or(&w0);
    let s1 = *slopes.last().unwrap_or(&0.0004);
    let b0 = mouth_blends[anc];
    let b1 = *mouth_blends.last().unwrap_or(&b0);
    let m = tail.len().max(1);

    let keep = anc + 1;
    pts.truncate(keep);
    flux.truncate(keep);
    widths.truncate(keep);
    slopes.truncate(keep);
    mouth_blends.truncate(keep);
    for (k, p) in tail.into_iter().enumerate() {
        let u = (k + 1) as f64 / m as f64;
        pts.push(p);
        flux.push(f0 + (f1 - f0) * u);
        widths.push(w0 + (w1 - w0) * u);
        slopes.push(s1);
        mouth_blends.push(b0 + (b1 - b0) * u);
    }
}
