//! JS numeric conversions and the `Math` functions that are exact IEEE operations.
//!
//! The transcendental `Math` functions (sin, pow, hypot, ...) live in [`crate::math`].

/// ECMAScript ToInt32: what `x | 0`, `x >> 0`, `~~x` and an `Int32Array` store do to a number.
#[inline]
pub fn to_int32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    // Fast path: already in range (the common case for integer-valued numbers).
    if x >= -2147483648.0 && x <= 2147483647.0 {
        return x as i32; // `as` truncates toward zero, which is what ToInt32 does in range
    }
    let m = x.trunc().rem_euclid(4294967296.0);
    m as u32 as i32
}

/// ECMAScript ToUint32: what `x >>> 0` and a `Uint32Array` store do to a number.
#[inline]
pub fn to_uint32(x: f64) -> u32 {
    to_int32(x) as u32
}

/// ToUint16 (a `Uint16Array` store).
#[inline]
pub fn to_uint16(x: f64) -> u16 {
    to_int32(x) as u16
}

/// ToInt16 (an `Int16Array` store).
#[inline]
pub fn to_int16(x: f64) -> i16 {
    to_int32(x) as i16
}

/// ToUint8 (a `Uint8Array` store; *not* `Uint8ClampedArray`).
#[inline]
pub fn to_uint8(x: f64) -> u8 {
    to_int32(x) as u8
}

/// ToInt8 (an `Int8Array` store).
#[inline]
pub fn to_int8(x: f64) -> i8 {
    to_int32(x) as i8
}

/// ToUint8Clamp (a `Uint8ClampedArray` store): clamp to 0..=255, round half to even, NaN → 0.
#[inline]
pub fn to_uint8_clamp(x: f64) -> u8 {
    if x.is_nan() || x <= 0.0 {
        return 0;
    }
    if x >= 255.0 {
        return 255;
    }
    let f = x.floor();
    let d = x - f;
    let r = if d > 0.5 || (d == 0.5 && (f as u32) % 2 == 1) { f + 1.0 } else { f };
    r as u8
}

/// `Math.fround(x)`, and what a `Float32Array` store does. Rounds to nearest-even, as `fround` does.
#[inline]
pub fn fround(x: f64) -> f64 {
    x as f32 as f64
}

/// `Math.imul(a, b)`.
#[inline]
pub fn imul(a: f64, b: f64) -> i32 {
    to_int32(a).wrapping_mul(to_int32(b))
}

/// `Math.round(x)`: halves round toward +Infinity; keeps -0 for -0.5 <= x < 0 (V8's algorithm).
#[inline]
pub fn round(x: f64) -> f64 {
    let r = x.ceil();
    if r - 0.5 > x {
        r - 1.0
    } else {
        r
    }
}

/// `Math.max(a, b)`: NaN if either is NaN; +0 is larger than -0.
#[inline]
pub fn max(a: f64, b: f64) -> f64 {
    if a > b {
        a
    } else if b > a {
        b
    } else if a == b {
        // Equal: only the signs of zero can differ.
        if a == 0.0 && a.is_sign_negative() {
            b
        } else {
            a
        }
    } else {
        f64::NAN
    }
}

/// `Math.min(a, b)`: NaN if either is NaN; -0 is smaller than +0.
#[inline]
pub fn min(a: f64, b: f64) -> f64 {
    if a < b {
        a
    } else if b < a {
        b
    } else if a == b {
        if a == 0.0 && a.is_sign_positive() {
            b
        } else {
            a
        }
    } else {
        f64::NAN
    }
}

/// `Math.max(...xs)`; `-Infinity` for no arguments.
#[inline]
pub fn max_n(xs: &[f64]) -> f64 {
    xs.iter().fold(f64::NEG_INFINITY, |m, &x| max(m, x))
}

/// `Math.min(...xs)`; `Infinity` for no arguments.
#[inline]
pub fn min_n(xs: &[f64]) -> f64 {
    xs.iter().fold(f64::INFINITY, |m, &x| min(m, x))
}

/// `Math.sign(x)`.
#[inline]
pub fn sign(x: f64) -> f64 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        x // ±0 or NaN
    }
}

/// `Math.trunc(x)` (keeps -0).
#[inline]
pub fn trunc(x: f64) -> f64 {
    x.trunc()
}

/// JS truthiness of a number (`if (x)`, `x || y`, `x && y`, `!x`): false for 0, -0 and NaN.
#[inline]
pub fn truthy(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}

/// JS `a % b` on numbers (same as C fmod / Rust `%` on f64; kept for readability of ports).
#[inline]
pub fn rem(a: f64, b: f64) -> f64 {
    a % b
}

/// `Number.isInteger(x)`.
#[inline]
pub fn is_integer(x: f64) -> bool {
    x.is_finite() && x.trunc() == x
}

/// `Number.EPSILON`.
pub const EPSILON: f64 = f64::EPSILON;
/// `Number.MAX_SAFE_INTEGER`.
pub const MAX_SAFE_INTEGER: f64 = 9007199254740991.0;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_matches_js() {
        assert_eq!(round(2.5), 3.0);
        assert_eq!(round(-2.5), -2.0);
        assert!(round(-0.4).is_sign_negative() && round(-0.4) == 0.0);
        assert!(round(-0.5).is_sign_negative());
        assert!(round(0.4).is_sign_positive());
        assert_eq!(round(0.49999999999999994), 0.0);
        assert_eq!(round(4503599627370495.5), 4503599627370496.0);
    }

    #[test]
    fn minmax_zero_signs_and_nan() {
        assert!(max(-0.0, 0.0).is_sign_positive());
        assert!(max(0.0, -0.0).is_sign_positive());
        assert!(min(0.0, -0.0).is_sign_negative());
        assert!(min(-0.0, 0.0).is_sign_negative());
        assert!(max(1.0, f64::NAN).is_nan());
        assert!(min(f64::NAN, 1.0).is_nan());
        assert_eq!(max_n(&[]), f64::NEG_INFINITY);
    }

    #[test]
    fn int_conversions() {
        assert_eq!(to_int32(4294967296.0 + 5.0), 5);
        assert_eq!(to_int32(2147483648.0), -2147483648);
        assert_eq!(to_int32(-1.9), -1);
        assert_eq!(to_uint32(-1.0), 4294967295);
        assert_eq!(to_uint8(256.0 + 3.7), 3);
        assert_eq!(to_uint16(-1.0), 65535);
        assert_eq!(to_uint8_clamp(2.5), 2);
        assert_eq!(to_uint8_clamp(3.5), 4);
        assert_eq!(imul(0x85ebca6bu32 as f64, 3.0), 0x85ebca6bu32.wrapping_mul(3) as i32);
    }
}
