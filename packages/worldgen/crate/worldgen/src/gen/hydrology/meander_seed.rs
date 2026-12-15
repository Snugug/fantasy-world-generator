//! Broadband non-periodic meander asymmetry seeding prior to Howard–Knutson migration.
//!
//! Uses 4 golden-ratio-spaced non-harmonic octaves + intermittent reach activity envelopes for
//! Pass-1 valley wander (avoiding single-octave narrow-band periodicity and Voronoi straight
//! chords), and step-checked displacement validation so seeded bends never tunnel across
//! neighboring rivers, valley walls, or ocean arms.

use super::meander_confinement::{
    compact_width_scale, fine_width_gate_bounds, is_valid_migration_pt, local_normal_and_ds, smooth_seed_noise,
    taper_wall_blocked_disp,
};
use super::meander_resample::{coastal_smoothstep, floodplain_freedom, smoothstep};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Verifies every sub-step along the straight lateral shift `origin -> origin + n * d_try`
/// so large Pass-1 valley displacements cannot tunnel across an adjacent river, lake, or coast.
#[allow(clippy::too_many_arguments)]
fn displacement_path_valid(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    origin: Point2D,
    nx: f64,
    ny: f64,
    d_try: f64,
    ds: f64,
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    h_source: f64,
    upstream_elev: f64,
    freedom: f64,
    width_m: f64,
    belt_mult: f64,
    capture_oxbows: bool,
    idx: usize,
    n: usize,
    cell_hint: &mut usize,
) -> bool {
    let step_len = (ds * 0.45).max(320.0);
    let steps = (d_try.abs() / step_len).ceil().clamp(1.0, 14.0) as usize;
    let mut hint = *cell_hint;
    for k in 1..=steps {
        let frac = k as f64 / steps as f64;
        let cand = surf.offset_m(origin, nx * d_try * frac, ny * d_try * frac);
        if !is_valid_migration_pt(
            surf,
            grid,
            cand,
            valley_axis,
            valley_elev,
            h_source,
            upstream_elev,
            freedom,
            width_m,
            belt_mult,
            capture_oxbows,
            idx,
            n,
            &mut hint,
        ) {
            return false;
        }
    }
    *cell_hint = hint;
    true
}

/// Seeds broadband non-periodic asymmetry before Howard–Knutson migration,
/// tapering displacements cleanly around any valley-wall or clearance-blocked vertices.
#[allow(clippy::too_many_arguments)]
pub(super) fn seed_meander_asymmetry(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    pts: &mut [Point2D],
    valley_axis: &[Point2D],
    valley_elev: &[f64],
    elevs0: &[f64],
    slopes0: &[f64],
    widths0: &[f64],
    dist_mouth0: &[f64],
    damp_len0: f64,
    h_source: f64,
    is_ocean_mouth: bool,
    capture_oxbows: bool,
    decay_min_m: f64,
    belt_mult: f64,
) {
    let n0 = pts.len();
    let init_pts = pts.to_vec();
    let taper_div = ((n0 as f64) / 6.0).clamp(2.0, 4.0);
    let mut run_min0 = elevs0[0];
    let mut run_mins = vec![elevs0[0]; n0];
    let mut freedoms = vec![0.0_f64; n0];
    let mut ds_arr = vec![300.0_f64; n0];
    let mut cell_hint0 = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
    let mut seed_disp = vec![0.0_f64; n0];
    let mut seed_norm = vec![[0.0_f64; 2]; n0];
    let mut seed_blocked = vec![false; n0];
    let ws = compact_width_scale(surf);
    for i in 1..n0.saturating_sub(1) {
        run_min0 = run_min0.min(elevs0[i - 1]);
        run_mins[i] = run_min0;
        let freedom = floodplain_freedom(slopes0[i] * ws);
        freedoms[i] = freedom;
        let min_free = if capture_oxbows { 0.55 } else { 0.12 };
        if freedom < min_free {
            continue;
        }
        let end_taper = ((i.min(n0 - 1 - i) as f64) / taper_div).clamp(0.0, 1.0)
            * coastal_smoothstep(dist_mouth0[i], damp_len0);
        if end_taper <= 1e-4 {
            continue;
        }
        let (nx, ny, ds) = local_normal_and_ds(surf, &init_pts, i);
        seed_norm[i] = [nx, ny];
        ds_arr[i] = ds;
        let disp = if capture_oxbows {
            let (w_lo, w_hi) = fine_width_gate_bounds(surf);
            let inland_ok =
                !is_ocean_mouth || dist_mouth0[i] > (damp_len0 * 1.8).max(12_000.0 * compact_width_scale(surf));
            let width_gate = smoothstep(w_lo, w_hi, widths0[i]);
            if !inland_ok || width_gate <= 1e-4 {
                continue;
            }
            let base_l = (widths0[i] * 1.85).max(ds * 2.75).max(decay_min_m);
            let scale_a = (base_l * 5.0).max(widths0[i] * 14.0).max(ds * 13.5);
            let scale_b = scale_a * 2.15;
            let act_v = (smooth_seed_noise(surf, init_pts[i], scale_b * 1.4, 43.7) * 0.5 + 0.5).powf(1.4);
            let seed_val = 0.60 * smooth_seed_noise(surf, init_pts[i], scale_a, 3.1)
                + 0.40 * smooth_seed_noise(surf, init_pts[i], scale_b, 17.3);
            let amp = (widths0[i] * 3.2).max(ds * 1.05 * width_gate).min(ds * 1.35);
            (seed_val * amp * (0.38 + 1.25 * act_v) * freedom * width_gate * end_taper).clamp(-ds * 0.80, ds * 0.80)
        } else {
            // Broadband 1/f golden-ratio-spaced valley wander (4 non-harmonic octaves + intermittent
            // reach activity) avoids narrow-band single-octave periodicity and Voronoi straight chords.
            let s0 = (surf.avg_cell_spacing_m * 2.6 * ws).clamp(24_000.0 * ws, 72_000.0);
            let s1 = s0 / 1.618;
            let s2 = s1 / 1.618;
            let s3 = (s2 / 1.618).max(decay_min_m * 1.9 * ws);
            let geo_x = smooth_seed_noise(surf, init_pts[i], s0 * 2.2, 83.3);
            let geo_y = smooth_seed_noise(surf, init_pts[i], s0 * 2.2, 97.1);
            let warp0 = surf.offset_m(init_pts[i], geo_x * s0 * 0.55, geo_y * s0 * 0.55);
            let v0 = smooth_seed_noise(surf, warp0, s0, 5.7);
            let v1 = smooth_seed_noise(surf, warp0, s1, 19.3);
            let warp = surf.offset_m(warp0, v0 * s2 * 0.65, v1 * s2 * 0.65);
            let v2 = smooth_seed_noise(surf, warp, s2, 37.9);
            let v3 = smooth_seed_noise(surf, warp, s3, 61.1);
            let act_a = smooth_seed_noise(surf, init_pts[i], s0 * 0.62, 41.1);
            let act_b = smooth_seed_noise(surf, warp, s1 * 0.78, 73.7);
            let act_v = ((0.60 * act_a + 0.40 * act_b) * 0.5 + 0.5).clamp(0.0, 1.0).powf(1.45);
            let macro_act = 0.45 + 0.85 * ((geo_x * 0.5 + 0.5).clamp(0.0, 1.0));
            let amp = (surf.avg_cell_spacing_m * 0.58).min(ds * 4.6);
            let broadband =
                0.28 * geo_y + 0.36 * macro_act * v0 + (0.26 * v1 + 0.19 * v2 + 0.11 * v3) * (0.24 + 1.44 * act_v);
            (broadband * amp * 2.22 * freedom * end_taper).clamp(-ds * 4.6, ds * 4.6)
        };
        if disp.abs() < 1.5 {
            continue;
        }
        let mut accepted = None;
        for &frac in &[1.0_f64, 0.55, 0.28] {
            let d_try = disp * frac;
            if d_try.abs() < 1.5 {
                break;
            }
            if displacement_path_valid(
                surf,
                grid,
                init_pts[i],
                nx,
                ny,
                d_try,
                ds,
                valley_axis,
                valley_elev,
                h_source,
                run_min0,
                freedom,
                widths0[i],
                belt_mult,
                capture_oxbows,
                i,
                n0,
                &mut cell_hint0,
            ) {
                accepted = Some(d_try);
                break;
            }
        }
        if let Some(d_ok) = accepted {
            seed_disp[i] = d_ok;
        } else {
            seed_blocked[i] = true;
        }
    }
    taper_wall_blocked_disp(&mut seed_disp, &seed_blocked);
    let pre_smooth = seed_disp.clone();
    if !capture_oxbows && n0 >= 5 {
        for _ in 0..3 {
            let prev_d = seed_disp.clone();
            for i in 1..n0 - 1 {
                if !seed_blocked[i] {
                    seed_disp[i] = 0.25 * prev_d[i - 1] + 0.50 * prev_d[i] + 0.25 * prev_d[i + 1];
                }
            }
        }
        let mut hint = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
        for i in 1..n0 - 1 {
            if (seed_disp[i] - pre_smooth[i]).abs() < 1.0 {
                continue;
            }
            let [nx, ny] = seed_norm[i];
            if nx == 0.0 && ny == 0.0 {
                seed_disp[i] = 0.0;
                continue;
            }
            if !displacement_path_valid(
                surf,
                grid,
                init_pts[i],
                nx,
                ny,
                seed_disp[i],
                ds_arr[i],
                valley_axis,
                valley_elev,
                h_source,
                run_mins[i],
                freedoms[i],
                widths0[i],
                belt_mult,
                capture_oxbows,
                i,
                n0,
                &mut hint,
            ) {
                seed_disp[i] = pre_smooth[i];
            }
        }
    }
    for i in 1..n0.saturating_sub(1) {
        if seed_disp[i].abs() >= 1.0 {
            pts[i] = surf.offset_m(init_pts[i], seed_norm[i][0] * seed_disp[i], seed_norm[i][1] * seed_disp[i]);
        }
    }
}
