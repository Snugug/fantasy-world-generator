//! Broadband non-periodic meander asymmetry seeding prior to Howard–Knutson migration.
//!
//! Uses 4 golden-ratio-spaced non-harmonic octaves + intermittent reach activity envelopes for
//! Pass-1 valley wander (avoiding single-octave narrow-band periodicity and Voronoi straight
//! chords), and step-checked displacement validation so seeded bends never tunnel across
//! neighboring rivers, valley walls, or ocean arms.

use super::meander_confinement::{
    compact_width_scale, fine_width_gate_bounds, is_valid_migration_pt, local_normal_and_ds, smooth_seed_noise,
    taper_wall_blocked_disp, ChainVertex, MigrationLimits, MigrationGround,
};
use super::meander_resample::{coastal_smoothstep, floodplain_freedom, smoothstep};
use super::river_grid::RiverSpatialGrid;
use super::terrain_surface::HydroSurface;
use super::valley_axis::ValleyAxis;
use crate::gen::spline::Point2D;

/// A vertex pushed sideways: from `origin` along the unit normal `(nx, ny)` by `d_try` metres, checked
/// at steps scaled to the vertex spacing `ds`.
#[derive(Clone, Copy)]
struct SidewaysPush {
    origin: Point2D,
    nx: f64,
    ny: f64,
    d_try: f64,
    ds: f64,
}

/// Verifies every sub-step along the straight lateral shift `origin -> origin + n * d_try`
/// so large Pass-1 valley displacements cannot tunnel across an adjacent river, lake, or coast.
fn displacement_path_valid(
    ground: MigrationGround<'_>,
    push: SidewaysPush,
    limits: MigrationLimits,
    vertex: ChainVertex,
    cell_hint: &mut usize,
) -> bool {
    let SidewaysPush { origin, nx, ny, d_try, ds } = push;
    let MigrationGround { surf, .. } = ground;
    let step_len = (ds * 0.45).max(320.0);
    let steps = (d_try.abs() / step_len).ceil().clamp(1.0, 14.0) as usize;
    let mut hint = *cell_hint;
    for k in 1..=steps {
        let frac = k as f64 / steps as f64;
        let cand = surf.offset_m(origin, nx * d_try * frac, ny * d_try * frac);
        if !is_valid_migration_pt(
            ground,
            cand,
            limits,
            vertex,
            &mut hint,
        ) {
            return false;
        }
    }
    *cell_hint = hint;
    true
}

/// The centerline's profile before seeding: bed height, slope, width and distance from the mouth at
/// each vertex, and the length over which seeding fades out towards the ends.
#[derive(Clone, Copy)]
pub(super) struct SeedProfile<'p> {
    pub(super) elevs0: &'p [f64],
    pub(super) slopes0: &'p [f64],
    pub(super) widths0: &'p [f64],
    pub(super) dist_mouth0: &'p [f64],
    pub(super) damp_len0: f64,
}

/// Seeds broadband non-periodic asymmetry before Howard–Knutson migration,
/// tapering displacements cleanly around any valley-wall or clearance-blocked vertices.
pub(super) fn seed_meander_asymmetry(
    ground: MigrationGround<'_>,
    pts: &mut [Point2D],
    profile: SeedProfile<'_>,
    is_ocean_mouth: bool,
    capture_oxbows: bool,
    decay_min_m: f64,
    belt_mult: f64,
) {
    let SeedProfile { elevs0, slopes0, widths0, dist_mouth0, damp_len0 } = profile;
    let MigrationGround { surf, grid, valley, h_source } = ground;
    let n0 = pts.len();
    let init_pts = pts.to_vec();
    let mut sc = SeedScratch {
        run_mins: vec![elevs0[0]; n0],
        freedoms: vec![0.0_f64; n0],
        ds_arr: vec![300.0_f64; n0],
        seed_disp: vec![0.0_f64; n0],
        seed_norm: vec![[0.0_f64; 2]; n0],
        seed_blocked: vec![false; n0],
    };
    let seeder = MeanderSeeder {
        surf,
        grid,
        valley,
        init_pts: &init_pts,
        elevs0,
        slopes0,
        widths0,
        dist_mouth0,
        damp_len0,
        h_source,
        is_ocean_mouth,
        capture_oxbows,
        decay_min_m,
        belt_mult,
        ws: compact_width_scale(surf),
    };
    seeder.seed_displacements(&mut sc);
    taper_wall_blocked_disp(&mut sc.seed_disp, &sc.seed_blocked);
    let pre_smooth = sc.seed_disp.clone();
    if !capture_oxbows && n0 >= 5 {
        seeder.smooth_and_recheck(&mut sc, &pre_smooth);
    }
    for i in 1..n0.saturating_sub(1) {
        if sc.seed_disp[i].abs() >= 1.0 {
            pts[i] = surf.offset_m(init_pts[i], sc.seed_norm[i][0] * sc.seed_disp[i], sc.seed_norm[i][1] * sc.seed_disp[i]);
        }
    }
}

/// Per-vertex working values of the seeding: the lowest elevation upstream, floodplain freedom,
/// local spacing, and each vertex's lateral shift, the normal it shifts along, and whether it
/// was blocked.
struct SeedScratch {
    run_mins: Vec<f64>,
    freedoms: Vec<f64>,
    ds_arr: Vec<f64>,
    seed_disp: Vec<f64>,
    seed_norm: Vec<[f64; 2]>,
    seed_blocked: Vec<bool>,
}

/// The river being seeded (as it was before seeding) and what its bends must respect.
struct MeanderSeeder<'a> {
    surf: &'a HydroSurface<'a>,
    grid: &'a RiverSpatialGrid,
    valley: &'a ValleyAxis<'a>,
    init_pts: &'a [Point2D],
    elevs0: &'a [f64],
    slopes0: &'a [f64],
    widths0: &'a [f64],
    dist_mouth0: &'a [f64],
    damp_len0: f64,
    h_source: f64,
    is_ocean_mouth: bool,
    capture_oxbows: bool,
    decay_min_m: f64,
    belt_mult: f64,
    ws: f64,
}

impl MeanderSeeder<'_> {
    /// Gives every interior vertex its seeded lateral shift, or marks it blocked when no scaled
    /// version of the shift is valid.
    fn seed_displacements(&self, sc: &mut SeedScratch) {
        let (surf, init_pts, elevs0) = (self.surf, self.init_pts, self.elevs0);
        let n0 = init_pts.len();
        let taper_div = ((n0 as f64) / 6.0).clamp(2.0, 4.0);
        let mut run_min0 = elevs0[0];
        let mut cell_hint0 = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
        for i in 1..n0.saturating_sub(1) {
            run_min0 = run_min0.min(elevs0[i - 1]);
            sc.run_mins[i] = run_min0;
            let freedom = floodplain_freedom(self.slopes0[i] * self.ws);
            sc.freedoms[i] = freedom;
            let min_free = if self.capture_oxbows { 0.55 } else { 0.12 };
            if freedom < min_free {
                continue;
            }
            let end_taper = ((i.min(n0 - 1 - i) as f64) / taper_div).clamp(0.0, 1.0)
                * coastal_smoothstep(self.dist_mouth0[i], self.damp_len0);
            if end_taper <= 1e-4 {
                continue;
            }
            let (nx, ny, ds) = local_normal_and_ds(surf, init_pts, i);
            sc.seed_norm[i] = [nx, ny];
            sc.ds_arr[i] = ds;
            let disp = if self.capture_oxbows {
                let Some(fine) = self.fine_bend_displacement(i, ds, freedom, end_taper) else { continue };
                fine
            } else {
                self.valley_wander_displacement(i, ds, freedom, end_taper)
            };
            if disp.abs() < 1.5 {
                continue;
            }
            if let Some(d_ok) = self.largest_valid_fraction(sc, i, disp, &mut cell_hint0) {
                sc.seed_disp[i] = d_ok;
            } else {
                sc.seed_blocked[i] = true;
            }
        }
    }

    /// The fine-pass shift at vertex `i`: two-octave bends on wide inland reaches only (`None`
    /// near an ocean mouth or where the river is too narrow).
    fn fine_bend_displacement(&self, i: usize, ds: f64, freedom: f64, end_taper: f64) -> Option<f64> {
        let (surf, init_pts, widths0) = (self.surf, self.init_pts, self.widths0);
        let (w_lo, w_hi) = fine_width_gate_bounds(surf);
        let inland_ok = !self.is_ocean_mouth
            || self.dist_mouth0[i] > (self.damp_len0 * 1.8).max(12_000.0 * compact_width_scale(surf));
        let width_gate = smoothstep(w_lo, w_hi, widths0[i]);
        if !inland_ok || width_gate <= 1e-4 {
            return None;
        }
        let base_l = (widths0[i] * 1.85).max(ds * 2.75).max(self.decay_min_m);
        let scale_a = (base_l * 5.0).max(widths0[i] * 14.0).max(ds * 13.5);
        let scale_b = scale_a * 2.15;
        let act_v = (smooth_seed_noise(surf, init_pts[i], scale_b * 1.4, 43.7) * 0.5 + 0.5).powf(1.4);
        let seed_val = 0.60 * smooth_seed_noise(surf, init_pts[i], scale_a, 3.1)
            + 0.40 * smooth_seed_noise(surf, init_pts[i], scale_b, 17.3);
        let amp = (widths0[i] * 3.2).max(ds * 1.05 * width_gate).min(ds * 1.35);
        Some((seed_val * amp * (0.38 + 1.25 * act_v) * freedom * width_gate * end_taper).clamp(-ds * 0.80, ds * 0.80))
    }

    /// Broadband 1/f golden-ratio-spaced valley wander (4 non-harmonic octaves + intermittent
    /// reach activity) avoids narrow-band single-octave periodicity and Voronoi straight chords.
    fn valley_wander_displacement(&self, i: usize, ds: f64, freedom: f64, end_taper: f64) -> f64 {
        let (surf, init_pts, ws) = (self.surf, self.init_pts, self.ws);
        let s0 = (surf.avg_cell_spacing_m * 2.6 * ws).clamp(24_000.0 * ws, 72_000.0);
        let s1 = s0 / 1.618;
        let s2 = s1 / 1.618;
        let s3 = (s2 / 1.618).max(self.decay_min_m * 1.9 * ws);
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
    }

    /// Whether vertex `i` can shift `d_try` metres along its normal without leaving its valley
    /// or crossing other water.
    fn shift_is_valid(&self, sc: &SeedScratch, i: usize, d_try: f64, cell_hint: &mut usize) -> bool {
        let [nx, ny] = sc.seed_norm[i];
        displacement_path_valid(
            MigrationGround { surf: self.surf, grid: self.grid, valley: self.valley, h_source: self.h_source },
            SidewaysPush { origin: self.init_pts[i], nx, ny, d_try, ds: sc.ds_arr[i] },
            MigrationLimits {
                upstream_elev: sc.run_mins[i],
                freedom: sc.freedoms[i],
                width_m: self.widths0[i],
                belt_mult: self.belt_mult,
                is_fine_pass: self.capture_oxbows,
            },
            ChainVertex { idx: i, n: self.init_pts.len() },
            cell_hint,
        )
    }

    /// The largest of the full, 55% and 28% versions of the shift `disp` that vertex `i` can make.
    fn largest_valid_fraction(&self, sc: &SeedScratch, i: usize, disp: f64, cell_hint: &mut usize) -> Option<f64> {
        for &frac in &[1.0_f64, 0.55, 0.28] {
            let d_try = disp * frac;
            if d_try.abs() < 1.5 {
                break;
            }
            if self.shift_is_valid(sc, i, d_try, cell_hint) {
                return Some(d_try);
            }
        }
        None
    }

    /// Smooths the shifts along the river three times, then puts back the unsmoothed shift
    /// `pre_smooth` wherever the smoothed one is no longer valid.
    fn smooth_and_recheck(&self, sc: &mut SeedScratch, pre_smooth: &[f64]) {
        let (surf, init_pts) = (self.surf, self.init_pts);
        let n0 = init_pts.len();
        for _ in 0..3 {
            let prev_d = sc.seed_disp.clone();
            for i in 1..n0 - 1 {
                if !sc.seed_blocked[i] {
                    sc.seed_disp[i] = 0.25 * prev_d[i - 1] + 0.50 * prev_d[i] + 0.25 * prev_d[i + 1];
                }
            }
        }
        let mut hint = surf.nearest_cell(init_pts[0][0], init_pts[0][1], 0);
        for i in 1..n0 - 1 {
            if (sc.seed_disp[i] - pre_smooth[i]).abs() < 1.0 {
                continue;
            }
            let [nx, ny] = sc.seed_norm[i];
            if nx == 0.0 && ny == 0.0 {
                sc.seed_disp[i] = 0.0;
                continue;
            }
            if !self.shift_is_valid(sc, i, sc.seed_disp[i], &mut hint) {
                sc.seed_disp[i] = pre_smooth[i];
            }
        }
    }
}
