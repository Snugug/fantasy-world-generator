//! PLACEHOLDER — replaced by the exact V8 14.6 port (glibc sin/cos, fdlibm, glibc FMA pow).
//! Signatures are final; bodies here are NOT bit-exact and must not be relied on.

pub fn sin(x: f64) -> f64 { x.sin() }
pub fn cos(x: f64) -> f64 { x.cos() }
pub fn tan(x: f64) -> f64 { x.tan() }
pub fn asin(x: f64) -> f64 { x.asin() }
pub fn acos(x: f64) -> f64 { x.acos() }
pub fn atan(x: f64) -> f64 { x.atan() }
pub fn atan2(y: f64, x: f64) -> f64 { y.atan2(x) }
pub fn exp(x: f64) -> f64 { x.exp() }
pub fn expm1(x: f64) -> f64 { x.exp_m1() }
pub fn log(x: f64) -> f64 { x.ln() }
pub fn log1p(x: f64) -> f64 { x.ln_1p() }
pub fn log2(x: f64) -> f64 { x.log2() }
pub fn log10(x: f64) -> f64 { x.log10() }
pub fn cbrt(x: f64) -> f64 { x.cbrt() }
pub fn sinh(x: f64) -> f64 { x.sinh() }
pub fn cosh(x: f64) -> f64 { x.cosh() }
pub fn tanh(x: f64) -> f64 { x.tanh() }
pub fn pow(x: f64, y: f64) -> f64 { x.powf(y) }
pub fn hypot(args: &[f64]) -> f64 {
    let mut max = 0f64;
    for &x in args {
        let a = x.abs();
        if a > max { max = a; }
    }
    if max == 0.0 { return 0.0; }
    let (mut sum, mut comp) = (0.0, 0.0);
    for &x in args {
        let n = x.abs() / max;
        let s = n * n - comp;
        let p = sum + s;
        comp = (p - sum) - s;
        sum = p;
    }
    sum.sqrt() * max
}
pub fn hypot2(a: f64, b: f64) -> f64 { hypot(&[a, b]) }
pub fn hypot3(a: f64, b: f64, c: f64) -> f64 { hypot(&[a, b, c]) }
