//! Per-vertex migration gates, signed lateral displacement, maturity boost, and biharmonic
//! regularization base point for explicit Howard–Knutson meandering (`meander_step.rs`).

use super::meander_confinement::{
    belt_half_width_m, belt_min_half_width_m, compact_width_scale, fine_width_gate_bounds,
};
use super::meander_evolution::MeanderPass;
use super::meander_resample::{coastal_smoothstep, floodplain_freedom, smoothstep};
use super::meander_step::{ChannelProfile, CurvatureField};
use crate::gen::spline::Point2D;

/// The vertex-local factors that scale a migration step.
pub(super) struct Gates {
    pub freedom: f64,
    pub width_gate: f64,
    pub end_taper: f64,
}

/// Floodplain freedom, width gate and end/coastal taper at vertex `i`, or `None` when it is held.
pub(super) fn gates(pass: &MeanderPass<'_>, prof: &ChannelProfile, i: usize, n: usize) -> Option<Gates> {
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
pub(super) fn raw_displacement(
    pass: &MeanderPass<'_>,
    prev: &[Point2D],
    prof: &ChannelProfile,
    f: &CurvatureField,
    g: &Gates,
    cur_dist: f64,
    i: usize,
) -> f64 {
    let ds = f.seg_ds[i].max(80.0);
    let slope_act = if pass.capture_oxbows { g.freedom * g.freedom.sqrt() } else { g.freedom };
    let maturity = maturity_gain(pass, prof, f, g.freedom, i);
    let mut disp = f.r_eff[i] * ds * ds * pass.step_gain * maturity * slope_act * g.width_gate * g.end_taper;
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
pub(super) fn biharmonic_base(prev: &[Point2D], i: usize, fine: bool) -> Point2D {
    let axis = |a: usize| {
        let bh = -(prev[i - 2][a] - 4.0 * prev[i - 1][a] + 6.0 * prev[i][a] - 4.0 * prev[i + 1][a] + prev[i + 2][a]) / 16.0;
        let mid = 0.5 * (prev[i - 1][a] + prev[i + 1][a]) - prev[i][a];
        let (hyper, visc) = if fine { (0.34, 0.05) } else { (0.24, 0.03) };
        prev[i][a] + bh * hyper + mid * visc
    };
    [axis(0), axis(1)]
}
