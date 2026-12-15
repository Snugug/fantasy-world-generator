//! Two-scale non-periodic Howard–Knutson / Sylvester (2019) meander evolution with hybrid
//! `TerrainGround` valley-wall + fBm alluvial terrace-belt confinement, arc-length resampling,
//! CFL stability caps, and neck-cutoff excision.

use super::meander_resample::{
    canyon_width_factor, coastal_smoothstep, compute_dist_to_mouth, compute_slopes_and_widths, floodplain_freedom,
    resample_uniform, MAX_RIVER_VERTICES,
};
use super::meander_validate::{is_valid_migration_pt, migrate_hk_vertices};
use super::river_grid::{excise_neck_cutoffs, ExcisedOxbow, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::core::compute_river_width_meters;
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
    let m_lat = surf.m_per_deg_lat;

    let n0 = pts.len();
    let (mut elevs, slopes0, widths0) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let dist_mouth0 = compute_dist_to_mouth(surf, pts);
    let avg_w0 = widths0.iter().sum::<f64>() / widths0.len().max(1) as f64;
    let damp_len0 = if is_ocean_mouth {
        (avg_w0 * 28.0).clamp(4500.0, 12000.0).min(dist_mouth0[0] * 0.30)
    } else {
        0.0
    };
    let init_pts = pts.clone();
    let taper_div = ((n0 as f64) / 6.0).clamp(2.0, 4.0);
    let grd = surf.tg.get(surf.state);
    let mut run_min0 = elevs[0];
    let mut prev_e0 = elevs[0];
    let mut cell_hint0 = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
    for i in 1..n0.saturating_sub(1) {
        run_min0 = run_min0.min(prev_e0);
        prev_e0 = elevs[i];
        let freedom = floodplain_freedom(slopes0[i]);
        if freedom < 0.10 {
            continue;
        }
        let end_taper = ((i.min(n0 - 1 - i) as f64) / taper_div).clamp(0.0, 1.0)
            * coastal_smoothstep(dist_mouth0[i], damp_len0);
        if end_taper <= 1e-4 {
            continue;
        }
        let m_lon = surf.m_per_deg_lon(init_pts[i][1]);
        let tx = (init_pts[i + 1][0] - init_pts[i - 1][0]) * m_lon;
        let ty = (init_pts[i + 1][1] - init_pts[i - 1][1]) * m_lat;
        let t_len = (tx * tx + ty * ty).sqrt().max(1.0);
        let (nx, ny) = (-ty / t_len, tx / t_len);
        let ds = (0.5 * (surf.dist_m(init_pts[i - 1], init_pts[i]) + surf.dist_m(init_pts[i], init_pts[i + 1]))).max(50.0);
        let scale_a = (widths0[i] * 14.0).max(decay_min_m * 1.05);
        let scale_b = (scale_a * 2.25).max(decay_min_m * 2.3);
        let fbm_val = 0.65 * surf.bank_roughness(init_pts[i][0], init_pts[i][1], scale_a, 3.1)
            + 0.35 * surf.bank_roughness(init_pts[i][0], init_pts[i][1], scale_b, 17.3);
        let seed_amp = if capture_oxbows { (widths0[i] * 3.0).max(ds).min(ds * 1.45) } else { ds };
        let disp = (fbm_val * seed_amp * 0.68 * freedom * end_taper).clamp(-ds * 0.78, ds * 0.78);
        let cand = [init_pts[i][0] + (nx * disp) / m_lon, init_pts[i][1] + (ny * disp) / m_lat];
        if let Some(h_cand) = is_valid_migration_pt(
            surf, grd, grid, cand, valley_axis, valley_elev, h_source, run_min0, freedom, widths0[i], belt_mult, i, n0, &mut cell_hint0,
        ) {
            pts[i] = cand;
            elevs[i] = h_cand;
        }
    }

    let mut m_lon_at: Vec<f64> = Vec::new();
    let mut seg_len: Vec<f64> = Vec::new();
    let mut dist_mouth: Vec<f64> = Vec::new();
    let mut slopes: Vec<f64> = Vec::new();
    let mut base_w: Vec<f64> = Vec::new();
    let mut widths: Vec<f64> = Vec::new();
    let mut raw_k: Vec<f64> = Vec::new();
    let mut r0: Vec<f64> = Vec::new();
    let mut seg_ds: Vec<f64> = Vec::new();
    let mut normals: Vec<[f64; 2]> = Vec::new();
    let mut prev: Vec<Point2D> = Vec::new();
    let mut erod_cache: Vec<f64> = Vec::new();
    let mut erod_scale: Vec<f64> = Vec::new();
    let mut erod_valid: Vec<u8> = Vec::new();
    let mut elevs_valid = true;
    let mut base_w_valid = false;

    for iter in 0..iterations {
        let n = pts.len();
        if n < 6 {
            break;
        }
        if !elevs_valid || elevs.len() != n {
            elevs = surf.sample_elevs_chain(pts);
            erod_cache.resize(n, 1.0);
            erod_scale.resize(n, 0.0);
            erod_valid.clear();
            erod_valid.resize(n, 0);
            elevs_valid = true;
        } else if erod_valid.len() != n {
            erod_cache.resize(n, 1.0);
            erod_scale.resize(n, 0.0);
            erod_valid.clear();
            erod_valid.resize(n, 0);
        }
        if !base_w_valid || base_w.len() != n {
            base_w.clear();
            base_w.reserve(n);
            let taper_end = ((n as f64 * 0.20).ceil() as usize).max(4).min(n.saturating_sub(1));
            for i in 0..n {
                let bw = compute_river_width_meters(flux[i], surf.map_width_km);
                let spring = if is_lake_outlet || taper_end == 0 || i >= taper_end {
                    1.0
                } else {
                    let u = i as f64 / taper_end.max(1) as f64;
                    0.12 + 0.88 * (u * u * (3.0 - 2.0 * u))
                };
                base_w.push(bw * spring);
            }
            base_w_valid = true;
        }

        m_lon_at.clear();
        m_lon_at.reserve(n);
        for p in pts.iter() {
            m_lon_at.push(surf.m_per_deg_lon(p[1]));
        }
        seg_len.clear();
        seg_len.reserve(n.saturating_sub(1));
        for i in 0..n - 1 {
            seg_len.push(surf.dist_m(pts[i], pts[i + 1]));
        }
        dist_mouth.resize(n, 0.0);
        dist_mouth[n - 1] = 0.0;
        for i in (0..n - 1).rev() {
            dist_mouth[i] = dist_mouth[i + 1] + seg_len[i];
        }

        let win = (n / 18).clamp(4, 14).min(n.saturating_sub(1).max(1));
        slopes.resize(n, 0.0);
        widths.resize(n, 6.0);
        let mut w_sum_all = 0.0;
        for i in 0..n {
            let lo = i.saturating_sub(win);
            let hi = (i + win).min(n - 1);
            let dist = surf.dist_m(pts[lo], pts[hi]).max(200.0);
            let sl = ((elevs[lo] - elevs[hi]) / dist).max(0.0);
            slopes[i] = sl;
            let wi = (base_w[i] * canyon_width_factor(sl)).max(6.0);
            widths[i] = wi;
            w_sum_all += wi;
        }
        let avg_w = w_sum_all / n.max(1) as f64;
        let damp_len = if is_ocean_mouth {
            (avg_w * 28.0).clamp(4500.0, 12000.0).min(dist_mouth[0] * 0.30)
        } else {
            0.0
        };

        raw_k.resize(n, 0.0);
        raw_k[0] = 0.0;
        raw_k[n - 1] = 0.0;
        r0.resize(n, 0.0);
        r0[0] = 0.0;
        r0[n - 1] = 0.0;
        seg_ds.resize(n, 0.0);
        normals.resize(n, [0.0, 0.0]);

        for i in 1..n - 1 {
            let ml = m_lon_at[i];
            let p_prev = pts[i - 1];
            let p_cur = pts[i];
            let p_next = pts[i + 1];
            let ax = (p_cur[0] - p_prev[0]) * ml;
            let ay = (p_cur[1] - p_prev[1]) * m_lat;
            let bx = (p_next[0] - p_cur[0]) * ml;
            let by = (p_next[1] - p_cur[1]) * m_lat;
            let tx = (p_next[0] - p_prev[0]) * ml;
            let ty = (p_next[1] - p_prev[1]) * m_lat;
            let t_len = (tx * tx + ty * ty).sqrt().max(1.0);
            normals[i] = [-ty / t_len, tx / t_len];
            let la = (ax * ax + ay * ay).sqrt().max(10.0);
            let lb = (bx * bx + by * by).sqrt().max(10.0);
            seg_ds[i] = (0.5 * (seg_len[i - 1] + seg_len[i])).max(50.0);
            raw_k[i] = (ax * by - ay * bx).atan2(ax * bx + ay * by) / (0.5 * (la + lb));
        }
        for i in 1..n - 1 {
            let k_s = 0.25 * raw_k[i - 1] + 0.50 * raw_k[i] + 0.25 * raw_k[i + 1];
            let scale = (widths[i] * 11.0).max(decay_min_m);
            let erod = if erod_valid[i] != 0 && erod_scale[i] == scale {
                erod_cache[i]
            } else {
                let e = surf.erodibility_at(pts[i][0], pts[i][1], scale);
                erod_cache[i] = e;
                erod_scale[i] = scale;
                erod_valid[i] = 1;
                e
            };
            r0[i] = erod * k_s;
        }

        prev.clear();
        prev.extend_from_slice(pts);
        migrate_hk_vertices(
            surf, grd, grid, &prev, pts, &mut elevs, &mut erod_valid, &slopes, &widths, &dist_mouth, &seg_ds, &r0,
            &m_lon_at, &normals, valley_axis, valley_elev, h_source, is_ocean_mouth, capture_oxbows, decay_min_m,
            belt_mult, step_gain, damp_len, omega, gamma,
        );

        if iter % 3 == 2 {
            smooth_centerline_dry(surf, pts, 1, 0.08);
            elevs_valid = false;
        }

        if let Some(target_ds) = resample_ds_m {
            let need_resample = iter % 3 == 2 || iter + 1 == iterations;
            let need_pinch = need_resample || (capture_oxbows && iter >= 1);
            if need_pinch {
                let capture = capture_oxbows && iter >= 1;
                let cut_scale = if capture_oxbows { 4.20 } else { 2.35 };
                let tail_excl = if is_ocean_mouth { damp_len.min(6_000.0) } else { 0.0 };
                let prev_len = pts.len();
                let cut = excise_neck_cutoffs(surf, pts, flux, &mut widths, cut_scale, capture, tail_excl);
                if !cut.is_empty() || pts.len() != prev_len {
                    elevs_valid = false;
                    base_w_valid = false;
                }
                oxbows.extend(cut);
            }
            if need_resample {
                let (rp, rf) = resample_uniform(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
                *pts = rp;
                *flux = rf;
                elevs_valid = false;
                base_w_valid = false;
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
