//! Turnout and crossover diverging curve math: preserves the station footprint/throat envelope
//! (`diverge_length`) while shaping the visible turnout with a realistic tapered switch-blade
//! entry angle (~2.0 deg for 1:8), circular closure curve, and straight 1:N frog diagonal.

/// Envelope switch radius used by `diverge_length` to keep station footprints/throats invariant (E: 2·N²).
fn envelope_switch_radius(n: f64) -> f64 {
    2.0 * n * n
}

/// Real-world closure radius of a 1 in N turnout with tapered switch-blade entry (E: 1.25·N²).
fn switch_radius(n: f64) -> f64 {
    1.25 * n * n
}

/// Entry slope of the tapered switch blade at the toe of a 1 in N turnout (~2.0° for 1:8).
#[inline]
fn switch_entry_slope(n: f64) -> f64 {
    1.0 / (3.5 * n)
}

/// Envelope length of a diverging path that moves `delta` across with slope ≤ 1/N.
pub fn diverge_length(delta: f64, n: f64) -> f64 {
    let r = envelope_switch_radius(n);
    let d = delta.abs();
    if d < 1e-6 {
        return 0.0;
    }
    if d >= r / (n * n) {
        return n * d + r / n;
    }
    2.0 * r * (d / r).sqrt()
}

/// Active switch lead length (toe-to-toe) for real-world switch-blade entry + closure curve + straight 1:N frog diagonal.
fn active_turnout_length(d: f64, n: f64) -> f64 {
    let r = switch_radius(n);
    let s0 = switch_entry_slope(n);
    let s_max = 1.0 / n;
    let ds = s_max - s0;
    let ramp = r * ds;
    let y_ramp = s0 * ramp + 0.5 * ds * ramp;
    if d >= 2.0 * y_ramp {
        return 2.0 * ramp + (d - 2.0 * y_ramp) * n;
    }
    2.0 * r * (-s0 + (s0 * s0 + d / r).sqrt())
}

/// Lateral offset (unsigned) x metres from the start of the diverging path, centering the crisp
/// real-world 1:N switch inside the `diverge_length` envelope so rails never hug sub-gauge for 16 m.
pub fn diverge_offset(x: f64, delta: f64, n: f64) -> f64 {
    let d = delta.abs();
    let total = diverge_length(d, n);
    if d < 1e-6 || x <= 0.0 {
        return 0.0;
    }
    if x >= total {
        return d;
    }
    let active = active_turnout_length(d, n).min(total);
    let slack = 0.5 * (total - active);
    if x <= slack {
        return 0.0;
    }
    if x >= total - slack {
        return d;
    }
    let u = x - slack;
    let r = switch_radius(n);
    let s0 = switch_entry_slope(n);
    let s_max = 1.0 / n;
    let ds = s_max - s0;
    let ramp = r * ds;
    let y_ramp = s0 * ramp + 0.5 * ds * ramp;
    if d >= 2.0 * y_ramp {
        if u <= ramp {
            return s0 * u + (u * u) / (2.0 * r);
        }
        if u <= active - ramp {
            return y_ramp + (u - ramp) * s_max;
        }
        let e = active - u;
        return d - (s0 * e + (e * e) / (2.0 * r));
    }
    let half = active * 0.5;
    if u <= half {
        return s0 * u + (u * u) / (2.0 * r);
    }
    let e = active - u;
    d - (s0 * e + (e * e) / (2.0 * r))
}

/// Station-coordinate points of a diverging path from (s0, y0), moving `dir_s` along s, ending at y0 + delta.
pub fn diverge_pts(s0: f64, y0: f64, dir_s: f64, delta: f64, n: f64) -> Vec<[f64; 2]> {
    let total = diverge_length(delta, n);
    let mut out: Vec<[f64; 2]> = Vec::new();
    if total <= 0.0 {
        return vec![[s0, y0]];
    }
    let steps = fmg_js::max(4.0, (total / 3.0).ceil());
    let sign = if delta >= 0.0 { 1.0 } else { -1.0 };
    let mut i = 0.0;
    while i <= steps {
        let x = (total * i) / steps;
        out.push([s0 + dir_s * x, y0 + sign * diverge_offset(x, delta, n)]);
        i += 1.0;
    }
    out
}

/// Turnout toes (distance out from the station zone edge) for a ladder of diverging tracks.
pub fn ladder_toes(deltas: &[f64], n: f64, gap: f64, start: f64) -> Vec<f64> {
    let mut toes: Vec<f64> = Vec::with_capacity(deltas.len());
    let mut prev = start - gap;
    for &d in deltas {
        let toe = fmg_js::max(diverge_length(d, n), prev + gap);
        toes.push(toe);
        prev = toe;
    }
    toes
}

#[cfg(test)]
mod tests {
    use super::{diverge_length, diverge_offset};

    #[test]
    fn preserves_envelope_length_with_crisp_turnout_frog_diagonal() {
        let total = diverge_length(3.4, 8.0);
        assert!((total - 43.2).abs() < 1e-6);
        assert_eq!(diverge_offset(0.0, 3.4, 8.0), 0.0);
        assert!((diverge_offset(total * 0.5, 3.4, 8.0) - 1.7).abs() < 1e-6);
        assert_eq!(diverge_offset(total, 3.4, 8.0), 3.4);
        // Mid-section runs straight at 1:8 slope through both frogs
        let y_a = diverge_offset(total * 0.5 - 3.0, 3.4, 8.0);
        let y_b = diverge_offset(total * 0.5 + 3.0, 3.4, 8.0);
        assert!(((y_b - y_a) / 6.0 - 0.125).abs() < 1e-6);
    }
}
