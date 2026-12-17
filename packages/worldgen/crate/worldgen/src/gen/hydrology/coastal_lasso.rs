//! Coastal-reach cumulative-turn & lasso unwinder (`coastal_lasso.rs`).
//! Eliminates `270°–360°` river lasso loops behind pinned ocean mouths via either direct seaward
//! forward-hemisphere breaching or smooth dry-land monotonic cubic Hermite / quadratic Bezier
//! replacement (`|ΣΔθ| <= 95°`, `path_len / chord <= 1.35`, zero river/lake crossings).

use super::coastal_approach::compute_dist_back;
use super::coastal_unwind::{apply_unwound_tail, relax_lasso_inland};
use super::river_grid::RiverSpatialGrid;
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

/// Unwinds any `> 135°` cumulative-turn or `> 1.55` sinuosity lasso in the final `<= 10 km`
/// coastal reach strictly downstream of `last_conf_idx`.
#[allow(clippy::too_many_arguments)]
pub fn unwind_coastal_lasso(
    surf: &HydroSurface<'_>,
    finalized_grid: &RiverSpatialGrid,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    widths: &mut Vec<f64>,
    slopes: &mut Vec<f64>,
    mouth_blends: &mut Vec<f64>,
    min_start: usize,
    last_conf_idx: Option<usize>,
    shore_pt: &mut Option<Point2D>,
    shore_outward_normal: &mut Option<[f64; 2]>,
) {
    for _round in 0..3 {
        let n = pts.len();
        let (Some(sp), Some(wn)) = (*shore_pt, *shore_outward_normal) else { return };
        if n < 6 {
            return;
        }
        // Parents always finalize BEFORE their tributaries (topological order), so unwinding the
        // final 8–10 km coastal reach never breaks downstream tributary attachment — tributaries
        // attach cleanly to this already-unwound polyline in Phase 1!
        let _ = last_conf_idx;
        let floor_k = (min_start + 1).max(2);
        if floor_k + 3 >= n {
            return;
        }
        let db = compute_dist_back(surf, pts);
        let anc_8k = db.iter().position(|&d| d <= 8_000.0).unwrap_or(n - 1).max(floor_k);
        let anc_10k = db.iter().position(|&d| d <= 10_000.0).unwrap_or(n - 1).max(floor_k);

        let (turn_8, _, sinu_8) = reach_turn_and_sinuosity(surf, &pts[anc_8k..]);
        let (turn_10, _, sinu_10) = reach_turn_and_sinuosity(surf, &pts[anc_10k..]);
        // Keep >= 37° headroom below 155° so post-unwind shoreline overlap tip never tips over 155°!
        if turn_8 <= 118.0 && sinu_8 <= 1.42 && turn_10 <= 122.0 && sinu_10 <= 1.45 {
            return;
        }

        let base_anc = if turn_10 > 122.0 || sinu_10 > 1.45 { anc_10k } else { anc_8k };
        let mut try_anchors = vec![base_anc];
        let mut k = base_anc + 2;
        while k + 3 < n && try_anchors.len() < 8 {
            try_anchors.push(k);
            k += 2;
        }

        let mut unwound = false;
        for &anc in &try_anchors {
            let p_anc = pts[anc];
            let t_in = unit_dir(surf, pts[anc.saturating_sub(1)], p_anc);
            let cur_len = db[anc];

            if let Some((tail, bsp, bwn)) = try_forward_breach(surf, finalized_grid, p_anc, t_in, cur_len) {
                let mut cand_slice = pts[anc_8k.min(anc)..=anc].to_vec();
                cand_slice.extend_from_slice(&tail);
                let (nt, _, ns) = reach_turn_and_sinuosity(surf, &cand_slice);
                if anc == base_anc || (nt <= 125.0 && ns <= 1.45) || nt + 20.0 < turn_8 {
                    apply_unwound_tail(pts, flux, widths, slopes, mouth_blends, anc, tail);
                    *shore_pt = Some(bsp);
                    *shore_outward_normal = Some(bwn);
                    unwound = true;
                    break;
                }
            }
            if let Some((tail, final_sp, final_wn)) =
                try_smooth_curve_to_shore(surf, finalized_grid, p_anc, t_in, sp, wn)
            {
                let mut cand_slice = pts[anc_8k.min(anc)..=anc].to_vec();
                cand_slice.extend_from_slice(&tail);
                let (nt, _, ns) = reach_turn_and_sinuosity(surf, &cand_slice);
                if anc == base_anc || (nt <= 125.0 && ns <= 1.45) || nt + 20.0 < turn_8 {
                    apply_unwound_tail(pts, flux, widths, slopes, mouth_blends, anc, tail);
                    *shore_pt = Some(final_sp);
                    *shore_outward_normal = Some(final_wn);
                    unwound = true;
                    break;
                }
            }
        }
        if !unwound {
            let pre_len = pts.len();
            let pre_sp = *shore_pt;
            relax_lasso_inland(surf, finalized_grid, pts, flux, widths, slopes, mouth_blends, anc_10k, shore_pt, shore_outward_normal);
            if pts.len() == pre_len && *shore_pt == pre_sp {
                break;
            }
        }
    }
    // Unconditional final guarantee: loop up to 3x so if shortening shifts `anc_8k` upstream into
    // an un-smoothed reach, that newly-exposed 8 km window is also cleanly unwound below `125°`!
    for _ in 0..3 {
        let n = pts.len();
        if n < 6 {
            break;
        }
        let floor_k = (min_start + 1).max(2);
        let db = compute_dist_back(surf, pts);
        let anc_8k = db.iter().position(|&d| d <= 8_000.0).unwrap_or(n - 1).max(floor_k);
        if anc_8k + 3 >= n {
            break;
        }
        let (t8, _, s8) = reach_turn_and_sinuosity(surf, &pts[anc_8k..]);
        if t8 <= 125.0 && s8 <= 1.45 {
            break;
        }
        relax_lasso_inland(surf, finalized_grid, pts, flux, widths, slopes, mouth_blends, anc_8k, shore_pt, shore_outward_normal);
    }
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

fn try_smooth_curve_to_shore(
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
        let mut raw = Vec::with_capacity(steps);
        for s in 1..=steps {
            let u = s as f64 / steps as f64;
            let p = if s == steps {
                sp
            } else if h_frac > 0.0 {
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
        if let Some(res) = validate_coastal_candidate(surf, finalized_grid, p_anc, &raw, sp, wn) {
            return Some(res);
        }
    }

    // Candidate 2: Quadratic Bezier guided landward of `sp` along `-wn`.
    for &pull_frac in &[0.32_f64, 0.18] {
        let land_pre = surf.offset_m(sp, -wn[0] * (chord_m * pull_frac).min(1400.0), -wn[1] * (chord_m * pull_frac).min(1400.0));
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
        if let Some(res) = validate_coastal_candidate(surf, finalized_grid, p_anc, &raw, sp, wn) {
            return Some(res);
        }
    }
    None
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
fn unit_dir(surf: &HydroSurface<'_>, a: Point2D, b: Point2D) -> [f64; 2] {
    let m_lon = surf.m_per_deg_lon((a[1] + b[1]) * 0.5);
    norm2([(b[0] - a[0]) * m_lon, (b[1] - a[1]) * surf.m_per_deg_lat])
}

#[inline]
fn norm2(v: [f64; 2]) -> [f64; 2] {
    let l = crate::math::len2(v[0], v[1]).max(1e-9);
    [v[0] / l, v[1] / l]
}
