//! Small vector and scalar helpers shared across the generator.

/// The dot product of two 2-D vectors.
#[inline]
pub fn dot(p: [f64; 2], q: [f64; 2]) -> f64 {
    p[0] * q[0] + p[1] * q[1]
}

/// `acos` of `x` clamped to [-1, 1] (NaN reads as 1).
#[inline]
pub fn clamp_acos(x: f64) -> f64 {
    f64::acos(f64::max(-1.0, f64::min(1.0, x)))
}
