//! Rendered-land coastal lasso unwinding (visibility string-pulling + Laplacian smoothing)
//! and inland ocean-grazing deflection helpers.

use super::coastal_approach::{compute_dist_back, effective_half_width};
use super::coastal_lasso::reach_turn_and_sinuosity;
use super::coastal_stem::CoastalStem;
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::core::RiverMouthKind;
use crate::gen::spline::Point2D;

/// Dry-land tests against the rendered coastline, the lakes and the rivers finalized so far.
struct RenderedLand<'a> {
    surf: &'a HydroSurface<'a>,
    finalized_grid: &'a RiverSpatialGrid,
}

impl RenderedLand<'_> {
    /// Whether `p` is on rendered land and not in a lake.
    fn is_land(&self, p: Point2D) -> bool {
        let surf = self.surf;
        surf.water_boundary.is_inside_landmass(surf.state, p)
            && surf.water_boundary.containing_lake(surf.state, p).is_none()
    }

    /// Whether the chord `a -> b` stays on land clear of every finalized river; with
    /// `allow_end_shore` it may meet the ocean shoreline in its last 4%.
    fn seg_clear_land(&self, a: Point2D, b: Point2D, allow_end_shore: bool) -> bool {
        let surf = self.surf;
        if self.finalized_grid.crosses_any_river(a, b, None, 0) {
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
            if !self.is_land(p) {
                return false;
            }
        }
        true
    }

    /// The first vertex `i >= anc` from which a dry, river-free chord toward a later vertex hits
    /// the ocean shoreline: `(i, shoreline point, outward normal)`.
    fn find_bay_breach(&self, pts: &[Point2D], anc: usize) -> Option<(usize, Point2D, [f64; 2])> {
        let surf = self.surf;
        let last_i = pts.len() - 1;
        for i in (anc..(last_i.saturating_sub(2))).step_by(2) {
            for j in ((i + 3)..=last_i).rev().step_by(3) {
                if let Some((t_hit, hit_sp, _, _, hit_wn)) =
                    surf.water_boundary.exact_segment_crossing(surf.state, pts[i], pts[j], 0)
                {
                    if t_hit > 0.04 && t_hit < 0.96 && !self.finalized_grid.crosses_any_river(pts[i], hit_sp, None, 0) {
                        let d = surf.dist_m(pts[i], hit_sp);
                        if (200.0..=9_000.0).contains(&d) {
                            let steps = ((d / 200.0).ceil() as usize).clamp(2, 24);
                            let dry = (1..steps).all(|s| {
                                let t = s as f64 / steps as f64;
                                self.is_land([pts[i][0] + (hit_sp[0] - pts[i][0]) * t, pts[i][1] + (hit_sp[1] - pts[i][1]) * t])
                            });
                            if dry {
                                return Some((i, hit_sp, hit_wn));
                            }
                        }
                    }
                }
            }
        }
        None
    }

    /// Greedy visibility chain over `pts[anc..]`: from each kept vertex, the farthest later vertex
    /// it can reach over clear land.
    fn visible_chain(&self, pts: &[Point2D], anc: usize) -> Vec<usize> {
        let mut keep_idx = Vec::with_capacity(pts.len() - anc);
        let mut i = anc;
        let last_i = pts.len() - 1;
        keep_idx.push(i);
        while i < last_i {
            let mut next_i = i + 1;
            for j in ((i + 2)..=last_i).rev() {
                if self.seg_clear_land(pts[i], pts[j], j == last_i) {
                    next_i = j;
                    break;
                }
            }
            keep_idx.push(next_i);
            i = next_i;
        }
        keep_idx
    }
}

/// Rendered-land, crossing-free visibility string-pulling + Laplacian unwinding (truncating
/// cleanly at any early ocean shoreline crossing) when peninsulas/lakes block a single Hermite chord.
pub(super) fn relax_lasso_inland(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    stem: &mut CoastalStem<'_>,
    anc: usize,
) {
    let land = RenderedLand { surf, finalized_grid };

    // Pass A0: Direct ocean bay-breach from `pts[anc..n-2]` across any concave bay/peninsula!
    // If a dry, river-free chord from `pts[i]` to a later vertex `pts[j]` hits the ocean shoreline
    // (`waterbody 0`), breaching straight into that bay collapses 270° bay-wrapping lassos in 1 step!
    if anc + 3 < stem.pts.len() {
        if let Some((bi, hit_sp, hit_wn)) = land.find_bay_breach(stem.pts, anc) {
            breach_into_bay(surf, stem, bi, hit_sp);
            stem.set_shore(hit_sp, hit_wn);
        }
    }

    // Pass A: Greedy rendered-land visibility string-pulling on `pts[anc..]` collapses multi-km lassos!
    if anc + 3 < stem.pts.len() {
        let keep_idx = land.visible_chain(stem.pts, anc);
        if keep_idx.len() < stem.pts.len() - anc {
            resample_visible_chain(surf, stem, anc, &keep_idx);
        }
    }

    // Pass B: Rendered-land Laplacian smoothing eliminates any residual vertex wiggle or sharp turn!
    smooth_lasso_over_land(&land, stem, anc);
}

/// Replaces everything after vertex `bi` with a straight, evenly stepped run to the shoreline
/// point `hit_sp`, interpolating discharge, width and mouth blend toward the old mouth values.
fn breach_into_bay(surf: &HydroSurface<'_>, stem: &mut CoastalStem<'_>, bi: usize, hit_sp: Point2D) {
    let d = surf.dist_m(stem.pts[bi], hit_sp);
    let segs = ((d / 300.0).round() as usize).clamp(2, 20);
    let f_end = *stem.flux.last().unwrap_or(&stem.flux[bi]);
    let w_end = *stem.widths.last().unwrap_or(&stem.widths[bi]);
    let s_end = stem.slopes[bi];
    let b_end = *stem.mouth_blends.last().unwrap_or(&0.0);
    let keep = bi + 1;
    let p0 = stem.pts[bi];
    let f0 = stem.flux[bi];
    let w0 = stem.widths[bi];
    let b0 = stem.mouth_blends[bi];
    stem.truncate(keep);
    for s in 1..=segs {
        let t = s as f64 / segs as f64;
        stem.pts.push([p0[0] + (hit_sp[0] - p0[0]) * t, p0[1] + (hit_sp[1] - p0[1]) * t]);
        stem.flux.push(f0 + (f_end - f0) * t);
        stem.widths.push(w0 + (w_end - w0) * t);
        stem.slopes.push(s_end);
        stem.mouth_blends.push(b0 + (b_end - b0) * t);
    }
}

/// Rebuilds `pts[anc + 1..]` as straight runs between the kept vertices `keep_idx`, resampled
/// about every 320 m with the per-vertex values interpolated along each run.
fn resample_visible_chain(surf: &HydroSurface<'_>, stem: &mut CoastalStem<'_>, anc: usize, keep_idx: &[usize]) {
    let (pts, flux, widths, slopes, mouth_blends) =
        (&*stem.pts, &*stem.flux, &*stem.widths, &*stem.slopes, &*stem.mouth_blends);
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
    stem.truncate(keep);
    stem.pts.extend(sub_pts);
    stem.flux.extend(sub_f);
    stem.widths.extend(sub_w);
    stem.slopes.extend(sub_s);
    stem.mouth_blends.extend(sub_b);
}

/// Up to 48 Laplacian passes over `pts[anc + 1..]` that keep every moved vertex on land and
/// clear of other rivers, truncating at any ocean shoreline crossing a pass exposes; stops once
/// the reach turns and winds little enough, or a pass changes nothing.
fn smooth_lasso_over_land(land: &RenderedLand<'_>, stem: &mut CoastalStem<'_>, anc: usize) {
    let (surf, finalized_grid) = (land.surf, land.finalized_grid);
    for _pass in 0..48 {
        let n = stem.pts.len();
        if anc + 3 >= n {
            break;
        }
        let (ct, _, sn) = reach_turn_and_sinuosity(surf, &stem.pts[anc..]);
        if ct <= 108.0 && sn <= 1.35 {
            break;
        }
        let prev = stem.pts.clone();
        let mut moved = false;
        for i in (anc + 1)..(n - 1) {
            let mid = [0.5 * (prev[i - 1][0] + prev[i + 1][0]), 0.5 * (prev[i - 1][1] + prev[i + 1][1])];
            let c = [prev[i][0] + (mid[0] - prev[i][0]) * 0.65, prev[i][1] + (mid[1] - prev[i][1]) * 0.65];
            if land.is_land(c)
                && !finalized_grid.crosses_any_river(stem.pts[i - 1], c, None, 0)
                && !finalized_grid.crosses_any_river(c, prev[i + 1], None, 0)
            {
                stem.pts[i] = c;
                moved = true;
            }
        }
        if let Some((seg_i, _, hit_sp, _, _, hit_wn)) =
            surf.water_boundary.find_first_shoreline_crossing(surf.state, stem.pts, anc, 0)
        {
            if seg_i + 2 < stem.pts.len() {
                let keep = seg_i + 2;
                stem.truncate(keep);
                *stem.pts.last_mut().unwrap() = hit_sp;
                stem.set_shore(hit_sp, hit_wn);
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
pub(super) fn apply_unwound_tail(stem: &mut CoastalStem<'_>, anc: usize, tail: Vec<Point2D>) {
    let f0 = stem.flux[anc];
    let f1 = (*stem.flux.last().unwrap_or(&f0)).max(f0);
    let w0 = stem.widths[anc];
    let w1 = *stem.widths.last().unwrap_or(&w0);
    let s1 = *stem.slopes.last().unwrap_or(&0.0004);
    let b0 = stem.mouth_blends[anc];
    let b1 = *stem.mouth_blends.last().unwrap_or(&b0);
    let m = tail.len().max(1);

    let keep = anc + 1;
    stem.truncate(keep);
    for (k, p) in tail.into_iter().enumerate() {
        let u = (k + 1) as f64 / m as f64;
        stem.pts.push(p);
        stem.flux.push(f0 + (f1 - f0) * u);
        stem.widths.push(w0 + (w1 - w0) * u);
        stem.slopes.push(s1);
        stem.mouth_blends.push(b0 + (b1 - b0) * u);
    }
}
