//! One explicit Howard–Knutson migration step: each free vertex's lateral displacement from its
//! migration-rate curvature, damped by the terrace belt and capped by CFL, then kept only where
//! the moved vertex stays inside the valley, on dry land and clear of other rivers.

use super::meander_confinement::{
    belt_half_width_m, belt_min_half_width_m, compact_width_scale, fine_width_gate_bounds, is_valid_migration_pt,
    local_normal_and_ds, signed_curvature_m, smooth_erodibility, substrate_decay_factor, taper_wall_blocked_disp,
};
use super::meander_evolution::MeanderPass;
use super::meander_resample::{coastal_smoothstep, floodplain_freedom, smoothstep};
use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;
use rayon::prelude::*;

/// Elevations, slopes, widths and distance to the mouth along a centerline.
pub(super) struct ChannelProfile {
    pub elevs: Vec<f64>,
    pub slopes: Vec<f64>,
    pub widths: Vec<f64>,
    pub dist_mouth: Vec<f64>,
    /// Coastal tidal/backwater damping length above an ocean mouth (meters; 0 elsewhere).
    pub damp_len: f64,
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
    /// Bank erodibility at each vertex: scales how fast that bank yields to the flow.
    erod: Vec<f64>,
    /// Curvature decay length `1/α` (meters).
    decay: Vec<f64>,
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
}

/// What a vertex does in one step.
enum Move {
    Hold,
    /// Displaced by the distance along its normal from the smoothed base point.
    To(Point2D, f64),
    /// Its move was refused by a valley wall, the coast or another river.
    Blocked,
}

/// The vertex-local factors that scale a migration step.
struct Gates {
    freedom: f64,
    width_gate: f64,
    end_taper: f64,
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
        self.curvature(pts, prof, prep_lo, field);
        self.upstream_curvature(prep_lo, field);
        step.plan(self, pts, prof, field);
        step.apply(self.surf, pts, field);
        true
    }

    /// Normals, segment lengths, smoothed curvature and erodibility-scaled curvature from `prep_lo`.
    fn curvature(&self, pts: &[Point2D], prof: &ChannelProfile, prep_lo: usize, f: &mut CurvatureField) {
        let surf = self.surf;
        let n = pts.len();
        let CurvatureField { normals, seg_ds, raw_k, smooth_k, erod, decay, r_eff } = f;
        for v in [&mut *seg_ds, &mut *raw_k, &mut *smooth_k, &mut *erod, &mut *decay, &mut *r_eff] {
            v.clear();
            v.resize(n, 0.0);
        }
        normals.clear();
        normals.resize(n, [0.0; 2]);
        let span = prep_lo..n - 1;
        normals[span.clone()]
            .par_iter_mut()
            .zip(&mut seg_ds[span.clone()])
            .zip(&mut raw_k[span.clone()])
            .enumerate()
            .with_min_len(256)
            .for_each(|(k, ((normal, ds), raw))| {
                let i = prep_lo + k;
                let (nx, ny, d) = local_normal_and_ds(surf, pts, i);
                (*normal, *ds) = ([nx, ny], d);
                // 2-segment symmetric chord curvature annihilates Nyquist/4*ds vertex noise while
                // preserving >93% of true meander-bend curvature, tripling the Von Neumann limit.
                let prev_p = if i >= 2 { pts[i - 2] } else { pts[i - 1] };
                let next_p = if i + 2 < n { pts[i + 2] } else { pts[i + 1] };
                *raw = signed_curvature_m(surf, prev_p, pts[i], next_p);
            });
        // Binomial pre-smoothing removes Nyquist vertex noise while keeping bend inflections.
        let (raw_k, seg_ds) = (&*raw_k, &*seg_ds);
        smooth_k[span.clone()]
            .par_iter_mut()
            .zip(&mut erod[span.clone()])
            .zip(&mut decay[span])
            .enumerate()
            .with_min_len(32)
            .for_each(|(k, ((k_s, e), dl))| {
                let i = prep_lo + k;
                *k_s = 0.25 * raw_k[i - 1] + 0.50 * raw_k[i] + 0.25 * raw_k[i + 1];
                let erod_scale = (prof.widths[i] * 18.0).max(self.decay_min_m * 3.0).max(seg_ds[i] * 9.0);
                *e = smooth_erodibility(surf, pts[i], erod_scale);
                *dl = self.decay_length(pts[i], prof.widths[i], seg_ds[i]);
            });
    }

    /// Curvature decay length `1/α` at `p` (meters): bend friction over substrate.
    fn decay_length(&self, p: Point2D, width: f64, seg_ds: f64) -> f64 {
        let ds = seg_ds.max(80.0);
        let base_decay = if self.capture_oxbows {
            (width * 1.85).max(ds * 2.75).max(self.decay_min_m)
        } else {
            (ds * 1.95).max(width * 3.0).max(self.decay_min_m)
        };
        let sub_fac = substrate_decay_factor(self.surf, p, base_decay);
        base_decay * if self.capture_oxbows { sub_fac.max(0.92) } else { sub_fac.max(0.65) }
    }

    /// Howard–Knutson migration-rate curvature. The near-bank flow is the vertex's own curvature
    /// plus the upstream curvature weighted by `exp(-arc / decay)`: the linear flow equation of
    /// Ikeda, Parker & Sawai (1981), integrated down the channel as one recursive filter in which
    /// each segment attenuates the upstream sum by its own friction decay length. The bank then
    /// yields to that flow at its own erodibility (bank erosion = E × near-bank excess velocity),
    /// so erodibility scales the vertex's rate and never travels downstream with the flow.
    fn upstream_curvature(&self, prep_lo: usize, f: &mut CurvatureField) {
        let mut k_sum = 0.0;
        let mut w_sum = 0.0;
        for i in prep_lo..f.smooth_k.len() - 1 {
            let keep = (-f.seg_ds[i - 1].max(80.0) / f.decay[i]).exp();
            k_sum = f.smooth_k[i] + keep * k_sum;
            w_sum = 1.0 + keep * w_sum;
            f.r_eff[i] = f.erod[i] * (OMEGA * f.smooth_k[i] + GAMMA * (k_sum / w_sum));
        }
    }
}

impl MeanderStep {
    /// Plans every vertex's displacement from the curvature field of `pts`. Each vertex is planned
    /// from the previous centerline alone, so the vertices are planned in parallel.
    pub(super) fn plan(&mut self, pass: &MeanderPass<'_>, pts: &[Point2D], prof: &ChannelProfile, f: &CurvatureField) {
        let n = pts.len();
        self.prev.clear();
        self.prev.extend_from_slice(pts);
        self.disp.clear();
        self.disp.resize(n, 0.0);
        self.base.clear();
        self.base.extend_from_slice(pts);
        self.blocked.clear();
        self.blocked.resize(n, false);
        // The lowest ground upstream of each vertex: a migrating vertex may not climb above it.
        self.upstream_min.clear();
        self.upstream_min.extend(prof.elevs.iter().scan(f64::INFINITY, |low, &e| {
            let above = *low;
            *low = low.min(e);
            Some(above)
        }));
        self.cell_hints.resize(n, 0);
        let (prev, upstream_min) = (&self.prev, &self.upstream_min);
        let span = 2..n - 2;
        self.disp[span.clone()]
            .par_iter_mut()
            .zip(&mut self.base[span.clone()])
            .zip(&mut self.blocked[span.clone()])
            .zip(&mut self.cell_hints[span])
            .enumerate()
            .with_min_len(16)
            .for_each(|(k, (((disp, base), blocked), hint))| match vertex_move(pass, prev, prof, f, (upstream_min[k + 2], hint), k + 2) {
                Move::Hold => {}
                Move::To(p, d) => (*base, *disp) = (p, d),
                Move::Blocked => *blocked = true,
            });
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

/// Vertex `i`'s move in this step, from the previous centerline `prev`.
fn vertex_move(
    pass: &MeanderPass<'_>,
    prev: &[Point2D],
    prof: &ChannelProfile,
    f: &CurvatureField,
    (upstream_min, cell_hint): (f64, &mut usize),
    i: usize,
) -> Move {
    let n = prev.len();
    let Some(g) = gates(pass, prof, i, n) else { return Move::Hold };
    let disp = raw_displacement(pass, prev, prof, f, &g, i);
    let base_p = biharmonic_base(prev, i, pass.capture_oxbows);
    let cand = pass.surf.offset_m(base_p, -f.normals[i][0] * disp, -f.normals[i][1] * disp);
    if pass.surf.dist_m(prev[i], cand) < 1.0 {
        return Move::Hold;
    }
    let valid = is_valid_migration_pt(
        pass.surf,
        pass.grid,
        cand,
        pass.valley,
        pass.h_source,
        upstream_min,
        g.freedom,
        prof.widths[i],
        pass.belt_mult,
        pass.capture_oxbows,
        i,
        n,
        cell_hint,
    );
    if valid {
        Move::To(base_p, disp)
    } else if disp.abs() >= 3.0 {
        Move::Blocked
    } else {
        Move::Hold
    }
}

/// Floodplain freedom, width gate and end/coastal taper at vertex `i`, or `None` when it is held.
fn gates(pass: &MeanderPass<'_>, prof: &ChannelProfile, i: usize, n: usize) -> Option<Gates> {
    let freedom = floodplain_freedom(prof.slopes[i] * compact_width_scale(pass.surf));
    if freedom < 0.10 {
        return None;
    }
    let width_gate = if pass.capture_oxbows {
        let (w_lo, w_hi) = fine_width_gate_bounds(pass.surf);
        smoothstep(w_lo, w_hi, prof.widths[i])
    } else {
        1.0
    };
    if width_gate <= 1e-4 {
        return None;
    }
    let end_taper_div = ((n as f64) / 6.0).clamp(2.0, 5.0);
    let end_taper =
        ((i.min(n - 1 - i) as f64) / end_taper_div).clamp(0.0, 1.0) * coastal_smoothstep(prof.dist_mouth[i], prof.damp_len);
    if end_taper <= 1e-4 {
        return None;
    }
    Some(Gates { freedom, width_gate, end_taper })
}

/// Signed lateral displacement of vertex `i` (meters): migration rate × step, damped near the
/// terrace-belt edge and capped by CFL.
fn raw_displacement(
    pass: &MeanderPass<'_>,
    prev: &[Point2D],
    prof: &ChannelProfile,
    f: &CurvatureField,
    g: &Gates,
    i: usize,
) -> f64 {
    let ds = f.seg_ds[i].max(80.0);
    let slope_act = if pass.capture_oxbows { g.freedom * g.freedom.sqrt() } else { g.freedom };
    let maturity = maturity_gain(pass, prof, f, g.freedom, i);
    let mut disp = f.r_eff[i] * ds * ds * pass.step_gain * maturity * slope_act * g.width_gate * g.end_taper;
    let cur_dist = pass.valley.station(pass.surf, prev[i]).1;
    let width = prof.widths[i];
    if cur_dist > belt_min_half_width_m(pass.surf, width, g.freedom, pass.belt_mult, pass.capture_oxbows) * 0.80 {
        let belt_hw = belt_half_width_m(pass.surf, prev[i], width, g.freedom, pass.belt_mult, pass.capture_oxbows);
        if cur_dist > belt_hw * 0.80 {
            let damp = 1.0 - smoothstep(belt_hw * 0.80, belt_hw, cur_dist);
            disp *= damp.max(0.05);
        }
    }
    let cfl = ds * if pass.capture_oxbows { 0.36 } else { 0.28 };
    disp.clamp(-cfl, cfl)
}

/// Fine-pass boost for tight bends on flat inland floodplains, so mature bends can pinch off.
fn maturity_gain(pass: &MeanderPass<'_>, prof: &ChannelProfile, f: &CurvatureField, freedom: f64, i: usize) -> f64 {
    if !pass.capture_oxbows {
        return 1.0;
    }
    let ws = compact_width_scale(pass.surf);
    let inland = !pass.is_ocean_mouth || prof.dist_mouth[i] > (prof.damp_len * 2.0).max(16_000.0 * ws);
    if !inland {
        return 0.50;
    }
    let k_mat = smoothstep(0.00022, 0.00085, f.smooth_k[i].abs());
    let flat_w = smoothstep(0.62, 0.90, freedom);
    0.50 + 0.60 * k_mat * flat_w
}

/// Vertex `i` after biharmonic hyperviscosity and a little Laplacian viscosity, the point the
/// migration displacement is applied from.
fn biharmonic_base(prev: &[Point2D], i: usize, fine: bool) -> Point2D {
    let axis = |a: usize| {
        let bh = -(prev[i - 2][a] - 4.0 * prev[i - 1][a] + 6.0 * prev[i][a] - 4.0 * prev[i + 1][a] + prev[i + 2][a]) / 16.0;
        let mid = 0.5 * (prev[i - 1][a] + prev[i + 1][a]) - prev[i][a];
        let (hyper, visc) = if fine { (0.34, 0.05) } else { (0.24, 0.03) };
        prev[i][a] + bh * hyper + mid * visc
    };
    [axis(0), axis(1)]
}
