//! One explicit Howard–Knutson migration step: each free vertex's lateral displacement from its
//! migration-rate curvature, damped by the terrace belt and capped by CFL, then kept only where
//! the moved vertex stays inside the valley, on dry land and clear of other rivers.

use super::meander_confinement::{
    compact_width_scale, fine_width_gate_bounds, is_valid_migration_pt_at, local_normal_and_ds, signed_curvature_m,
    taper_wall_blocked_disp, ChainVertex, MigrationLimits, MigrationGround,
};
use super::meander_disp::{biharmonic_base, gates, raw_displacement};
use super::meander_evolution::MeanderPass;
use super::meander_resample::floodplain_freedom;
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;
use crate::gen::terrain_ground::{ground_sampler, GroundSampler};
use rayon::prelude::*;

/// Elevations, slopes, widths, cached substrate fields, and distance to the mouth along a centerline.
pub(super) struct ChannelProfile {
    pub elevs: Vec<f64>,
    pub slopes: Vec<f64>,
    pub widths: Vec<f64>,
    pub dist_mouth: Vec<f64>,
    /// Coastal tidal/backwater damping length above an ocean mouth (meters; 0 elsewhere).
    pub damp_len: f64,
    /// Cached bank erodibility per vertex (recomputed on profile rebuild / resample).
    pub erod: Vec<f64>,
    /// Cached clamped substrate decay multiplier per vertex (recomputed on profile rebuild / resample).
    pub decay_sub: Vec<f64>,
}

/// Per-vertex fields of one iteration, kept between iterations so their buffers are reused.
#[derive(Default)]
pub(super) struct CurvatureField {
    /// Left-hand unit normal at each vertex.
    pub normals: Vec<[f64; 2]>,
    /// Mean length of the two segments at each vertex (meters).
    pub seg_ds: Vec<f64>,
    raw_k: Vec<f64>,
    /// Binomially smoothed signed curvature (rad/m).
    pub smooth_k: Vec<f64>,
    /// Migration-rate curvature: local erodibility × (`Ω κ + Γ` × the upstream-weighted mean of `κ`).
    pub r_eff: Vec<f64>,
}

/// The planned move of every vertex in one step, kept between steps so its buffers are reused.
#[derive(Default)]
pub(super) struct MeanderStep {
    prev: Vec<Point2D>,
    disp: Vec<f64>,
    base: Vec<Point2D>,
    blocked: Vec<bool>,
    upstream_min: Vec<f64>,
    /// Each vertex's last nearest mesh cell, the starting point of its next nearest-cell search.
    cell_hints: Vec<usize>,
    /// Cached exact `(point, (v_idx, dist_axis))` from the previous iteration to avoid re-querying `valley.station(prev[i])`.
    station_cache: Vec<(Point2D, (usize, f64))>,
}

/// What a vertex does in one step.
enum Move {
    Hold,
    /// Displaced by the distance along its normal from the smoothed base point.
    To(Point2D, f64),
    /// Its move was refused by a valley wall, the coast or another river.
    Blocked,
}

/// Weight of a vertex's own curvature in the migration rate (`Ω`, Howard–Knutson).
const OMEGA: f64 = -1.0;
/// Weight of the upstream-convolved curvature in the migration rate (`Γ`, Howard–Knutson).
const GAMMA: f64 = 2.65;

impl MeanderPass<'_> {
    /// First vertex free and wide enough to migrate, if any lies inside the pinned ends.
    fn first_active(&self, prof: &ChannelProfile) -> Option<usize> {
        let ws = compact_width_scale(self.surf);
        let (w_lo, _) = fine_width_gate_bounds(self.surf);
        let n = prof.widths.len();
        (2..n - 2).find(|&i| floodplain_freedom(prof.slopes[i] * ws) >= 0.10 && (!self.capture_oxbows || prof.widths[i] > w_lo))
    }

    /// One explicit migration step. False when no vertex can migrate.
    pub(super) fn migrate(
        &self,
        pts: &mut [Point2D],
        prof: &ChannelProfile,
        field: &mut CurvatureField,
        step: &mut MeanderStep,
    ) -> bool {
        let Some(first_active) = self.first_active(prof) else { return false };
        let prep_lo = first_active.saturating_sub(30).max(1);
        self.curvature(pts, prep_lo, field);
        self.upstream_curvature(prep_lo, prof, field);
        step.plan(self, pts, prof, field);
        step.apply(self.surf, pts, field);
        true
    }

    /// Normals, segment lengths and smoothed curvature from `prep_lo`.
    /// Runs sequentially inside wave-parallel rivers (zero nested Rayon overhead).
    fn curvature(&self, pts: &[Point2D], prep_lo: usize, f: &mut CurvatureField) {
        let surf = self.surf;
        let n = pts.len();
        let CurvatureField { normals, seg_ds, raw_k, smooth_k, r_eff, .. } = f;
        for v in [&mut *seg_ds, &mut *raw_k, &mut *smooth_k, &mut *r_eff] {
            v.clear();
            v.resize(n, 0.0);
        }
        normals.clear();
        normals.resize(n, [0.0; 2]);
        for i in prep_lo..n - 1 {
            let (nx, ny, d) = local_normal_and_ds(surf, pts, i);
            normals[i] = [nx, ny];
            seg_ds[i] = d;
            let prev_p = if i >= 2 { pts[i - 2] } else { pts[i - 1] };
            let next_p = if i + 2 < n { pts[i + 2] } else { pts[i + 1] };
            raw_k[i] = signed_curvature_m(surf, prev_p, pts[i], next_p);
        }
        for i in prep_lo..n - 1 {
            smooth_k[i] = 0.25 * raw_k[i - 1] + 0.50 * raw_k[i] + 0.25 * raw_k[i + 1];
        }
    }

    /// Howard–Knutson migration-rate curvature using cached substrate `erod` and `decay_sub`
    /// with live segment spacing `seg_ds`.
    fn upstream_curvature(&self, prep_lo: usize, prof: &ChannelProfile, f: &mut CurvatureField) {
        let mut k_sum = 0.0;
        let mut w_sum = 0.0;
        for i in prep_lo..f.smooth_k.len() - 1 {
            let ds = f.seg_ds[i].max(80.0);
            let base_decay = if self.capture_oxbows {
                (prof.widths[i] * 1.85).max(ds * 2.75).max(self.decay_min_m)
            } else {
                (ds * 1.95).max(prof.widths[i] * 3.0).max(self.decay_min_m)
            };
            let dl = base_decay * prof.decay_sub[i];
            let keep = (-f.seg_ds[i - 1].max(80.0) / dl).exp();
            k_sum = f.smooth_k[i] + keep * k_sum;
            w_sum = 1.0 + keep * w_sum;
            f.r_eff[i] = prof.erod[i] * (OMEGA * f.smooth_k[i] + GAMMA * (k_sum / w_sum));
        }
    }
}

impl MeanderStep {
    fn prepare_buffers(&mut self, pts: &[Point2D], prof: &ChannelProfile) {
        let n = pts.len();
        self.prev.clear();
        self.prev.extend_from_slice(pts);
        self.disp.clear();
        self.disp.resize(n, 0.0);
        self.base.clear();
        self.base.extend_from_slice(pts);
        self.blocked.clear();
        self.blocked.resize(n, false);
        self.upstream_min.clear();
        self.upstream_min.extend(prof.elevs.iter().scan(f64::INFINITY, |low, &e| {
            let above = *low;
            *low = low.min(e);
            Some(above)
        }));
        self.cell_hints.resize(n, 0);
        self.station_cache.resize(n, ([f64::NAN, f64::NAN], (0, 0.0)));
    }

    /// Plans every vertex's displacement from the curvature field of `pts`.
    /// Parallelizes in coarse 128-vertex chunks for long rivers (saturating idle cores on
    /// single-river waves without `with_min_len(16)` contention) while sharing a hoisted
    /// `GroundSampler` and carried Voronoi/valley hints inside each chunk.
    pub(super) fn plan(&mut self, pass: &MeanderPass<'_>, pts: &[Point2D], prof: &ChannelProfile, f: &CurvatureField) {
        self.prepare_buffers(pts, prof);
        let (prev, upstream_min) = (&self.prev, &self.upstream_min);
        let span = 2..pts.len() - 2;
        const CHUNK: usize = 128;
        let run_chunk = |base_i: usize,
                         disp_c: &mut [f64],
                         base_c: &mut [Point2D],
                         blk_c: &mut [bool],
                         ch_c: &mut [usize],
                         st_c: &mut [(Point2D, (usize, f64))]| {
            let mut sampler = ground_sampler(pass.surf.tg, pass.surf.state);
            let mut carry_cell = 0usize;
            for k in 0..disp_c.len() {
                let i = base_i + k;
                let mut c_hint = if ch_c[k] != 0 { ch_c[k] } else { carry_cell };
                match vertex_move(
                    pass,
                    StepStart { prev, prof, f },
                    (upstream_min[i], &mut c_hint),
                    &mut st_c[k],
                    &mut sampler,
                    i,
                ) {
                    Move::Hold => {}
                    Move::To(p, d) => {
                        base_c[k] = p;
                        disp_c[k] = d;
                    }
                    Move::Blocked => blk_c[k] = true,
                }
                ch_c[k] = c_hint;
                if c_hint != 0 {
                    carry_cell = c_hint;
                }
            }
        };
        if span.len() >= 384 {
            self.disp[span.clone()]
                .par_chunks_mut(CHUNK)
                .zip(self.base[span.clone()].par_chunks_mut(CHUNK))
                .zip(self.blocked[span.clone()].par_chunks_mut(CHUNK))
                .zip(self.cell_hints[span.clone()].par_chunks_mut(CHUNK))
                .zip(self.station_cache[span].par_chunks_mut(CHUNK))
                .enumerate()
                .for_each(|(ci, ((((dc, bc), blkc), chc), stc))| run_chunk(2 + ci * CHUNK, dc, bc, blkc, chc, stc));
        } else {
            run_chunk(
                2,
                &mut self.disp[span.clone()],
                &mut self.base[span.clone()],
                &mut self.blocked[span.clone()],
                &mut self.cell_hints[span.clone()],
                &mut self.station_cache[span],
            );
        }
    }

    /// Moves the vertices, tapering displacement next to wall-blocked ones.
    pub(super) fn apply(&mut self, surf: &HydroSurface<'_>, pts: &mut [Point2D], f: &CurvatureField) {
        taper_wall_blocked_disp(&mut self.disp, &self.blocked);
        for i in 2..pts.len() - 2 {
            if !self.blocked[i] && (self.disp[i].abs() >= 0.5 || self.base[i] != self.prev[i]) {
                let d = self.disp[i];
                pts[i] = surf.offset_m(self.base[i], -f.normals[i][0] * d, -f.normals[i][1] * d);
            }
        }
    }
}

/// What one migration step starts from: the previous centerline, its channel profile and its curvature field.
#[derive(Clone, Copy)]
struct StepStart<'p> {
    prev: &'p [Point2D],
    prof: &'p ChannelProfile,
    f: &'p CurvatureField,
}

/// Vertex `i`'s move in this step, from the previous centerline `prev`.
fn vertex_move(
    pass: &MeanderPass<'_>,
    from: StepStart<'_>,
    (upstream_min, cell_hint): (f64, &mut usize),
    st_cache: &mut (Point2D, (usize, f64)),
    sampler: &mut GroundSampler<'_>,
    i: usize,
) -> Move {
    let StepStart { prev, prof, f } = from;
    let n = prev.len();
    let Some(g) = gates(pass, prof, i, n) else { return Move::Hold };
    let (cur_v, cur_dist) = if st_cache.0 == prev[i] {
        st_cache.1
    } else {
        let hint = (!st_cache.0[0].is_nan()).then_some(st_cache.1 .0);
        let st = pass.valley.station_near(pass.surf, prev[i], hint);
        *st_cache = (prev[i], st);
        st
    };
    let disp = raw_displacement(pass, prev, prof, f, &g, cur_dist, i);
    let base_p = biharmonic_base(prev, i, pass.capture_oxbows);
    let cand = pass.surf.offset_m(base_p, -f.normals[i][0] * disp, -f.normals[i][1] * disp);
    if pass.surf.dist_m(prev[i], cand) < 1.0 {
        return Move::Hold;
    }
    let cand_station = pass.valley.station_near(pass.surf, cand, Some(cur_v));
    let valid = is_valid_migration_pt_at(
        MigrationGround { surf: pass.surf, grid: pass.grid, valley: pass.valley, h_source: pass.h_source },
        cand,
        cand_station,
        MigrationLimits {
            upstream_elev: upstream_min,
            freedom: g.freedom,
            width_m: prof.widths[i],
            belt_mult: pass.belt_mult,
            is_fine_pass: pass.capture_oxbows,
        },
        ChainVertex { idx: i, n },
        cell_hint,
        sampler,
    );
    if valid {
        *st_cache = (cand, cand_station);
        Move::To(base_p, disp)
    } else if disp.abs() >= 3.0 {
        Move::Blocked
    } else {
        Move::Hold
    }
}
