//! The open-loop course of a delta distributary: the fan peel that swings an arm out into its own
//! sector, and the long-correlation curvature drift that keeps it from running straight.

use super::terrain_surface::HydroSurface;
use crate::gen::spline::Point2D;

/// Peel flanking arms outward into their own angular sector around wide alluvial delta islands.
pub(super) struct FanPeel {
    eff_len: f64,
    seek_shore: bool,
    sweep_sign: f64,
    u_mid: f64,
    calm: f64,
    sweep_amp: f64,
    peel_span: f64,
    sweep_len: f64,
    base_ou_w: f64,
}

impl FanPeel {
    /// The peel of an arm `eff_len` metres long whose target lies `peel_diff` radians off its
    /// starting heading.
    pub(super) fn new(eff_len: f64, seek_shore: bool, calm_factor: f64, peel_diff: f64, salt: f64) -> Self {
        let sweep_sign = if peel_diff.abs() > 0.05 {
            peel_diff.signum()
        } else if ((salt * 13.7).floor() as i64) % 2 == 0 {
            1.0
        } else {
            -1.0
        };
        let s1 = (salt * 0.371).fract().abs();
        let s2 = (salt * 0.713).fract().abs();
        let u_mid = 0.42 + 0.18 * s1;
        let calm = calm_factor.clamp(0.80, 1.0);
        let sweep_amp = (if seek_shore { 0.80 + 0.14 * s2 } else { 0.78 + 0.12 * s2 }) * calm;
        // Cap the initial fan-peel arc span at realistic alluvial-lobe scale (`<= 16 km`) so ultra-long
        // `25..45 km` arms never drift 10+ km sideways into valley walls; beyond `peel_span`, calibrated
        // aperiodic 2D spatial fBm + OU curvature takes over seamlessly at `9..15 km` macro scale!
        let peel_span = eff_len.clamp(4_500.0, 16_000.0);
        let sweep_len = peel_span * (if seek_shore { 1.08 } else { 1.04 });
        let base_ou_w = ((eff_len - 5_000.0) / 12_000.0).clamp(0.18, 0.44) * calm;
        FanPeel { eff_len, seek_shore, sweep_sign, u_mid, calm, sweep_amp, peel_span, sweep_len, base_ou_w }
    }

    /// The heading offset (radians, within `±0.90`) at step `s`, `arc_m` metres along the arm: the
    /// peel's bow plus the curvature drift `ou_drift`, both eased in over the first steps.
    pub(super) fn meander_offset(&self, s: usize, arc_m: f64, ou_drift: f64) -> f64 {
        let (u_mid, sweep_len) = (self.u_mid, self.sweep_len);
        let m_dep = (((s as f64) - 0.5) / 3.0).clamp(0.0, 1.0);
        let m_curve = m_dep * m_dep * (3.0 - 2.0 * m_dep);

        let u_arc = (arc_m / sweep_len).clamp(0.0, 1.0);
        let centered = if u_arc <= u_mid {
            (u_mid - u_arc) / u_mid.max(0.1)
        } else {
            -((u_arc - u_mid) / (1.0 - u_mid).max(0.1))
        };
        // Smooth broad-shouldered alluvial arc profile (`powf(0.65)` raises RMS curvature without
        // adding a single extra inflection point!).
        let bow = centered.signum() * centered.abs().powf(0.65);
        let over_fade = (1.0 - ((arc_m - sweep_len).max(0.0) / (self.peel_span * 0.40).max(2000.0))).clamp(0.0, 1.0);
        let end_calm = if !self.seek_shore {
            let t_end = (((arc_m / self.eff_len) - 0.78) / 0.22).clamp(0.0, 1.0);
            1.0 - 0.18 * (t_end * t_end * (3.0 - 2.0 * t_end))
        } else {
            1.0
        };

        let ou_w = self.base_ou_w * over_fade + (0.92 * self.calm) * (1.0 - over_fade);
        let sweep_off = self.sweep_sign * self.sweep_amp * bow * over_fade * m_curve * end_calm;
        (sweep_off + ou_drift * ou_w * m_curve * end_calm).clamp(-0.90, 0.90)
    }
}

/// Macro/meso aperiodic 2D spatial fBm scales (`7.0..16.0 km`) + Ornstein-Uhlenbeck curvature
/// correlation length (`4.2..8.2 km`) so distributaries carve broad irregular alluvial sweeps,
/// NEVER short-wavelength periodic corrugated sine waves!
pub(super) struct OuDrift {
    macro_scale: f64,
    meso_scale: f64,
    ou_decay: f64,
    ou_gain: f64,
    salt: f64,
    ou_drift: f64,
}

impl OuDrift {
    /// The drift of an arm `eff_len` metres long walked in `step_m` steps.
    pub(super) fn new(eff_len: f64, step_m: f64, salt: f64) -> Self {
        let macro_scale = (eff_len * 0.78).clamp(7_000.0, 16_000.0);
        let meso_scale = (macro_scale * 0.56).clamp(4_400.0, 9_000.0);
        let ou_corr_m = (eff_len * 0.40).clamp(4_200.0, 8_200.0);
        let ou_decay = (-step_m / ou_corr_m).exp();
        let ou_gain = 1.0 - ou_decay;
        OuDrift { macro_scale, meso_scale, ou_decay, ou_gain, salt, ou_drift: 0.0_f64 }
    }

    /// Calibrated aperiodic 2D spatial fBm forcing (`Noise2D::fbm` RMS ~ 0.26 -> *2.4)
    /// integrated through the long-correlation Ornstein-Uhlenbeck curvature filter.
    pub(super) fn advance(&mut self, surf: &HydroSurface<'_>, cur: Point2D) -> f64 {
        let fbm_macro = surf.bank_roughness(cur[0], cur[1], self.macro_scale, self.salt);
        let fbm_meso = surf.bank_roughness(cur[0], cur[1], self.meso_scale, self.salt + 17.3);
        let fbm_norm = ((0.75 * fbm_macro + 0.25 * fbm_meso) * 2.4).clamp(-1.0, 1.0);
        self.ou_drift = self.ou_drift * self.ou_decay + (fbm_norm * 0.70) * self.ou_gain;
        self.ou_drift
    }
}
