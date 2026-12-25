//! The two numeric conventions the atlas bytes depend on, defined the way ECMAScript defines
//! them so every platform (WASM and native alike) produces the same texels.

/// Rounds to the nearest integer, halves toward +infinity (`2.5 -> 3`, `-2.5 -> -2`).
pub(super) fn round_half_up(x: f64) -> f64 {
    let floor = x.floor();
    if x - floor >= 0.5 {
        floor + 1.0
    } else {
        floor
    }
}

/// `x` rounded half-up and saturated to a texel byte.
pub(super) fn texel(x: f64) -> u8 {
    round_half_up(x).clamp(0.0, 255.0) as u8
}

/// Length of `(x, y)`: both scaled by the larger magnitude, their squares added with a
/// compensated (Kahan) sum. Differs from libm `hypot` in the last bit for some inputs.
pub(super) fn hypot(x: f64, y: f64) -> f64 {
    let (x, y) = (x.abs(), y.abs());
    let max = x.max(y);
    if max == 0.0 || max.is_infinite() {
        return max;
    }
    let (mut sum, mut compensation) = (0.0_f64, 0.0_f64);
    for v in [x, y] {
        let n = v / max;
        let summand = n * n - compensation;
        let preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    sum.sqrt() * max
}
