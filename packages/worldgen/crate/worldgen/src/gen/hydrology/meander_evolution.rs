//! Two-scale non-periodic Howard–Knutson / Sylvester (2019) meander evolution with hybrid
//! `TerrainGround` valley-wall + fBm alluvial terrace-belt confinement, arc-length resampling,
//! CFL stability caps, and neck-cutoff excision.

use super::meander_resample::{
    coastal_smoothstep, compute_dist_to_mouth, compute_slopes_and_widths, floodplain_freedom, resample_uniform,
    MAX_RIVER_VERTICES,
};
use super::river_grid::{excise_neck_cutoffs, ExcisedOxbow, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

pub use super::meander_resample::{
    canyon_width_factor, compute_slopes_and_widths as compute_river_slopes_and_widths,
    refine_adaptive, relax_valley_axis, resample_uniform as resample_river_uniform, smooth_centerline_dry,
};

/// Runs bounded Howard–Knutson / Sylvester (2019) upstream-weighted curvature migration with
/// non-periodic fBm bank erodibility, hybrid valley-wall + terrace-belt confinement, coastal
/// tidal/backwater damping on ocean mouths, CFL cap, and fine-pass neck-cutoff excision.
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
    is_ocean_mouth: bool,
    capture_oxbows: bool,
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
    let (elevs0, slopes0, widths0) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let dist_mouth0 = compute_dist_to_mouth(surf, pts);
    let avg_w0 = widths0.iter().sum::<f64>() / widths0.len().max(1) as f64;
    let damp_len0 = if is_ocean_mouth {
        (avg_w0 * 28.0).clamp(4500.0, 12000.0).min(dist_mouth0[0] * 0.30)
    } else {
        0.0
    };
    let init_pts = pts.clone();
    let taper_div = ((n0 as f64) / 6.0).clamp(2.0, 4.0);
    let mut run_min0 = elevs0[0];
    let mut cell_hint0 = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
    for i in 1..n0.saturating_sub(1) {
        run_min0 = run_min0.min(elevs0[i - 1]);
        let freedom = floodplain_freedom(slopes0[i]);
        if freedom < 0.10 {
            continue;
        }
        let end_taper = ((i.min(n0 - 1 - i) as f64) / taper_div).clamp(0.0, 1.0)
            * coastal_smoothstep(dist_mouth0[i], damp_len0);
        if end_taper <= 1e-4 {
            continue;
        }
        let (nx, ny, ds) = local_normal_and_ds(surf, &init_pts, i);
        let scale_a = (widths0[i] * 14.0).max(decay_min_m * 1.05);
        let scale_b = (scale_a * 2.25).max(decay_min_m * 2.3);
        let fbm_val = 0.65 * surf.bank_roughness(init_pts[i][0], init_pts[i][1], scale_a, 3.1)
            + 0.35 * surf.bank_roughness(init_pts[i][0], init_pts[i][1], scale_b, 17.3);
        let seed_amp = if capture_oxbows { (widths0[i] * 3.0).max(ds).min(ds * 1.45) } else { ds };
        let disp = (fbm_val * seed_amp * 0.68 * freedom * end_taper).clamp(-ds * 0.78, ds * 0.78);
        let cand = surf.offset_m(init_pts[i], nx * disp, ny * disp);
        if is_valid_migration_pt(
            surf,
            grid,
            cand,
            valley_axis,
            valley_elev,
            h_source,
            run_min0,
            freedom,
            widths0[i],
            belt_mult,
            i,
            n0,
            &mut cell_hint0,
        ) {
            pts[i] = cand;
        }
    }

    for iter in 0..iterations {
        let n = pts.len();
        if n < 6 {
            break;
        }
        let (elevs, slopes, mut widths) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
        let dist_mouth = compute_dist_to_mouth(surf, pts);
        let avg_w = widths.iter().sum::<f64>() / widths.len().max(1) as f64;
        let damp_len = if is_ocean_mouth {
            (avg_w * 28.0).clamp(4500.0, 12000.0).min(dist_mouth[0] * 0.30)
        } else {
            0.0
        };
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
        let mut run_min_e = elevs[0];
        let mut cell_hint = surf.nearest_cell(prev[0][0], prev[0][1], 0);
        for i in 2..n - 2 {
            run_min_e = run_min_e.min(elevs[i - 1]);
            let freedom = floodplain_freedom(slopes[i]);
            if freedom < 0.08 {
                continue;
            }
            let end_taper = ((i.min(n - 1 - i) as f64) / 5.0).clamp(0.0, 1.0)
                * coastal_smoothstep(dist_mouth[i], damp_len);
            if end_taper <= 1e-4 {
                continue;
            }
            let ds = seg_ds[i].max(80.0);
            let inv_alpha = (ds * 2.2).max(widths[i] * 3.2).max(decay_min_m * 0.78);
            let neg_inv_alpha = -1.0 / inv_alpha;
            let arc_cut = inv_alpha * 12.0;

            let mut w_sum = 0.0;
            let mut r_sum = 0.0;
            let mut arc_back = 0.0;
            let lo = i.saturating_sub(lookback).max(1);
            for j in (lo..=i).rev() {
                if j < i {
                    arc_back += seg_ds[j].max(80.0);
                    if arc_back > arc_cut {
                        break;
                    }
                }
                let wt = (arc_back * neg_inv_alpha).exp();
                w_sum += wt;
                r_sum += wt * r0[j];
            }
            // Howard-Knutson (1984): R1 = omega * R0 + gamma * R_avg (positive = OUTWARD convex migration).
            // Use mesh-independent alluvial meander scale `l_scale` on flat lowland floodplains
            // (`freedom >= 0.65`) during the fine pass so genuine horseshoes pinch off without perturbing rias!
            let r_eff = omega * r0[i] + gamma * (r_sum / w_sum.max(1e-9));
            let inland_ox_zone = !is_ocean_mouth || dist_mouth[i] > (damp_len * 2.0).max(16_000.0);
            let flat_inland = capture_oxbows && freedom >= 0.70 && inland_ox_zone;
            let l_scale = if flat_inland {
                (widths[i] * 6.8).max(ds * 1.95).min(1120.0)
            } else {
                ds
            };
            let raw_disp = r_eff * l_scale * l_scale * step_gain * freedom * end_taper;
            let cfl = if flat_inland { ds * 0.44 } else { ds * 0.32 };
            let disp = raw_disp.clamp(-cfl, cfl);
            if disp.abs() < 1.5 {
                continue;
            }
            let cand = surf.offset_m(prev[i], -normals[i][0] * disp, -normals[i][1] * disp);
            if is_valid_migration_pt(
                surf,
                grid,
                cand,
                valley_axis,
                valley_elev,
                h_source,
                run_min_e,
                freedom,
                widths[i],
                belt_mult,
                i,
                n,
                &mut cell_hint,
            ) {
                pts[i] = cand;
            }
        }

        // Light curvature-preserving damping every 3rd step removes Nyquist noise without flattening horseshoe bends.
        if iter % 3 == 2 {
            smooth_centerline_dry(surf, pts, 1, 0.08);
        }

        if let Some(target_ds) = resample_ds_m {
            let need_resample = iter % 3 == 2 || iter + 1 == iterations;
            let need_pinch = need_resample || (capture_oxbows && iter >= 1);
            if need_pinch {
                let capture = capture_oxbows && iter >= 1;
                let cut_scale = if capture_oxbows { 4.20 } else { 2.35 };
                let tail_excl = if is_ocean_mouth { damp_len.min(6_000.0) } else { 0.0 };
                let cut = excise_neck_cutoffs(surf, pts, flux, &mut widths, cut_scale, capture, tail_excl);
                oxbows.extend(cut);
            }
            if need_resample {
                let (rp, rf) = resample_uniform(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
                *pts = rp;
                *flux = rf;
            }
        }
    }

    smooth_centerline_dry(surf, pts, 1, 0.18);
    let (_, _, mut widths) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let final_scale = if capture_oxbows { 3.80 } else { 2.0 };
    let final_tail_excl = if is_ocean_mouth { damp_len0.min(6_000.0) } else { 0.0 };
    let final_cut = excise_neck_cutoffs(surf, pts, flux, &mut widths, final_scale, capture_oxbows, final_tail_excl);
    oxbows.extend(final_cut);
    if let Some(target_ds) = resample_ds_m {
        let (rp, rf) = resample_uniform(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
        *pts = rp;
        *flux = rf;
    }
    oxbows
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
    upstream_elev: f64,
    freedom: f64,
    width_m: f64,
    belt_mult: f64,
    idx: usize,
    n: usize,
    cell_hint: &mut usize,
) -> bool {
    let v_idx = ((idx as f64 / (n.max(2) - 1) as f64) * (valley_axis.len().saturating_sub(1) as f64)).round() as usize;
    let v_idx = v_idx.min(valley_axis.len().saturating_sub(1));
    let max_belt_upper = surf.avg_cell_spacing_m * 1.15;
    let dist_axis = surf.dist_m(cand, valley_axis[v_idx]);
    if dist_axis > max_belt_upper {
        return false;
    }
    let belt_half_w = ((width_m * belt_mult).max(4600.0) * surf.terrace_belt_factor(cand[0], cand[1]))
        .min(max_belt_upper);
    if dist_axis > belt_half_w {
        return false;
    }
    let c = surf.nearest_cell(cand[0], cand[1], *cell_hint);
    *cell_hint = c;
    if !surf.is_strictly_inland(cand, c) {
        return false;
    }
    // Enforce coastal setback during HK migration so inland bends NEVER migrate to graze
    // within `< max(half_w * 1.8, 220 m)` of the rendered ocean shoreline!
    if idx + 5 < n && surf.is_near_ocean_cell(c) {
        let setback_m = (width_m * 0.90 + 180.0).clamp(220.0, 620.0);
        if surf.water_boundary.has_shoreline_within(cand, setback_m, 0) {
            return false;
        }
    }
    let h_cand = surf.sample_elev_at_cell(c, cand[0], cand[1]);
    // Tight valley confinement (`3.0 m` in hills/canyons, up to `8.5 m` on flat alluvial floodplains
    // so genuine Howard-Knutson horseshoe bends can tighten & pinch off into detached oxbows, while
    // `incise_all_river_valleys` carves the final floodplain strictly downhill!).
    let terrace_wall = 3.0 + 5.5 * freedom * freedom;
    let max_h = (valley_elev[v_idx] + terrace_wall).min(upstream_elev + terrace_wall).min(h_source + 0.5);
    if h_cand > max_h {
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
