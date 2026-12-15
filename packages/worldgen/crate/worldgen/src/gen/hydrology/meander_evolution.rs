//! Two-scale non-periodic Howard–Knutson / Sylvester (2019) meander evolution with hybrid
//! `TerrainGround` valley-wall + fBm alluvial terrace-belt confinement, arc-length resampling,
//! CFL stability caps, and neck-cutoff excision.

use super::meander_confinement::{
    belt_half_width_m, belt_min_half_width_m, compact_width_scale, fine_width_gate_bounds, is_valid_migration_pt,
    local_normal_and_ds, seed_meander_asymmetry, signed_curvature_m, smooth_erodibility, taper_wall_blocked_disp,
};
use super::meander_oxbow_cutoff::mature_floodplain_bend_cutoffs;
use super::meander_resample::{
    coastal_smoothstep, compute_dist_to_mouth, compute_slopes_and_widths, floodplain_freedom, resample_uniform,
    smoothstep, MAX_RIVER_VERTICES,
};
use super::river_grid::{excise_neck_cutoffs, ExcisedOxbow, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

pub use super::meander_resample::{
    canyon_width_factor as river_canyon_width_factor, compute_slopes_and_widths as compute_river_slopes_and_widths,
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

    // Seed non-periodic smooth single-octave asymmetry (ZERO high-frequency sub-octaves!).
    // Pass 1 gently seeds valley-scale bends; Pass 2 seeds ONLY wide flat lowland alluvial reaches
    // at long Leopold-Wolman scales (`>= 11 * ds`) so narrow creeks & uplands never squiggle.
    let ws = compact_width_scale(surf);
    let (w_lo, w_hi) = fine_width_gate_bounds(surf);
    let (elevs0, slopes0, widths0) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    if capture_oxbows
        && !widths0.iter().zip(slopes0.iter()).any(|(&w, &s)| w > w_lo && floodplain_freedom(s * ws) >= 0.25)
    {
        smooth_centerline_dry(surf, pts, 1, 0.16);
        return oxbows;
    }
    let dist_mouth0 = compute_dist_to_mouth(surf, pts);
    let avg_w0 = widths0.iter().sum::<f64>() / widths0.len().max(1) as f64;
    let damp_len0 = if is_ocean_mouth {
        (avg_w0 * 28.0).clamp(4500.0 * ws, 12000.0 * ws).min(dist_mouth0[0] * 0.30)
    } else {
        0.0
    };
    seed_meander_asymmetry(
        surf,
        grid,
        pts,
        valley_axis,
        valley_elev,
        &elevs0,
        &slopes0,
        &widths0,
        &dist_mouth0,
        damp_len0,
        h_source,
        is_ocean_mouth,
        capture_oxbows,
        decay_min_m,
        belt_mult,
    );

    let mut elevs = Vec::new();
    let mut slopes = Vec::new();
    let mut widths = Vec::new();
    let mut dist_mouth = Vec::new();
    let mut damp_len = 0.0_f64;
    let mut need_profile = true;
    let mut raw_k = Vec::new();
    let mut smooth_k = Vec::new();
    let mut r0 = Vec::new();
    let mut seg_ds = Vec::new();
    let mut normals = Vec::new();
    let mut prev = Vec::new();
    let mut step_disp = Vec::new();
    let mut step_base = Vec::new();
    let mut step_blocked = Vec::new();

    for iter in 0..iterations {
        let n = pts.len();
        if n < 6 {
            break;
        }
        if need_profile || elevs.len() != n {
            let (e, s, w) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
            elevs = e;
            slopes = s;
            widths = w;
            dist_mouth = compute_dist_to_mouth(surf, pts);
            let avg_w = widths.iter().sum::<f64>() / widths.len().max(1) as f64;
            damp_len = if is_ocean_mouth {
                (avg_w * 28.0).clamp(4500.0 * ws, 12000.0 * ws).min(dist_mouth[0] * 0.30)
            } else {
                0.0
            };
            need_profile = false;
        }
        raw_k.clear();
        raw_k.resize(n, 0.0);
        smooth_k.clear();
        smooth_k.resize(n, 0.0);
        r0.clear();
        r0.resize(n, 0.0);
        seg_ds.clear();
        seg_ds.resize(n, 0.0);
        normals.clear();
        normals.resize(n, [0.0; 2]);

        let mut first_active = n;
        for i in 2..n - 2 {
            if floodplain_freedom(slopes[i] * ws) >= 0.10 && (!capture_oxbows || widths[i] > w_lo) {
                first_active = i;
                break;
            }
        }
        if first_active >= n - 2 {
            break;
        }
        let prep_lo = first_active.saturating_sub(30).max(1);
        for i in prep_lo..n - 1 {
            let (nx, ny, ds) = local_normal_and_ds(surf, pts, i);
            normals[i] = [nx, ny];
            seg_ds[i] = ds;
            // 2-segment symmetric chord curvature naturally annihilates Nyquist/4*ds vertex noise
            // while preserving >93% of true meander-bend curvature, tripling the Von Neumann limit.
            let prev_p = if i >= 2 { pts[i - 2] } else { pts[i - 1] };
            let next_p = if i + 2 < n { pts[i + 2] } else { pts[i + 1] };
            raw_k[i] = signed_curvature_m(surf, prev_p, pts[i], next_p);
        }
        // Binomial pre-smoothing of discrete curvature removes Nyquist vertex noise while keeping
        // true meander bend inflection points smooth and asymmetric.
        for i in prep_lo..n - 1 {
            let k_s = 0.25 * raw_k[i - 1] + 0.50 * raw_k[i] + 0.25 * raw_k[i + 1];
            smooth_k[i] = k_s;
            if k_s != 0.0 {
                let erod_scale = (widths[i] * 18.0).max(decay_min_m * 3.0).max(seg_ds[i] * 9.0);
                r0[i] = smooth_erodibility(surf, pts[i], erod_scale) * k_s;
            }
        }

        prev.clear();
        prev.extend_from_slice(pts);
        let mut run_min_e = elevs[0];
        let mut cell_hint = surf.nearest_cell(prev[0][0], prev[0][1], 0);
        step_disp.clear();
        step_disp.resize(n, 0.0);
        step_base.clear();
        step_base.extend_from_slice(&prev);
        step_blocked.clear();
        step_blocked.resize(n, false);
        for i in 2..n - 2 {
            run_min_e = run_min_e.min(elevs[i - 1]);
            let ds = seg_ds[i].max(80.0);
            // Leopold-Wolman dominant wavelength `lambda_dom = 7.93 * inv_alpha`:
            // `inv_alpha >= max(1.85 * W, 2.75 * ds, decay_min_m)` yields `lambda_dom >= 5.5 km`
            // (`L_half >= 2.75 km >= 11 * ds`, cutoff `L_half >= 1.71 km`) — zero dense squiggles!
            let inv_alpha = if capture_oxbows {
                (widths[i] * 1.85).max(ds * 2.75).max(decay_min_m)
            } else {
                (ds * 1.95).max(widths[i] * 3.0).max(decay_min_m)
            };
            let freedom = floodplain_freedom(slopes[i] * ws);
            if freedom < 0.10 {
                continue;
            }
            let width_gate = if capture_oxbows { smoothstep(w_lo, w_hi, widths[i]) } else { 1.0 };
            if width_gate <= 1e-4 {
                continue;
            }
            let end_taper_div = ((n as f64) / 6.0).clamp(2.0, 5.0);
            let end_taper = ((i.min(n - 1 - i) as f64) / end_taper_div).clamp(0.0, 1.0)
                * coastal_smoothstep(dist_mouth[i], damp_len);
            if end_taper <= 1e-4 {
                continue;
            }
            let neg_inv_alpha = -1.0 / inv_alpha;
            let arc_cut = inv_alpha * 12.0;
            let mut w_sum = 1.0;
            let mut r_sum = r0[i];
            let mut arc_back = 0.0;
            let lo = i.saturating_sub(28).max(1);
            for j in (lo..i).rev() {
                arc_back += seg_ds[j].max(80.0);
                if arc_back > arc_cut {
                    break;
                }
                let wt = (arc_back * neg_inv_alpha).exp();
                w_sum += wt;
                r_sum += wt * r0[j];
            }
            let r_eff = omega * r0[i] + gamma * (r_sum / w_sum.max(1e-9));
            let slope_act = if capture_oxbows { freedom * freedom.sqrt() } else { freedom };
            let maturity_gain = if capture_oxbows {
                let inland_ox = !is_ocean_mouth || dist_mouth[i] > (damp_len * 2.0).max(16_000.0 * ws);
                if inland_ox {
                    let k_mat = smoothstep(0.00022, 0.00085, smooth_k[i].abs());
                    let flat_w = smoothstep(0.62, 0.90, freedom);
                    0.50 + 0.60 * k_mat * flat_w
                } else {
                    0.50
                }
            } else {
                1.0
            };
            let mut raw_disp = r_eff * ds * ds * step_gain * maturity_gain * slope_act * width_gate * end_taper;
            let v_idx = ((i as f64 / (n.max(2) - 1) as f64) * (valley_axis.len().saturating_sub(1) as f64)).round() as usize;
            let v_idx = v_idx.min(valley_axis.len().saturating_sub(1));
            let cur_dist = surf.dist_m(prev[i], valley_axis[v_idx]);
            if cur_dist > belt_min_half_width_m(surf, widths[i], freedom, belt_mult, capture_oxbows) * 0.80 {
                let belt_hw = belt_half_width_m(surf, prev[i], widths[i], freedom, belt_mult, capture_oxbows);
                if cur_dist > belt_hw * 0.80 {
                    let damp = 1.0 - smoothstep(belt_hw * 0.80, belt_hw, cur_dist);
                    raw_disp *= damp.max(0.05);
                }
            }
            let cfl = ds * if capture_oxbows { 0.36 } else { 0.28 };
            let disp = raw_disp.clamp(-cfl, cfl);
            let bh_x = -(prev[i - 2][0] - 4.0 * prev[i - 1][0] + 6.0 * prev[i][0] - 4.0 * prev[i + 1][0] + prev[i + 2][0]) / 16.0;
            let bh_y = -(prev[i - 2][1] - 4.0 * prev[i - 1][1] + 6.0 * prev[i][1] - 4.0 * prev[i + 1][1] + prev[i + 2][1]) / 16.0;
            let mid_x = 0.5 * (prev[i - 1][0] + prev[i + 1][0]) - prev[i][0];
            let mid_y = 0.5 * (prev[i - 1][1] + prev[i + 1][1]) - prev[i][1];
            let hyper = if capture_oxbows { 0.34 } else { 0.24 };
            let visc = if capture_oxbows { 0.05 } else { 0.03 };
            let base_p = [
                prev[i][0] + bh_x * hyper + mid_x * visc,
                prev[i][1] + bh_y * hyper + mid_y * visc,
            ];
            let cand = surf.offset_m(base_p, -normals[i][0] * disp, -normals[i][1] * disp);
            if surf.dist_m(prev[i], cand) < 1.0 {
                continue;
            }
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
                capture_oxbows,
                i,
                n,
                &mut cell_hint,
            ) {
                step_base[i] = base_p;
                step_disp[i] = disp;
            } else if disp.abs() >= 3.0 {
                step_blocked[i] = true;
            }
        }
        taper_wall_blocked_disp(&mut step_disp, &step_blocked);
        for i in 2..n - 2 {
            if !step_blocked[i] && (step_disp[i].abs() >= 0.5 || step_base[i] != prev[i]) {
                pts[i] = surf.offset_m(step_base[i], -normals[i][0] * step_disp[i], -normals[i][1] * step_disp[i]);
            }
        }

        // Light curvature-preserving damping every 6th step prevents pinned-vertex kinks from accumulating.
        if iter % 6 == 5 {
            smooth_centerline_dry(surf, pts, 1, 0.08);
        }

        if let Some(target_ds) = resample_ds_m {
            let need_resample = iter % 8 == 7 || iter + 1 == iterations;
            let need_pinch = need_resample || (capture_oxbows && iter >= 4 && iter % 2 == 0);
            if need_pinch {
                let capture = capture_oxbows && iter >= 4;
                let cut_scale = if capture_oxbows { 5.80 } else { 2.35 };
                let tail_excl = if is_ocean_mouth { damp_len.min(6_000.0) } else { 0.0 };
                let cut = excise_neck_cutoffs(surf, pts, flux, &mut widths, cut_scale, capture, tail_excl);
                if !cut.is_empty() {
                    need_profile = true;
                }
                oxbows.extend(cut);
            }
            if need_resample {
                let (rp, rf) = resample_uniform(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
                *pts = rp;
                *flux = rf;
                need_profile = true;
            }
        }
    }

    if capture_oxbows {
        mature_floodplain_bend_cutoffs(
            surf,
            grid,
            pts,
            flux,
            valley_axis,
            valley_elev,
            h_source,
            is_lake_outlet,
            is_ocean_mouth,
            decay_min_m,
            &mut oxbows,
        );
        smooth_centerline_dry(surf, pts, 1, 0.16);
    } else {
        smooth_centerline_dry(surf, pts, 1, 0.14);
    }
    let (_, _, mut widths) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let final_scale = if capture_oxbows { 5.40 } else { 2.0 };
    let final_tail_excl = if is_ocean_mouth { damp_len0.min(6_000.0) } else { 0.0 };
    let final_cut = excise_neck_cutoffs(surf, pts, flux, &mut widths, final_scale, capture_oxbows, final_tail_excl);
    oxbows.extend(final_cut);
    if let Some(target_ds) = resample_ds_m {
        let (rp, rf) = resample_uniform(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
        *pts = rp;
        *flux = rf;
    }
    if capture_oxbows {
        smooth_centerline_dry(surf, pts, 3, 0.22);
    }
    oxbows
}
