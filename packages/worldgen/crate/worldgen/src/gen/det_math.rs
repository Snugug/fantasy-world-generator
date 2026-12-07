//! Port of packages/generator/src/det-math.ts.
//!
//! Engine-independent elementary functions built only from `+ - * /`, `sqrt`, `abs`, `Math.round`,
//! comparisons and exact bit manipulation of doubles (FreeBSD msun / fdlibm algorithms). Ported as
//! written: every operation in the same order, so the results are the TS doubles bit for bit.

use fmg_js::{round, to_int32};

const PI: f64 = 3.141592653589793;
const PI_LO: f64 = 1.2246467991473532e-16;
const PI_2: f64 = 1.5707963267948966;

// ---------------------------------------------------------------------------------------------
// Exact bit access to doubles.

fn high_word(x: f64) -> i32 {
    (x.to_bits() >> 32) as u32 as i32
}

fn low_word(x: f64) -> i32 {
    x.to_bits() as u32 as i32
}

fn from_words(hi: i32, lo: i32) -> f64 {
    f64::from_bits(((hi as u32 as u64) << 32) | (lo as u32 as u64))
}

/// 2^k for an integer -1022 <= k <= 1023, exactly.
fn pow2(k: f64) -> f64 {
    from_words(to_int32(k + 1023.0).wrapping_shl(20), 0)
}

/// x * 2^k for an integer k, exactly (as long as the result is representable).
fn scale_by_pow2(x: f64, k: f64) -> f64 {
    if k > 1023.0 {
        return x * pow2(1023.0) * pow2(k - 1023.0);
    }
    if k < -1022.0 {
        return x * pow2(-1022.0) * pow2(k + 1022.0);
    }
    x * pow2(k)
}

// ---------------------------------------------------------------------------------------------
// sin / cos

const INV_PIO2: f64 = 6.36619772367581382433e-1;
const PIO2_1: f64 = 1.57079632673412561417;
const PIO2_2: f64 = 6.07710050630396597660e-11;
const PIO2_2T: f64 = 2.02226624879595063154e-21;

const S1: f64 = -1.66666666666666324348e-1;
const S2: f64 = 8.33333333332248946124e-3;
const S3: f64 = -1.98412698298579493134e-4;
const S4: f64 = 2.75573137070700676789e-6;
const S5: f64 = -2.50507602534068634195e-8;
const S6: f64 = 1.58969099521155010221e-10;

const C1: f64 = 4.16666666666666019037e-2;
const C2: f64 = -1.38888888888741095749e-3;
const C3: f64 = 2.48015872894767294178e-5;
const C4: f64 = -2.75573143513906633035e-7;
const C5: f64 = 2.08757232129817482790e-9;
const C6: f64 = -1.13596475577881948265e-11;

/// sin on [-pi/4, pi/4].
fn kernel_sin(x: f64) -> f64 {
    let z = x * x;
    let v = z * x;
    let r = S2 + z * (S3 + z * (S4 + z * (S5 + z * S6)));
    x + v * (S1 + z * r)
}

/// cos on [-pi/4, pi/4].
fn kernel_cos(x: f64) -> f64 {
    let z = x * x;
    let r = z * (C1 + z * (C2 + z * (C3 + z * (C4 + z * (C5 + z * C6)))));
    let hz = 0.5 * z;
    let w = 1.0 - hz;
    w + (1.0 - w - hz + z * r)
}

/// `reduce`: returns `(r, quadrant)` with x = r + n * pi/2 and quadrant = n mod 4 (the TS keeps the
/// quadrant in a module variable).
fn reduce(x: f64) -> (f64, u32) {
    if x.abs() <= 0.7853981633974483 {
        return (x, 0);
    }
    let n = round(x * INV_PIO2);
    let r = x - n * PIO2_1 - n * PIO2_2 - n * PIO2_2T;
    let q = ((n % 4.0) + 4.0) % 4.0;
    (r, q as u32)
}

/// `detSin`.
pub fn det_sin(x: f64) -> f64 {
    if !x.is_finite() {
        return f64::NAN;
    }
    if x.abs() < 7.450580596923828e-9 {
        return x;
    }
    let (r, q) = reduce(x);
    match q {
        0 => kernel_sin(r),
        1 => kernel_cos(r),
        2 => -kernel_sin(r),
        _ => -kernel_cos(r),
    }
}

/// `detCos`.
pub fn det_cos(x: f64) -> f64 {
    if !x.is_finite() {
        return f64::NAN;
    }
    let (r, q) = reduce(x);
    match q {
        0 => kernel_cos(r),
        1 => -kernel_sin(r),
        2 => -kernel_cos(r),
        _ => kernel_sin(r),
    }
}

// ---------------------------------------------------------------------------------------------
// atan / atan2 / asin / acos

const ATAN_HI: [f64; 4] = [
    4.63647609000806093515e-1,
    7.85398163397448278999e-1,
    9.82793723247329054082e-1,
    1.57079632679489655800,
];
const ATAN_LO: [f64; 4] = [
    2.26987774529616870924e-17,
    3.06161699786838301793e-17,
    1.39033110312309984516e-17,
    6.12323399573676603587e-17,
];
const AT0: f64 = 3.33333333333329318027e-1;
const AT1: f64 = -1.99999999998764832476e-1;
const AT2: f64 = 1.42857142725034663711e-1;
const AT3: f64 = -1.11111104054623557880e-1;
const AT4: f64 = 9.09088713343650656196e-2;
const AT5: f64 = -7.69187620504482999495e-2;
const AT6: f64 = 6.66107313738753120669e-2;
const AT7: f64 = -5.83357013379057348645e-2;
const AT8: f64 = 4.97687799461593236017e-2;
const AT9: f64 = -3.65315727442169155270e-2;
const AT10: f64 = 1.62858201153657823623e-2;

/// `detAtan`.
pub fn det_atan(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    let negative = x < 0.0;
    let mut a = x.abs();
    if a >= 7.378697629483821e19 {
        return if negative { -(ATAN_HI[3] + ATAN_LO[3]) } else { ATAN_HI[3] + ATAN_LO[3] };
    }
    let id: i32;
    if a < 0.4375 {
        if a < 3.725290298461914e-9 {
            return x;
        }
        id = -1;
    } else if a < 1.1875 {
        if a < 0.6875 {
            id = 0;
            a = (2.0 * a - 1.0) / (2.0 + a);
        } else {
            id = 1;
            a = (a - 1.0) / (a + 1.0);
        }
    } else if a < 2.4375 {
        id = 2;
        a = (a - 1.5) / (1.0 + 1.5 * a);
    } else {
        id = 3;
        a = -1.0 / a;
    }
    let z = a * a;
    let w = z * z;
    let s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
    let s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
    if id < 0 {
        let r = a - a * (s1 + s2);
        return if negative { -r } else { r };
    }
    let id = id as usize;
    let r = ATAN_HI[id] - (a * (s1 + s2) - ATAN_LO[id] - a);
    if negative {
        -r
    } else {
        r
    }
}

/// True for -0 and every negative number.
fn sign_bit(x: f64) -> bool {
    x < 0.0 || (x == 0.0 && 1.0 / x < 0.0)
}

/// `detAtan2`.
pub fn det_atan2(y: f64, x: f64) -> f64 {
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    let y_neg = sign_bit(y);
    if y == 0.0 {
        if !sign_bit(x) {
            return y;
        }
        return if y_neg { -PI } else { PI };
    }
    if x == 0.0 {
        return if y_neg { -PI_2 } else { PI_2 };
    }
    if x == f64::INFINITY {
        if y.abs() == f64::INFINITY {
            return if y_neg { -PI / 4.0 } else { PI / 4.0 };
        }
        return if y_neg { -0.0 } else { 0.0 };
    }
    if x == f64::NEG_INFINITY {
        if y.abs() == f64::INFINITY {
            return if y_neg { (-3.0 * PI) / 4.0 } else { (3.0 * PI) / 4.0 };
        }
        return if y_neg { -PI } else { PI };
    }
    if y.abs() == f64::INFINITY {
        return if y_neg { -PI_2 } else { PI_2 };
    }

    let ratio = (y / x).abs();
    let z = if ratio == f64::INFINITY || ratio > 1.152921504606847e18 {
        PI_2 + 0.5 * PI_LO
    } else if x < 0.0 && ratio < 8.673617379884035e-19 {
        0.0
    } else {
        det_atan(ratio)
    };
    if x > 0.0 {
        return if y_neg { -z } else { z };
    }
    let r = PI - (z - PI_LO);
    if y_neg {
        -r
    } else {
        r
    }
}

/// `detAsin`.
pub fn det_asin(x: f64) -> f64 {
    if x.is_nan() || x > 1.0 || x < -1.0 {
        return f64::NAN;
    }
    if x == 1.0 {
        return PI_2;
    }
    if x == -1.0 {
        return -PI_2;
    }
    if x.abs() < 3.725290298461914e-9 {
        return x;
    }
    det_atan2(x, ((1.0 - x) * (1.0 + x)).sqrt())
}

/// `detAcos`.
pub fn det_acos(x: f64) -> f64 {
    if x.is_nan() || x > 1.0 || x < -1.0 {
        return f64::NAN;
    }
    if x == 1.0 {
        return 0.0;
    }
    if x == -1.0 {
        return PI;
    }
    det_atan2(((1.0 - x) * (1.0 + x)).sqrt(), x)
}

// ---------------------------------------------------------------------------------------------
// exp / log / log1p

const LN2_HI: f64 = 6.93147180369123816490e-1;
const LN2_LO: f64 = 1.90821492927058770002e-10;
const INV_LN2: f64 = 1.44269504088896338700;

const P1: f64 = 1.66666666666666019037e-1;
const P2: f64 = -2.77777777770155933842e-3;
const P3: f64 = 6.61375632143793436117e-5;
const P4: f64 = -1.65339022054652515390e-6;
const P5: f64 = 4.13813679705723846039e-8;

/// `detExp`.
pub fn det_exp(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if x > 709.782712893384 {
        return f64::INFINITY;
    }
    if x < -745.1332191019412 {
        return 0.0;
    }
    if x.abs() < 3.725290298461914e-9 {
        return 1.0 + x;
    }
    let k = round(x * INV_LN2);
    let hi = x - k * LN2_HI;
    let lo = k * LN2_LO;
    let r = hi - lo;
    let t = r * r;
    let c = r - t * (P1 + t * (P2 + t * (P3 + t * (P4 + t * P5))));
    let y = 1.0 - (lo - (r * c) / (2.0 - c) - hi);
    scale_by_pow2(y, k)
}

const LG1: f64 = 6.666666666666735130e-1;
const LG2: f64 = 3.999999999940941908e-1;
const LG3: f64 = 2.857142874366239149e-1;
const LG4: f64 = 2.222219843214978396e-1;
const LG5: f64 = 1.818357216161805012e-1;
const LG6: f64 = 1.531383769920937332e-1;
const LG7: f64 = 1.479819860511658591e-1;
const TWO54: f64 = 18014398509481984.0;

/// `detLog`.
pub fn det_log(mut x: f64) -> f64 {
    if x.is_nan() || x < 0.0 {
        return f64::NAN;
    }
    if x == 0.0 {
        return f64::NEG_INFINITY;
    }
    if x == f64::INFINITY {
        return f64::INFINITY;
    }
    let mut k: i32 = 0;
    if x < 2.2250738585072014e-308 {
        x *= TWO54;
        k -= 54;
    }
    let mut hx = high_word(x);
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let i = hx.wrapping_add(0x95f64) & 0x10_0000;
    let lo = low_word(x);
    let m = from_words(hx | (i ^ 0x3ff0_0000), lo);
    k += i >> 20;
    let f = m - 1.0;
    let s = f / (2.0 + f);
    let z = s * s;
    let w = z * z;
    let t1 = w * (LG2 + w * (LG4 + w * LG6));
    let t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
    let r = t2 + t1;
    let hfsq = 0.5 * f * f;
    let k = k as f64;
    k * LN2_HI - (hfsq - (s * (hfsq + r) + k * LN2_LO) - f)
}

/// `detLog1p`.
pub fn det_log1p(x: f64) -> f64 {
    if x.is_nan() || x < -1.0 {
        return f64::NAN;
    }
    if x == -1.0 {
        return f64::NEG_INFINITY;
    }
    if x == f64::INFINITY {
        return f64::INFINITY;
    }
    let u = 1.0 + x;
    if u == 1.0 {
        return x;
    }
    (det_log(u) * x) / (u - 1.0)
}

/// `detSinh`.
pub fn det_sinh(x: f64) -> f64 {
    if x.abs() < 1e-5 {
        return x + (x * x * x) / 6.0;
    }
    0.5 * (det_exp(x) - det_exp(-x))
}

/// `detPow`.
pub fn det_pow(base: f64, exp: f64) -> f64 {
    if exp == 0.0 {
        return 1.0;
    }
    if base <= 0.0 {
        return 0.0;
    }
    if exp == 1.0 {
        return base;
    }
    det_exp(exp * det_log(base))
}
