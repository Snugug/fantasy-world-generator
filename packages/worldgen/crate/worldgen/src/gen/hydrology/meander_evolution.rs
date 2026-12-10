//! Two-scale non-periodic Howard–Knutson / Sylvester (2019) meander evolution with hybrid
//! `TerrainGround` valley-wall + fBm alluvial terrace-belt confinement, arc-length resampling,
//! CFL stability caps, and neck-cutoff excision.

use super::meander_resample::{
    compute_slopes_and_widths, floodplain_freedom, resample_uniform, MAX_RIVER_VERTICES,
};
use super::river_grid::{excise_neck_cutoffs, ExcisedOxbow, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

pub use super::meander_resample::{
    canyon_width_factor, compute_slopes_and_widths as compute_river_slopes_and_widths,
    refine_adaptive, relax_valley_axis, resample_uniform as resample_river_uniform,
};

/// Runs bounded Howard–Knutson / Sylvester (2019) upstream-weighted curvature migration with
/// non-periodic fBm bank erodibility, hybrid valley-wall + terrace-belt confinement, and CFL cap.
/// Returns any genuinely pinched-off horseshoe loops for detached crescent oxbow lake rendering.
#[allow(clippy::too_many_arguments)]
pub fn run_hk_meander_stage(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    h_source: f64,
    is_lake_outlet: bool,
    iterations: usize,
    decay_min_m: f64,
    belt_mult: f64,
    step_gain: f64,
    resample_ds_m: Option<f64>,
) -> Vec<ExcisedOxbow> {
    let mut oxbows = Vec::new();
    if pts.len() < 6 {
        return oxbows;
    }
    let omega = -1.0_f64;
    let gamma = 2.65_f64;

    // Seed non-periodic two-octave alluvial asymmetry from 2D fBm (never alternating +/-!)
    // so lowland floodplains develop genuinely asymmetric meanders and tight horseshoe bends.
    let n0 = pts.len();
    let (_elevs0, slopes0, widths0) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let init_pts = pts.clone();
    let taper_div = ((n0 as f64) / 6.0).clamp(2.0, 4.0);
    for i in 1..n0.saturating_sub(1) {
        let freedom = floodplain_freedom(slopes0[i]);
        if freedom < 0.10 {
            continue;
        }
        let end_taper = ((i.min(n0 - 1 - i) as f64) / taper_div).clamp(0.0, 1.0);
        let (nx, ny, ds) = local_normal_and_ds(surf, &init_pts, i);
        let scale_a = (widths0[i] * 14.0).max(decay_min_m * 1.05);
        let scale_b = (scale_a * 2.25).max(decay_min_m * 2.3);
        let fbm_val = 0.65 * surf.bank_roughness(init_pts[i][0], init_pts[i][1], scale_a, 3.1)
            + 0.35 * surf.bank_roughness(init_pts[i][0], init_pts[i][1], scale_b, 17.3);
        let disp = (fbm_val * ds * 0.68 * freedom * end_taper).clamp(-ds * 0.68, ds * 0.68);
        let cand = surf.offset_m(init_pts[i], nx * disp, ny * disp);
        if is_valid_migration_pt(surf, grid, cand, valley_axis, valley_elev, h_source, freedom, widths0[i], belt_mult, i, n0) {
            pts[i] = cand;
        }
    }

    for iter in 0..iterations {
        let n = pts.len();
        if n < 6 {
            break;
        }
        let (_elevs, slopes, widths) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
        let mut raw_k = vec![0.0_f64; n];
        let mut r0 = vec![0.0_f64; n];
        let mut seg_ds = vec![0.0_f64; n];
        let mut normals = vec![[0.0_f64; 2]; n];

        for i in 1..n - 1 {
            let (nx, ny, ds) = local_normal_and_ds(surf, pts, i);
            normals[i] = [nx, ny];
            seg_ds[i] = ds;
            raw_k[i] = signed_curvature_m(surf, pts[i - 1], pts[i], pts[i + 1]);
        }
        // Binomial pre-smoothing of discrete curvature removes Nyquist vertex noise while keeping
        // true meander bend inflection points sharp and asymmetric.
        for i in 1..n - 1 {
            let k_s = 0.25 * raw_k[i - 1] + 0.50 * raw_k[i] + 0.25 * raw_k[i + 1];
            let erod = surf.erodibility_at(pts[i][0], pts[i][1], (widths[i] * 11.0).max(decay_min_m));
            r0[i] = erod * k_s;
        }

        let prev = pts.clone();
        let lookback = 28usize;
        for i in 2..n - 2 {
            let freedom = floodplain_freedom(slopes[i]);
            if freedom < 0.08 {
                continue;
            }
            let end_taper = ((i.min(n - 1 - i) as f64) / 5.0).clamp(0.0, 1.0);
            let ds = seg_ds[i].max(80.0);
            let inv_alpha = (ds * 2.2).max(widths[i] * 3.2).max(decay_min_m * 0.78);

            let mut w_sum = 0.0;
            let mut r_sum = 0.0;
            let mut arc_back = 0.0;
            let lo = i.saturating_sub(lookback).max(1);
            for j in (lo..=i).rev() {
                if j < i {
                    arc_back += seg_ds[j].max(80.0);
                }
                let wt = (-arc_back / inv_alpha).exp();
                w_sum += wt;
                r_sum += wt * r0[j];
            }
            // Howard-Knutson (1984): R1 = omega * R0 + gamma * R_avg (positive = OUTWARD convex migration).
            let r_eff = omega * r0[i] + gamma * (r_sum / w_sum.max(1e-9));
            let raw_disp = r_eff * ds * ds * step_gain * freedom * end_taper;
            let cfl = ds * 0.30;
            let disp = raw_disp.clamp(-cfl, cfl);
            if disp.abs() < 1.5 {
                continue;
            }
            let cand = surf.offset_m(prev[i], -normals[i][0] * disp, -normals[i][1] * disp);
            if is_valid_migration_pt(surf, grid, cand, valley_axis, valley_elev, h_source, freedom, widths[i], belt_mult, i, n) {
                pts[i] = cand;
            }
        }

        // Light curvature-preserving damping every 3rd step removes Nyquist noise without flattening horseshoe bends.
        if iter % 3 == 2 {
            smooth_centerline_dry(surf, pts, 1, 0.08);
        }

        if let Some(target_ds) = resample_ds_m {
            if iter % 3 == 2 && iter + 1 < iterations {
                let (_, _, mut w_cur) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
                let cut = excise_neck_cutoffs(surf, pts, flux, &mut w_cur, 2.2, iter + 4 >= iterations);
                oxbows.extend(cut);
                let (rp, rf) = resample_uniform(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
                *pts = rp;
                *flux = rf;
            }
        }
    }

    smooth_centerline_dry(surf, pts, 1, 0.20);
    let (_, _, mut widths) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let final_cut = excise_neck_cutoffs(surf, pts, flux, &mut widths, 1.85, true);
    oxbows.extend(final_cut);
    oxbows
}

/// Applies gentle dry-land-validated Laplacian smoothing to a river centerline (endpoints pinned).
pub fn smooth_centerline_dry(surf: &HydroSurface<'_>, pts: &mut [Point2D], passes: usize, alpha: f64) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    for _ in 0..passes {
        let prev = pts.to_vec();
        for i in 1..n - 1 {
            let mid_x = 0.5 * (prev[i - 1][0] + prev[i + 1][0]);
            let mid_y = 0.5 * (prev[i - 1][1] + prev[i + 1][1]);
            let cand = [
                prev[i][0] + (mid_x - prev[i][0]) * alpha,
                prev[i][1] + (mid_y - prev[i][1]) * alpha,
            ];
            let hint = surf.nearest_cell(cand[0], cand[1], 0);
            if surf.is_dry_land(cand[0], cand[1], hint) {
                pts[i] = cand;
            }
        }
    }
}

#[inline]
fn local_normal_and_ds(surf: &HydroSurface<'_>, pts: &[Point2D], i: usize) -> (f64, f64, f64) {
    let p_prev = pts[i - 1];
    let p_cur = pts[i];
    let p_next = pts[i + 1];
    let m_lon = surf.m_per_deg_lon(p_cur[1]);
    let tx = (p_next[0] - p_prev[0]) * m_lon;
    let ty = (p_next[1] - p_prev[1]) * surf.m_per_deg_lat;
    let t_len = (tx * tx + ty * ty).sqrt().max(1.0);
    let ds = 0.5 * (surf.dist_m(p_prev, p_cur) + surf.dist_m(p_cur, p_next));
    (-ty / t_len, tx / t_len, ds.max(50.0))
}

#[inline]
fn signed_curvature_m(surf: &HydroSurface<'_>, a: Point2D, b: Point2D, c: Point2D) -> f64 {
    let m_lon = surf.m_per_deg_lon(b[1]);
    let ax = (b[0] - a[0]) * m_lon;
    let ay = (b[1] - a[1]) * surf.m_per_deg_lat;
    let bx = (c[0] - b[0]) * m_lon;
    let by = (c[1] - b[1]) * surf.m_per_deg_lat;
    let la = (ax * ax + ay * ay).sqrt().max(10.0);
    let lb = (bx * bx + by * by).sqrt().max(10.0);
    let cross = ax * by - ay * bx;
    let dot = ax * bx + ay * by;
    cross.atan2(dot) / (0.5 * (la + lb))
}

#[allow(clippy::too_many_arguments)]
fn is_valid_migration_pt(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    cand: Point2D,
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    h_source: f64,
    freedom: f64,
    width_m: f64,
    belt_mult: f64,
    idx: usize,
    n: usize,
) -> bool {
    let hint = surf.nearest_cell(cand[0], cand[1], 0);
    if !surf.is_dry_land(cand[0], cand[1], hint) {
        return false;
    }
    let h_cand = surf.sample_elev(cand[0], cand[1]);
    if h_cand > h_source + 1.0 {
        return false;
    }
    let v_idx = ((idx as f64 / (n.max(2) - 1) as f64) * (valley_axis.len().saturating_sub(1) as f64)).round() as usize;
    let v_idx = v_idx.min(valley_axis.len().saturating_sub(1));
    // Open alluvial floodplains (freedom ~ 1.0) permit wide lateral meander migration (up to ~28 m
    // cross-valley terrace relief) while steep mountain gorges stay tightly confined (4..9 m).
    let base_wall = 4.0 + 18.0 * freedom * freedom;
    let h_wall = (base_wall + width_m * 0.035).clamp(4.0, 30.0);
    if h_cand > valley_elev[v_idx] + h_wall {
        return false;
    }
    let belt_half_w = ((width_m * belt_mult).max(4600.0) * surf.terrace_belt_factor(cand[0], cand[1]))
        .min(surf.avg_cell_spacing_m * 1.15);
    if surf.dist_m(cand, valley_axis[v_idx]) > belt_half_w {
        return false;
    }
    if idx < n.saturating_sub(6) {
        let min_sep = (width_m * 1.8).max(350.0);
        if grid.too_close_to_other_river(surf, cand, min_sep) {
            return false;
        }
    }
    true
}
