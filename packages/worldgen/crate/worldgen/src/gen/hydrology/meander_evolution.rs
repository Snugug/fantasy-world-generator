//! Two-scale non-periodic Howard–Knutson / Sylvester (2019) meander evolution with hybrid
//! `TerrainGround` valley-wall + fBm alluvial terrace-belt confinement, arc-length resampling,
//! CFL stability caps, and neck-cutoff excision.

use super::meander_confinement::{compact_width_scale, fine_width_gate_bounds, MigrationGround};
use super::meander_oxbow_cutoff::mature_floodplain_bend_cutoffs;
use super::meander_resample::{
    compute_dist_to_mouth, compute_slopes_and_widths, floodplain_freedom, resample_uniform, resample_uniform_in_place,
    MAX_RIVER_VERTICES,
};
use super::meander_seed::{seed_meander_asymmetry, SeedProfile};
use super::meander_step::{ChannelProfile, CurvatureField, MeanderStep};
use super::river_grid::{excise_neck_cutoffs, ExcisedOxbow, RiverSpatialGrid};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

use super::meander_resample::refine_adaptive;
pub use super::meander_resample::{
    compute_slopes_and_widths as compute_river_slopes_and_widths, relax_valley_axis, resample_uniform as resample_river_uniform,
    smooth_centerline_dry,
};
use super::valley_axis::ValleyAxis;
use crate::core::compute_river_width_meters;

/// What a river's meander passes need to know about where it starts and ends.
pub(super) struct RiverEnds {
    pub h_source: f64,
    pub is_lake_outlet: bool,
    pub is_ocean_mouth: bool,
    /// Discharge at the cell where the river's flux first reaches the drawn-river threshold.
    /// Upstream of it lies the channel-head reach, a creek whose bends (`λ ≈ 11·W`, Leopold &
    /// Wolman 1960) are far below the fine pass's spacing, so only valley bends shape it.
    pub alluvial_q: f64,
}

/// Meanders a river whose relaxed valley axis is `valley_pts` in two passes: valley-scale bends
/// on a coarse resampling, then alluvial bends that may cut off into oxbows on a fine one.
/// Returns the centerline, its discharges and the excised oxbows.
pub(super) fn meander_river(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    valley_pts: &[Point2D],
    valley_flux: &[f64],
    ends: &RiverEnds,
) -> (Vec<Point2D>, Vec<f64>, Vec<ExcisedOxbow>) {
    let macro_hi = 2200.0 * (surf.map_width_km / 3200.0).clamp(1.0, 1.25);
    let macro_ds = (surf.avg_cell_spacing_m * 0.16).clamp(1150.0, macro_hi);
    // The same vertex budget as the pass's own resampling, so a long river is seeded and
    // migrated at the valley spacing every other river gets, not a coarser one.
    let (mut pts, mut flux) = resample_uniform(surf, valley_pts, valley_flux, macro_ds, MAX_RIVER_VERTICES);
    smooth_centerline_dry(surf, &mut pts, 5, 0.34);
    let axis_a = pts.clone();
    let elev_a = monotonic_valley_elev(surf, &axis_a);
    let valley_a = ValleyAxis::new(surf, &axis_a, &elev_a);
    MeanderPass {
        surf,
        grid,
        valley: &valley_a,
        h_source: ends.h_source,
        is_lake_outlet: ends.is_lake_outlet,
        is_ocean_mouth: ends.is_ocean_mouth,
        capture_oxbows: false,
        iterations: 7,
        decay_min_m: (macro_ds * 1.65).max(2800.0),
        belt_mult: 18.0,
        step_gain: 0.95,
        resample_ds_m: Some(macro_ds),
    }
    .run(&mut pts, &mut flux);
    // The channel-head reach keeps its valley bends; the fine pass starts where the river did.
    let split = flux.iter().position(|&q| q >= ends.alluvial_q).unwrap_or(0).min(pts.len().saturating_sub(6));
    let (mut head_pts, mut head_flux) = (pts[..split].to_vec(), flux[..split].to_vec());
    let (pts, flux, oxbows) = meander_alluvial_reach(surf, grid, &pts[split..], &flux[split..], ends, split > 0);
    head_pts.extend(pts);
    head_flux.extend(flux);
    (head_pts, head_flux, oxbows)
}

/// The fine pass over the alluvial reach `pts` (refined first): alluvial bends that may cut off
/// into oxbows. `below_head` when a channel-head reach runs above it.
fn meander_alluvial_reach(
    surf: &HydroSurface<'_>,
    grid: &RiverSpatialGrid,
    pts: &[Point2D],
    flux: &[f64],
    ends: &RiverEnds,
    below_head: bool,
) -> (Vec<Point2D>, Vec<f64>, Vec<ExcisedOxbow>) {
    let (mut pts, mut flux) = refine_adaptive(surf, pts, flux);
    let axis_b = pts.clone();
    let elev_b = monotonic_valley_elev(surf, &axis_b);
    let valley_b = ValleyAxis::new(surf, &axis_b, &elev_b);
    let avg_q = flux.iter().sum::<f64>() / flux.len().max(1) as f64;
    let avg_w = compute_river_width_meters(avg_q, surf.map_width_km);
    let fine_ds = (avg_w * 1.45).clamp(240.0, 340.0);
    let fine = MeanderPass {
        surf,
        grid,
        valley: &valley_b,
        h_source: if below_head { surf.sample_elev(pts[0][0], pts[0][1]) } else { ends.h_source },
        is_lake_outlet: ends.is_lake_outlet,
        is_ocean_mouth: ends.is_ocean_mouth,
        capture_oxbows: true,
        iterations: 34,
        decay_min_m: (avg_w * 1.85).max(fine_ds * 2.75).max(700.0),
        belt_mult: 16.0,
        step_gain: 1.05,
        resample_ds_m: Some(fine_ds),
    };
    if !resolves_alluvial_bends(surf, &pts, fine_ds) {
        return (pts, flux, Vec::new());
    }
    let oxbows = fine.run(&mut pts, &mut flux);
    (pts, flux, oxbows)
}

/// Whether the vertex budget lets the fine pass run over `pts` at its own spacing `fine_ds`.
///
/// Its bends grow at the Howard–Knutson wavelength of the curvature decay length, about eight
/// decay lengths (Howard & Knutson 1984), and that decay length can never be shorter than
/// `2.75·ds`. On a river too long for `MAX_RIVER_VERTICES` vertices at `fine_ds` the budget
/// coarsens the spacing, the floor takes over, and every bend of the river grows at the one
/// wavelength the spacing selects (λ ≈ 22·ds): a periodic train set by the vertex count, not the
/// channel. Such a river keeps its valley bends.
fn resolves_alluvial_bends(surf: &HydroSurface<'_>, pts: &[Point2D], fine_ds: f64) -> bool {
    let arc_m: f64 = pts.windows(2).map(|w| surf.dist_m(w[0], w[1])).sum();
    (arc_m / fine_ds).round() < (MAX_RIVER_VERTICES - 1) as f64
}

/// Ground elevation along `axis`, never rising downstream.
fn monotonic_valley_elev(surf: &HydroSurface<'_>, axis: &[Point2D]) -> Vec<f64> {
    let mut sampler = crate::gen::terrain_ground::ground_sampler(surf.tg, surf.state);
    let mut run_min = f64::INFINITY;
    axis.iter()
        .map(|p| {
            run_min = run_min.min(sampler.sample(p[0], p[1]));
            run_min
        })
        .collect()
}

/// One Howard–Knutson migration pass over a river centerline, with everything that stays fixed
/// while it runs.
pub struct MeanderPass<'a> {
    pub surf: &'a HydroSurface<'a>,
    pub grid: &'a RiverSpatialGrid,
    /// The valley axis the channel migrates about, with its floor elevations.
    pub valley: &'a ValleyAxis<'a>,
    pub h_source: f64,
    pub is_lake_outlet: bool,
    pub is_ocean_mouth: bool,
    /// The fine alluvial pass: width-gated, and captures oxbows where necks pinch off.
    pub capture_oxbows: bool,
    pub iterations: usize,
    pub decay_min_m: f64,
    pub belt_mult: f64,
    pub step_gain: f64,
    pub resample_ds_m: Option<f64>,
}

thread_local! {
    /// The curvature field and step buffers of the last pass run on this thread, reused by the next.
    static PASS_BUFFERS: std::cell::RefCell<(CurvatureField, MeanderStep)> = std::cell::RefCell::default();
}

pub(crate) fn clear_meander_buffers_tls() {
    PASS_BUFFERS.with(|b| *b.borrow_mut() = Default::default());
}

impl MeanderPass<'_> {
    /// Runs bounded Howard–Knutson / Sylvester (2019) upstream-weighted curvature migration with
    /// non-periodic fBm bank erodibility, hybrid valley-wall + terrace-belt confinement, coastal
    /// tidal/backwater damping on ocean mouths, CFL cap, and fine-pass neck-cutoff excision.
    pub fn run(&self, pts: &mut Vec<Point2D>, flux: &mut Vec<f64>) -> Vec<ExcisedOxbow> {
        let mut oxbows = Vec::new();
        if pts.len() < 6 {
            return oxbows;
        }
        let Some(damp_len0) = self.seed(pts, flux) else {
            smooth_centerline_dry(self.surf, pts, 1, 0.16);
            return oxbows;
        };
        let (mut field, mut step) = PASS_BUFFERS.with(|b| b.take());
        let mut profile: Option<ChannelProfile> = None;
        for iter in 0..self.iterations {
            if pts.len() < 6 {
                break;
            }
            let prof = match &mut profile {
                Some(p) if p.elevs.len() == pts.len() => p,
                slot => slot.insert(self.profile(pts, flux)),
            };
            if !self.migrate(pts, prof, &mut field, &mut step) {
                break;
            }
            if self.after_step(iter, pts, flux, prof, &mut oxbows) {
                profile = None;
            }
        }
        PASS_BUFFERS.with(|b| b.replace((field, step)));
        self.finish(pts, flux, damp_len0, &mut oxbows);
        oxbows
    }

    /// Seeds smooth non-periodic bend asymmetry and returns the initial coastal damping length,
    /// or `None` on a fine pass over a reach with no wide, free floodplain (nothing to migrate).
    fn seed(&self, pts: &mut [Point2D], flux: &[f64]) -> Option<f64> {
        let surf = self.surf;
        let ws = compact_width_scale(surf);
        let (w_lo, _) = fine_width_gate_bounds(surf);
        let p0 = self.profile(pts, flux);
        if self.capture_oxbows && !p0.widths.iter().zip(&p0.slopes).any(|(&w, &s)| w > w_lo && floodplain_freedom(s * ws) >= 0.25)
        {
            return None;
        }
        // Pass 1 gently seeds valley-scale bends; Pass 2 seeds ONLY wide flat lowland alluvial
        // reaches at long Leopold-Wolman scales (`>= 11 * ds`) so narrow creeks never squiggle.
        seed_meander_asymmetry(
            MigrationGround { surf, grid: self.grid, valley: self.valley, h_source: self.h_source },
            pts,
            SeedProfile {
                elevs0: &p0.elevs,
                slopes0: &p0.slopes,
                widths0: &p0.widths,
                dist_mouth0: &p0.dist_mouth,
                damp_len0: p0.damp_len,
            },
            self.is_ocean_mouth,
            self.capture_oxbows,
            self.decay_min_m,
            self.belt_mult,
        );
        Some(p0.damp_len)
    }

    /// Elevations, slopes, widths, cached substrate fields, and distance to the mouth along `pts`.
    fn profile(&self, pts: &[Point2D], flux: &[f64]) -> ChannelProfile {
        let surf = self.surf;
        let (elevs, slopes, widths) = compute_slopes_and_widths(surf, pts, flux, self.is_lake_outlet);
        let dist_mouth = compute_dist_to_mouth(surf, pts);
        let damp_len = if self.is_ocean_mouth {
            let ws = compact_width_scale(surf);
            let avg_w = widths.iter().sum::<f64>() / widths.len().max(1) as f64;
            (avg_w * 28.0).clamp(4500.0 * ws, 12000.0 * ws).min(dist_mouth[0] * 0.30)
        } else {
            0.0
        };
        let n = pts.len();
        let mut erod = vec![0.0; n];
        let mut decay_sub = vec![0.0; n];
        let ds_est = self.resample_ds_m.unwrap_or(400.0).max(80.0);
        for i in 1..n.saturating_sub(1) {
            let erod_scale = (widths[i] * 18.0).max(self.decay_min_m * 3.0).max(ds_est * 9.0);
            erod[i] = super::meander_confinement::smooth_erodibility(surf, pts[i], erod_scale);
            let base_decay = if self.capture_oxbows {
                (widths[i] * 1.85).max(ds_est * 2.75).max(self.decay_min_m)
            } else {
                (ds_est * 1.95).max(widths[i] * 3.0).max(self.decay_min_m)
            };
            let sub_fac = super::meander_confinement::substrate_decay_factor(surf, pts[i], base_decay);
            decay_sub[i] = if self.capture_oxbows { sub_fac.max(0.92) } else { sub_fac.max(0.65) };
        }
        ChannelProfile { elevs, slopes, widths, dist_mouth, damp_len, erod, decay_sub }
    }

    /// Periodic damping, neck cutoffs and resampling after step `iter`. True when the profile
    /// no longer matches `pts`.
    fn after_step(
        &self,
        iter: usize,
        pts: &mut Vec<Point2D>,
        flux: &mut Vec<f64>,
        prof: &mut ChannelProfile,
        oxbows: &mut Vec<ExcisedOxbow>,
    ) -> bool {
        // Light curvature-preserving damping every 6th step stops pinned-vertex kinks accumulating.
        if iter % 6 == 5 {
            smooth_centerline_dry(self.surf, pts, 1, 0.08);
        }
        let Some(target_ds) = self.resample_ds_m else { return false };
        let need_resample = iter % 8 == 7 || iter + 1 == self.iterations;
        let need_pinch = need_resample || (self.capture_oxbows && iter >= 4 && iter.is_multiple_of(2));
        let mut stale = false;
        if need_pinch {
            let capture = self.capture_oxbows && iter >= 4;
            let cut_scale = if self.capture_oxbows { 5.80 } else { 2.35 };
            let tail_excl = if self.is_ocean_mouth { prof.damp_len.min(6_000.0) } else { 0.0 };
            let cut = excise_neck_cutoffs(self.surf, pts, flux, &mut prof.widths, cut_scale, capture, tail_excl);
            stale = !cut.is_empty();
            oxbows.extend(cut);
        }
        if need_resample {
            resample_uniform_in_place(self.surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
            stale = true;
        }
        stale
    }

    /// Mature-bend cutoffs (fine pass), final smoothing, last neck cutoffs and resampling.
    fn finish(&self, pts: &mut Vec<Point2D>, flux: &mut Vec<f64>, damp_len0: f64, oxbows: &mut Vec<ExcisedOxbow>) {
        let surf = self.surf;
        if self.capture_oxbows {
            mature_floodplain_bend_cutoffs(
                MigrationGround { surf, grid: self.grid, valley: self.valley, h_source: self.h_source },
                pts,
                flux,
                self.is_lake_outlet,
                self.is_ocean_mouth,
                self.decay_min_m,
                oxbows,
            );
            smooth_centerline_dry(surf, pts, 1, 0.16);
        } else {
            smooth_centerline_dry(surf, pts, 1, 0.14);
        }
        let (_, _, mut widths) = compute_slopes_and_widths(surf, pts, flux, self.is_lake_outlet);
        let final_scale = if self.capture_oxbows { 5.40 } else { 2.0 };
        let tail_excl = if self.is_ocean_mouth { damp_len0.min(6_000.0) } else { 0.0 };
        oxbows.extend(excise_neck_cutoffs(surf, pts, flux, &mut widths, final_scale, self.capture_oxbows, tail_excl));
        if let Some(target_ds) = self.resample_ds_m {
            resample_uniform_in_place(surf, pts, flux, target_ds, MAX_RIVER_VERTICES);
        }
        if self.capture_oxbows {
            smooth_centerline_dry(surf, pts, 3, 0.22);
        }
    }
}
