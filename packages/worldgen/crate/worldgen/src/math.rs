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

/// `acos` of `x` clamped to [-1, 1] (NaN reads as 1).
#[inline]
pub fn clamp_acos(x: f64) -> f64 {
    f64::acos(f64::max(-1.0, f64::min(1.0, x)))
}

/// `(dx, dy)` scaled to unit length (by `sqrt(dx² + dy²)`), or `[1, 0]` when it has no length.
#[inline]
pub fn unit_or_x_axis(dx: f64, dy: f64) -> [f64; 2] {
    let len = (dx * dx + dy * dy).sqrt();
    if len > 0.0 { [dx / len, dy / len] } else { [1.0, 0.0] }
}
