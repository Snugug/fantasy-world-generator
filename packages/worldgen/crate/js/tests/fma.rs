//! `fma_emul` against the platform's correctly rounded `f64::mul_add` on operand mixes that reach
//! each of its shortcuts (small products, cancellation, exact products, extreme exponents).

struct Rng(u64);

impl Rng {
    fn bits(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        let mut z = self.0;
        z = (z ^ (z >> 33)).wrapping_mul(0xff51afd7ed558ccd);
        z ^ (z >> 29)
    }
    fn unit(&mut self) -> f64 {
        (self.bits() >> 11) as f64 / (1u64 << 53) as f64
    }
    /// Random sign and mantissa, binary exponent in `emin..=emax`.
    fn scaled(&mut self, emin: i32, emax: i32) -> f64 {
        let m = 1.0 + self.unit();
        let e = emin + (self.bits() % ((emax - emin + 1) as u64)) as i32;
        let s = if self.bits() & 1 == 1 { -1.0 } else { 1.0 };
        s * m * 2f64.powi(e)
    }
}

#[test]
fn fma_emul_is_correctly_rounded() {
    let mut r = Rng(7);
    for k in 0..3_000_000u64 {
        let (a, b, c) = match k % 9 {
            0 => (r.scaled(-10, 10), r.scaled(-10, 10), r.scaled(-10, 10)),
            1 => (r.scaled(-30, 0), r.scaled(-60, 0), r.scaled(-5, 5)),
            2 => {
                let (a, b) = (r.scaled(-5, 5), r.scaled(-5, 5));
                (a, b, -(a * b) * (1.0 + (r.unit() - 0.5) * 1e-15))
            }
            3 => {
                let (a, b) = (r.scaled(-5, 5), r.scaled(-5, 5));
                (a, b, -(a * b))
            }
            4 => (r.scaled(-900, 900), r.scaled(-900, 900), r.scaled(-1000, 1000)),
            5 => ((r.bits() % 64) as f64 - 32.0, r.scaled(-60, -40), r.scaled(-60, -50)),
            6 => (r.scaled(-30, -20), r.scaled(-2, 2), r.scaled(-60, -40)),
            7 => {
                let (a, b) = (r.scaled(-5, 5), r.scaled(-5, 5));
                let p = a * b;
                (a, b, -p + r.scaled(-60, -50) * p)
            }
            _ => (f64::from_bits(r.bits()), f64::from_bits(r.bits()), f64::from_bits(r.bits())),
        };
        let got = fmg_js::math::fma_emul(a, b, c);
        let want = a.mul_add(b, c);
        assert!(
            got.to_bits() == want.to_bits() || (got.is_nan() && want.is_nan()),
            "fma({a:e}, {b:e}, {c:e}) = {got:e}, want {want:e}"
        );
    }
}
