//! Small vector and scalar helpers shared across the generator.

/// The dot product of two 2-D vectors.
#[inline]
pub fn dot(p: [f64; 2], q: [f64; 2]) -> f64 {
    p[0] * q[0] + p[1] * q[1]
}

/// `a` against `b` in ascending order, with equal or NaN as `Equal` (the sign of `a - b`).
#[inline]
pub fn cmp_f64(a: f64, b: f64) -> std::cmp::Ordering {
    a.partial_cmp(&b).unwrap_or(std::cmp::Ordering::Equal)
}

/// `x` held within `[lo, hi]` as `max(lo, min(hi, x))`: a NaN `x` reads as `hi`.
///
/// Not `f64::clamp`, which passes a NaN through and keeps the sign of a zero `x` at a zero
/// bound; callers that cannot rule either out use this to keep the result they have always had.
#[inline]
pub fn clamp_nan_hi(x: f64, lo: f64, hi: f64) -> f64 {
    f64::max(lo, f64::min(hi, x))
}

/// `x` held within `[lo, hi]` as `min(hi, max(lo, x))`: a NaN `x` reads as `lo`.
///
/// Not `f64::clamp`, for the reasons given on [`clamp_nan_hi`].
#[inline]
pub fn clamp_nan_lo(x: f64, lo: f64, hi: f64) -> f64 {
    f64::min(hi, f64::max(lo, x))
}

/// `x` held within `[lo, hi]` by comparison: a NaN `x` stays NaN, and an `x` equal to a bound
/// reads as that bound exactly as written (so `-0.0` against a `0.0` bound reads as `0.0`,
/// where `f64::clamp` would keep `-0.0`).
#[inline]
pub fn clamp_keep_nan(x: f64, lo: f64, hi: f64) -> f64 {
    if x <= lo {
        lo
    } else if x >= hi {
        hi
    } else {
        x
    }
}

/// `acos` of `x` clamped to [-1, 1] (NaN reads as 1).
#[inline]
pub fn clamp_acos(x: f64) -> f64 {
    f64::acos(clamp_nan_hi(x, -1.0, 1.0))
}

/// `(dx, dy)` scaled to unit length (by `sqrt(dx² + dy²)`), or `[1, 0]` when it has no length.
#[inline]
pub fn unit_or_x_axis(dx: f64, dy: f64) -> [f64; 2] {
    let len = (dx * dx + dy * dy).sqrt();
    if len > 0.0 { [dx / len, dy / len] } else { [1.0, 0.0] }
}

/// Length of `(x, y)`: `sqrt(x² + y²)`.
///
/// Not `f64::hypot`: on WebAssembly that goes to a library routine built on fused multiply-add,
/// which WebAssembly lacks and emulates in software (tens of times slower). Its guard against
/// overflow and underflow is for magnitudes near 1e±154, which map coordinates never reach.
#[inline]
pub fn len2(x: f64, y: f64) -> f64 {
    (x * x + y * y).sqrt()
}
