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
