pub use fmg_js::math;

pub const NAMES: [&str; 21] = [
    "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "exp", "expm1", "log", "log1p", "log2",
    "log10", "cbrt", "sinh", "cosh", "tanh", "pow", "hypot2", "hypot3", "hypotN",
];

pub fn arity(fid: usize) -> usize {
    match fid {
        6 | 17 | 18 => 2,
        19 => 3,
        20 => 7,
        _ => 1,
    }
}

#[inline]
fn same(a: f64, b: f64) -> bool {
    (a.is_nan() && b.is_nan()) || a.to_bits() == b.to_bits()
}

/// Checks records of `arity(fid) + 1` doubles. Returns (mismatches, first mismatching record).
pub fn check(fid: usize, data: &[f64]) -> (u64, i64) {
    let rec = arity(fid) + 1;
    let mut bad = 0u64;
    let mut first = -1i64;
    for (i, r) in data.chunks_exact(rec).enumerate() {
        let want = r[rec - 1];
        let ok = match fid {
            0 => same(math::sin(r[0]), want),
            1 => same(math::cos(r[0]), want),
            2 => same(math::tan(r[0]), want),
            3 => same(math::asin(r[0]), want),
            4 => same(math::acos(r[0]), want),
            5 => same(math::atan(r[0]), want),
            6 => same(math::atan2(r[0], r[1]), want),
            7 => same(math::exp(r[0]), want),
            8 => same(math::expm1(r[0]), want),
            9 => same(math::log(r[0]), want),
            10 => same(math::log1p(r[0]), want),
            11 => same(math::log2(r[0]), want),
            12 => same(math::log10(r[0]), want),
            13 => same(math::cbrt(r[0]), want),
            14 => same(math::sinh(r[0]), want),
            15 => same(math::cosh(r[0]), want),
            16 => same(math::tanh(r[0]), want),
            17 => same(math::pow(r[0], r[1]), want),
            18 => same(math::hypot2(r[0], r[1]), want) && same(math::hypot(&r[0..2]), want),
            19 => same(math::hypot3(r[0], r[1], r[2]), want) && same(math::hypot(&r[0..3]), want),
            20 => {
                let n = r[0] as usize;
                let args = &r[1..1 + n];
                let mut ok = same(math::hypot(args), want);
                if n == 2 {
                    ok &= same(math::hypot2(args[0], args[1]), want);
                }
                if n == 3 {
                    ok &= same(math::hypot3(args[0], args[1], args[2]), want);
                }
                ok
            }
            _ => unreachable!(),
        };
        if !ok {
            if first < 0 {
                first = i as i64;
            }
            bad += 1;
        }
    }
    (bad, first)
}

#[cfg(test)]
mod fma_tests {
    // Compares the FMA emulation with the (correctly rounded) std mul_add.
    #[test]
    fn fma_emulation_matches_mul_add() {
        let mut s: u64 = 0x243f6a8885a308d3;
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            s
        };
        let n: u64 = std::env::var("FMA_N").ok().and_then(|v| v.parse().ok()).unwrap_or(40_000_000);
        let mut bad = 0u64;
        let mk = |e: i64, m: u64, neg: bool| {
            f64::from_bits(((neg as u64) << 63) | (((e + 1023) as u64) << 52) | (m & ((1u64 << 52) - 1)))
        };
        let few_bits = |r: u64, k: u32| r & !((1u64 << (52 - k)) - 1); // keep top k mantissa bits
        for i in 0..n {
            let r = next();
            let (a, b, c);
            match i % 6 {
                0 => {
                    // wide random
                    a = mk((next() % 1900) as i64 - 950, next(), r & 1 != 0);
                    b = mk((next() % 1900) as i64 - 950, next(), r & 2 != 0);
                    c = mk((next() % 2000) as i64 - 1000, next(), r & 4 != 0);
                }
                1 => {
                    // cancellation: c ~ -a*b
                    a = mk((next() % 200) as i64 - 100, next(), r & 1 != 0);
                    b = mk((next() % 200) as i64 - 100, next(), r & 2 != 0);
                    let p = -(a * b);
                    c = f64::from_bits(p.to_bits().wrapping_add(next() % 9).wrapping_sub(4));
                }
                2 | 3 => {
                    // few significant bits -> many exact ties
                    let ka = (next() % 30) as u32 + 1;
                    let kb = (next() % 30) as u32 + 1;
                    let kc = (next() % 52) as u32 + 1;
                    let ea = (next() % 40) as i64 - 20;
                    let eb = (next() % 40) as i64 - 20;
                    a = mk(ea, few_bits(next(), ka), r & 1 != 0);
                    b = mk(eb, few_bits(next(), kb), r & 2 != 0);
                    c = mk(ea + eb + (next() % 120) as i64 - 60, few_bits(next(), kc), r & 4 != 0);
                }
                4 => {
                    // pow-like
                    a = 0.7 + (next() >> 11) as f64 / (1u64 << 53) as f64 * 0.7;
                    b = mk(0, few_bits(next(), 9), false);
                    c = -1.0;
                }
                _ => {
                    // fully random bit patterns (slow path and specials)
                    a = f64::from_bits(next());
                    b = f64::from_bits(next());
                    c = if r & 1 != 0 { f64::from_bits(next()) } else { 0.0 };
                }
            }
            let want = a.mul_add(b, c);
            let got = crate::math::fma_emul(a, b, c);
            if !(want.to_bits() == got.to_bits() || (want.is_nan() && got.is_nan())) {
                if bad < 10 {
                    println!("fma mismatch a={a:e} b={b:e} c={c:e} want={want:e} got={got:e}");
                }
                bad += 1;
            }
        }
        println!("fma emulation: {bad} mismatches / {n}");
        assert_eq!(bad, 0);
    }
}

#[cfg(all(test, target_os = "linux", target_env = "gnu"))]
mod pow_vs_glibc {
    /// V8's math::pow with the system glibc pow (Rust's powf on linux-gnu), which on this
    /// FMA-capable machine dispatches to glibc's __ieee754_pow_fma.
    fn reference(x: f64, y: f64) -> f64 {
        if y.is_nan() {
            return f64::NAN;
        }
        if y.is_infinite() && (x == 1.0 || x == -1.0) {
            return f64::NAN;
        }
        if y == 2.0 {
            return x * x;
        }
        if y == 0.5 {
            return if x.is_infinite() { f64::INFINITY } else { (x + 0.0).sqrt() };
        }
        x.powf(y)
    }

    #[test]
    fn pow_matches_glibc() {
        let mut s: u64 = 0x13198a2e03707344;
        let mut next = || {
            s ^= s << 13;
            s ^= s >> 7;
            s ^= s << 17;
            s
        };
        let n: u64 = std::env::var("POW_N").ok().and_then(|v| v.parse().ok()).unwrap_or(20_000_000);
        let mut bad = 0u64;
        for i in 0..n {
            let u = |r: u64| (r >> 11) as f64 / (1u64 << 53) as f64;
            let (x, y);
            match i % 8 {
                0 => {
                    x = f64::from_bits(next());
                    y = f64::from_bits(next());
                }
                1 => {
                    x = u(next()) * 10.0;
                    y = (u(next()) - 0.5) * 20.0;
                }
                2 => {
                    // log-uniform x over the whole range, moderate y
                    x = f64::from_bits((next() % 0x7fe0000000000000) + 1);
                    y = (u(next()) - 0.5) * 4.0;
                }
                3 => {
                    // results near overflow / underflow / subnormal
                    x = 1.0 + u(next()) * 1000.0;
                    let t = if next() & 1 == 0 { 1015.0 + u(next()) * 15.0 } else { -1080.0 + u(next()) * 65.0 };
                    let yy = t / x.log2();
                    y = if next() & 3 == 0 { yy.round() } else { yy };
                }
                4 => {
                    // near 1 with big exponents
                    x = f64::from_bits(1.0f64.to_bits().wrapping_add(next() % 4001).wrapping_sub(2000));
                    y = (u(next()) - 0.5) * 2.0 * 10f64.powi((next() % 20) as i32);
                }
                5 => {
                    // negative bases with integer / half-integer exponents
                    x = -(u(next()) * 100.0);
                    y = ((next() % 401) as f64 - 200.0) * if next() & 1 == 0 { 1.0 } else { 0.5 };
                }
                6 => {
                    // tiny exponents, subnormal bases
                    x = if next() & 1 == 0 { f64::from_bits(next() % 0x0010000000000000) } else { u(next()) * 2.0 };
                    y = (u(next()) - 0.5) * 2f64.powi(-((next() % 80) as i32));
                }
                _ => {
                    x = u(next()) * 2.0;
                    y = (u(next()) - 0.5) * 2000.0;
                }
            }
            let want = reference(x, y);
            let got = crate::math::pow(x, y);
            if !(want.to_bits() == got.to_bits() || (want.is_nan() && got.is_nan())) {
                if bad < 10 {
                    println!("pow mismatch x={x:e} y={y:e} want={want:e} got={got:e}");
                }
                bad += 1;
            }
        }
        println!("pow vs glibc: {bad} mismatches / {n}");
        assert_eq!(bad, 0);
    }
}

// ---- wasm test harness exports -------------------------------------------------------
#[cfg(target_arch = "wasm32")]
mod wasm {
    static mut BUF: Vec<f64> = Vec::new();
    static mut FIRST: i64 = -1;

    #[no_mangle]
    pub extern "C" fn buf_alloc(n: usize) -> *mut f64 {
        unsafe {
            let b = &mut *core::ptr::addr_of_mut!(BUF);
            *b = vec![0.0; n];
            b.as_mut_ptr()
        }
    }

    #[no_mangle]
    pub extern "C" fn run_check(fid: usize, n: usize) -> f64 {
        unsafe {
            let b = &*core::ptr::addr_of!(BUF);
            let (bad, first) = super::check(fid, &b[..n]);
            FIRST = first;
            bad as f64
        }
    }

    #[no_mangle]
    pub extern "C" fn first_bad() -> f64 {
        unsafe { FIRST as f64 }
    }

    /// Timing helper: sum of f(x_i) over the buffer, `reps` times.
    #[no_mangle]
    pub extern "C" fn bench(fid: usize, n: usize, reps: u32) -> f64 {
        unsafe {
            let b = &*core::ptr::addr_of!(BUF);
            let mut acc = 0.0;
            for _ in 0..reps {
                for i in 0..n - 1 {
                    let x = b[i];
                    let y = b[i + 1];
                    acc += match fid {
                        0 => super::math::sin(x),
                        1 => super::math::cos(x),
                        6 => super::math::atan2(x, y),
                        7 => super::math::exp(x),
                        17 => super::math::pow(x, y),
                        18 => super::math::hypot2(x, y),
                        _ => x,
                    };
                }
            }
            acc
        }
    }
}
