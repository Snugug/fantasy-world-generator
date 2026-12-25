//! Targeted local Howard–Knutson neck-cutoff maturation for mature flat-floodplain meander bends.
//!
//! Global alluvial meandering stays restrained and geomorphically smooth everywhere; only the
//! tightest existing flat-floodplain bend apices (`freedom >= 0.72`, `W >= 44 m`, strictly inland)
//! are locally evolved through additional HK migration until a genuine horseshoe neck cutoff
//! excises cleanly. If a candidate bend does not pinch off cleanly, the local trial is discarded
//! so zero extra distortion or squiggles are left on the live channel.

use super::meander_confinement::{
    belt_half_width_m, is_valid_migration_pt, local_normal_and_ds, signed_curvature_m, smooth_erodibility,
    taper_wall_blocked_disp, ChainVertex, MigrationLimits, MigrationGround,
};
use super::meander_resample::{compute_dist_to_mouth, compute_slopes_and_widths, floodplain_freedom, smooth_centerline_dry, smoothstep};
use super::river_grid::{excise_neck_cutoffs, ExcisedOxbow, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use super::valley_axis::ValleyAxis;
use crate::gen::spline::Point2D;

/// Evolves up to `2` mature flat-floodplain bend apices locally under Howard–Knutson migration
/// to genuine neck-cutoff excision, committing ONLY when a clean horseshoe cutoff occurs.
pub(super) fn mature_floodplain_bend_cutoffs(
    ground: MigrationGround<'_>,
    pts: &mut Vec<Point2D>,
    flux: &mut Vec<f64>,
    is_lake_outlet: bool,
    is_ocean_mouth: bool,
    decay_min_m: f64,
    oxbows: &mut Vec<ExcisedOxbow>,
) {
    let MigrationGround { surf, grid, valley, h_source } = ground;
    if !oxbows.is_empty() || pts.len() < 48 {
        return;
    }
    let (elevs, slopes, widths) = compute_slopes_and_widths(surf, pts, flux, is_lake_outlet);
    let dist_mouth = compute_dist_to_mouth(surf, pts);
    let avg_w = widths.iter().sum::<f64>() / widths.len().max(1) as f64;
    if avg_w < 68.0 {
        return;
    }
    let damp_len = if is_ocean_mouth {
        (avg_w * 28.0).clamp(4500.0, 12000.0).min(dist_mouth[0] * 0.30)
    } else {
        0.0
    };
    let inland_min = (damp_len * 2.2).max(18_000.0);

    let mut chosen = choose_mature_bend_apices(surf, pts, &widths, &slopes, &dist_mouth, is_ocean_mouth, inland_min);
    if chosen.is_empty() {
        return;
    }

    // Process chosen peaks from downstream to upstream so an excised loop never shifts earlier indices.
    chosen.sort_unstable_by(|a, b| b.cmp(a));
    let tail_excl = if is_ocean_mouth { damp_len.min(6_000.0) } else { 0.0 };
    let trial = BendCutoffTrial { surf, grid, valley, h_source, decay_min_m, tail_excl, elevs: &elevs, slopes: &slopes };

    for peak in chosen {
        if !oxbows.is_empty() || pts.len() < 48 || peak + 14 >= pts.len() || peak < 14 {
            continue;
        }
        let mut trial_pts = pts.clone();
        let mut trial_flux = flux.clone();
        let mut trial_widths = widths.clone();
        if trial_widths.len() != trial_pts.len() {
            let (_, _, w) = compute_slopes_and_widths(surf, &trial_pts, &trial_flux, is_lake_outlet);
            trial_widths = w;
        }
        let captured = trial.evolve_to_cutoff(&mut trial_pts, &mut trial_flux, &mut trial_widths, peak);

        if !captured.is_empty() {
            smooth_centerline_dry(surf, &mut trial_pts, 2, 0.20);
            *pts = trial_pts;
            *flux = trial_flux;
            oxbows.extend(captured);
        }
    }
}

/// Rank existing flat-floodplain bend apices by smooth 2-segment curvature magnitude FIRST
/// (before expensive shoreline queries!) so peak discovery is sub-millisecond; returns the
/// sharpest one that is clear of any shoreline.
fn choose_mature_bend_apices(
    surf: &HydroSurface<'_>,
    pts: &[Point2D],
    widths: &[f64],
    slopes: &[f64],
    dist_mouth: &[f64],
    is_ocean_mouth: bool,
    inland_min: f64,
) -> Vec<usize> {
    let n = pts.len();
    let mut peaks: Vec<(usize, f64)> = Vec::new();
    for i in 16..n.saturating_sub(18) {
        if widths[i] < 72.0 || floodplain_freedom(slopes[i]) < 0.80 {
            continue;
        }
        if is_ocean_mouth && dist_mouth[i] < inland_min {
            continue;
        }
        let k_abs = signed_curvature_m(surf, pts[i - 2], pts[i], pts[i + 2]).abs();
        if k_abs >= 0.00038 {
            peaks.push((i, k_abs));
        }
    }
    peaks.sort_by(|a, b| b.1.total_cmp(&a.1));

    let mut chosen: Vec<usize> = Vec::new();
    for (idx, _) in peaks {
        if chosen.iter().all(|&c| c.abs_diff(idx) >= 36)
            && !surf.water_boundary.has_shoreline_within(pts[idx], 2000.0, 0)
        {
            chosen.push(idx);
            if !chosen.is_empty() {
                break;
            }
        }
    }
    chosen
}

/// What a trial migration of one bend reads from the live river and the ground around it.
struct BendCutoffTrial<'a> {
    surf: &'a HydroSurface<'a>,
    grid: &'a RiverSpatialGrid,
    valley: &'a ValleyAxis<'a>,
    h_source: f64,
    decay_min_m: f64,
    tail_excl: f64,
    elevs: &'a [f64],
    slopes: &'a [f64],
}

/// The per-vertex working values of a trial migration. The trial only reads and moves vertices
/// within the window's stencil reach, so each vector spans that reach alone (indexed from `o`),
/// not the whole river.
struct MigrationScratch {
    win_lo: usize,
    win_hi: usize,
    k_lo: usize,
    o: usize,
    prev: Vec<Point2D>,
    raw_k: Vec<f64>,
    r0: Vec<f64>,
    erod: Vec<f64>,
    seg_ds: Vec<f64>,
    normals: Vec<[f64; 2]>,
    step_disp: Vec<f64>,
    step_base: Vec<Point2D>,
    step_blocked: Vec<bool>,
}

impl BendCutoffTrial<'_> {
    /// Migrates the bend around `peak` on the trial channel until its neck pinches off, returning
    /// the excised loop (empty if it never does).
    fn evolve_to_cutoff(
        &self,
        trial_pts: &mut Vec<Point2D>,
        trial_flux: &mut Vec<f64>,
        trial_widths: &mut Vec<f64>,
        peak: usize,
    ) -> Vec<ExcisedOxbow> {
        let surf = self.surf;
        let win_lo = peak.saturating_sub(14).max(4);
        let win_hi = (peak + 14).min(trial_pts.len().saturating_sub(5));
        let m0 = trial_pts.len();
        if win_hi + 3 >= m0 || win_lo < 3 {
            return Vec::new();
        }
        let k_lo = win_lo.saturating_sub(10).max(2);
        let o = k_lo - 2;
        let reach = (win_hi + 6).min(m0 - 1) + 1 - o;
        let prev = trial_pts[o..o + reach].to_vec();
        let mut s = MigrationScratch {
            win_lo,
            win_hi,
            k_lo,
            o,
            raw_k: vec![0.0_f64; reach],
            r0: vec![0.0_f64; reach],
            erod: vec![0.0_f64; reach],
            seg_ds: vec![0.0_f64; reach],
            normals: vec![[0.0_f64; 2]; reach],
            step_disp: vec![0.0_f64; reach],
            step_base: prev.clone(),
            step_blocked: vec![false; reach],
            prev,
        };

        for iter in 0..24 {
            let m = trial_pts.len();
            if win_hi + 3 >= m || win_lo < 3 {
                break;
            }
            self.measure_reach(&mut s, trial_pts, trial_widths);
            self.migrate_window(&mut s, trial_widths, m);
            taper_wall_blocked_disp(&mut s.step_disp, &s.step_blocked);
            for i in win_lo..=win_hi {
                if !s.step_blocked[i - o] && (s.step_disp[i - o].abs() >= 0.5 || s.step_base[i - o] != s.prev[i - o]) {
                    trial_pts[i] = surf.offset_m(s.step_base[i - o], -s.normals[i - o][0] * s.step_disp[i - o], -s.normals[i - o][1] * s.step_disp[i - o]);
                }
            }
            if iter >= 3 && iter % 2 == 1 {
                let cut = excise_neck_cutoffs(surf, trial_pts, trial_flux, trial_widths, 5.60, true, self.tail_excl);
                if !cut.is_empty() {
                    return cut;
                }
            }
        }
        Vec::new()
    }

    /// Snapshots the trial channel over the reach and measures its normals, spacing, smoothed
    /// curvature and bank erodibility there.
    fn measure_reach(&self, s: &mut MigrationScratch, trial_pts: &[Point2D], trial_widths: &[f64]) {
        let surf = self.surf;
        let (k_lo, o) = (s.k_lo, s.o);
        let m = trial_pts.len();
        let k_hi = (s.win_hi + 4).min(m - 3);
        let copy_lo = k_lo.saturating_sub(2);
        let copy_hi = (k_hi + 2).min(m - 1);
        s.prev[copy_lo - o..=copy_hi - o].copy_from_slice(&trial_pts[copy_lo..=copy_hi]);
        for i in k_lo..=k_hi {
            let (nx, ny, ds) = local_normal_and_ds(surf, &s.prev, i - o);
            s.normals[i - o] = [nx, ny];
            s.seg_ds[i - o] = ds;
            s.raw_k[i - o] = signed_curvature_m(surf, s.prev[i - 2 - o], s.prev[i - o], s.prev[i + 2 - o]);
        }
        for i in k_lo..=k_hi {
            let k_s = 0.25 * s.raw_k[i - 1 - o] + 0.50 * s.raw_k[i - o] + 0.25 * s.raw_k[i + 1 - o];
            let erod_scale = (trial_widths[i] * 18.0).max(self.decay_min_m * 3.0).max(s.seg_ds[i - o] * 9.0);
            s.r0[i - o] = k_s;
            s.erod[i - o] = smooth_erodibility(surf, s.prev[i - o], erod_scale);
        }
    }

    /// Works out one migration step for every vertex of the window: where each moves from
    /// (`step_base`), how far along its normal (`step_disp`), and which are blocked.
    fn migrate_window(&self, s: &mut MigrationScratch, trial_widths: &[f64], m: usize) {
        let (surf, elevs) = (self.surf, self.elevs);
        let (win_lo, win_hi, o) = (s.win_lo, s.win_hi, s.o);
        let mut run_min_e = elevs[win_lo.min(elevs.len() - 1)];
        let mut cell_hint = surf.nearest_cell(s.prev[win_lo - o][0], s.prev[win_lo - o][1], 0);
        s.step_disp[win_lo - o..=win_hi - o].fill(0.0);
        s.step_blocked[win_lo - o..=win_hi - o].fill(false);
        s.step_base[win_lo - o..=win_hi - o].copy_from_slice(&s.prev[win_lo - o..=win_hi - o]);
        for i in win_lo..=win_hi {
            let e_i = elevs.get(i).copied().unwrap_or(run_min_e);
            run_min_e = run_min_e.min(e_i);
            let s_i = self.slopes.get(i).copied().unwrap_or(0.0005);
            let freedom = floodplain_freedom(s_i);
            if freedom < 0.55 {
                continue;
            }
            let edge_d = (i - win_lo).min(win_hi - i) as f64;
            let win_taper = smoothstep(0.0, 4.0, edge_d);
            if win_taper <= 1e-4 {
                continue;
            }
            let (base_p, disp) = self.bank_migration(s, trial_widths[i], i, freedom, win_taper);
            let cand = surf.offset_m(base_p, -s.normals[i - o][0] * disp, -s.normals[i - o][1] * disp);
            if is_valid_migration_pt(
                MigrationGround { surf, grid: self.grid, valley: self.valley, h_source: self.h_source },
                cand,
                MigrationLimits {
                    upstream_elev: run_min_e,
                    freedom,
                    width_m: trial_widths[i],
                    belt_mult: 22.0,
                    is_fine_pass: true,
                },
                ChainVertex { idx: i, n: m },
                &mut cell_hint,
            ) {
                s.step_base[i - o] = base_p;
                s.step_disp[i - o] = disp;
            } else if disp.abs() >= 3.0 {
                s.step_blocked[i - o] = true;
            }
        }
    }

    /// How vertex `i` (channel width `width_m`) wants to move this step: the lightly smoothed
    /// point it moves from, and its signed displacement along the normal, held inside the belt.
    fn bank_migration(&self, s: &MigrationScratch, width_m: f64, i: usize, freedom: f64, win_taper: f64) -> (Point2D, f64) {
        let surf = self.surf;
        let (prev, o) = (&s.prev, s.o);
        let ds = s.seg_ds[i - o].max(80.0);
        let inv_alpha = (width_m * 1.85).max(ds * 2.50).max(self.decay_min_m);
        // Bank erosion is the bank's own erodibility times the near-bank flow (Ikeda et al. 1981).
        let r_eff = s.erod[i - o] * (-s.r0[i - o] + 2.65 * s.upstream_weighted_curvature(i, inv_alpha));
        let mut raw_disp = r_eff * ds * ds * 1.05 * freedom * win_taper;
        let belt_hw = belt_half_width_m(surf, prev[i - o], width_m, freedom, 22.0, true);
        let cur_dist = self.valley.station(surf, prev[i - o]).1;
        if cur_dist > belt_hw * 0.85 {
            raw_disp *= (1.0 - smoothstep(belt_hw * 0.85, belt_hw, cur_dist)).max(0.05);
        }
        let disp = raw_disp.clamp(-ds * 0.34, ds * 0.34);
        let bh_x = -(prev[i - 2 - o][0] - 4.0 * prev[i - 1 - o][0] + 6.0 * prev[i - o][0] - 4.0 * prev[i + 1 - o][0] + prev[i + 2 - o][0]) / 16.0;
        let bh_y = -(prev[i - 2 - o][1] - 4.0 * prev[i - 1 - o][1] + 6.0 * prev[i - o][1] - 4.0 * prev[i + 1 - o][1] + prev[i + 2 - o][1]) / 16.0;
        let mid_x = 0.5 * (prev[i - 1 - o][0] + prev[i + 1 - o][0]) - prev[i - o][0];
        let mid_y = 0.5 * (prev[i - 1 - o][1] + prev[i + 1 - o][1]) - prev[i - o][1];
        let base_p = [
            prev[i - o][0] + bh_x * 0.36 + mid_x * 0.06,
            prev[i - o][1] + bh_y * 0.36 + mid_y * 0.06,
        ];
        (base_p, disp)
    }
}

impl MigrationScratch {
    /// The smoothed curvature at vertex `i` averaged with what lies upstream of it, each vertex
    /// weighted down exponentially with its distance back (decay length `inv_alpha` metres).
    fn upstream_weighted_curvature(&self, i: usize, inv_alpha: f64) -> f64 {
        let o = self.o;
        let neg_inv = -1.0 / inv_alpha;
        let arc_cut = inv_alpha * 12.0;
        let (mut w_sum, mut r_sum, mut arc_back) = (0.0, 0.0, 0.0);
        let lo = i.saturating_sub(24).max(self.k_lo);
        for j in (lo..=i).rev() {
            if j < i {
                arc_back += self.seg_ds[j - o].max(80.0);
                if arc_back > arc_cut {
                    break;
                }
            }
            let wt = (arc_back * neg_inv).exp();
            w_sum += wt;
            r_sum += wt * self.r0[j - o];
        }
        r_sum / w_sum.max(1e-9)
    }
}
