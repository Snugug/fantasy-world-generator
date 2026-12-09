//! JS (V8 14.6) number <-> string conversions, bit-exact.

use num_bigint::BigUint;

// ---------------------------------------------------------------------------
// Number -> String
// ---------------------------------------------------------------------------

/// `String(x)` / `x.toString()` / `${x}`.
pub fn number_to_string(x: f64) -> String {
    let mut b = ryu_js::Buffer::new();
    b.format(x).to_owned()
}

/// Splits a finite non-zero |x| into (m, e) with |x| = m * 2^e, m < 2^53.
#[inline]
fn decompose(x: f64) -> (u64, i32) {
    let bits = x.to_bits();
    let be = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    if be == 0 {
        (frac, -1074)
    } else {
        (frac | (1u64 << 52), be - 1075)
    }
}

fn pow10_big(n: u32) -> BigUint {
    BigUint::from(10u32).pow(n)
}

/// Formats non-negative integer digit string `digits` (no leading zeros except "0")
/// as a fixed number with `f` fraction digits, i.e. value digits / 10^f.
fn place_point(digits: &str, f: usize, negative: bool) -> String {
    let mut out = String::with_capacity(digits.len() + f + 3);
    if negative {
        out.push('-');
    }
    if f == 0 {
        out.push_str(digits);
        return out;
    }
    if digits.len() <= f {
        out.push_str("0.");
        for _ in 0..(f - digits.len()) {
            out.push('0');
        }
        out.push_str(digits);
    } else {
        let (i, fr) = digits.split_at(digits.len() - f);
        out.push_str(i);
        out.push('.');
        out.push_str(fr);
    }
    out
}

/// `x.toFixed(digits)`, digits in 0..=100.
pub fn to_fixed(x: f64, digits: u32) -> String {
    assert!(digits <= 100, "toFixed() digits argument must be between 0 and 100");
    if x.is_nan() {
        return "NaN".to_string();
    }
    let negative = x < 0.0;
    let a = x.abs();
    if a >= 1e21 {
        return number_to_string(x);
    }
    let f = digits as usize;
    if a == 0.0 {
        return place_point("0", f, false);
    }
    let (m, e) = decompose(a);
    let digits_str: String = if e >= 0 {
        // Integer value (< 1e21 < 2^70): exact; append f zeros.
        let v = (m as u128) << e;
        let mut s = v.to_string();
        for _ in 0..f {
            s.push('0');
        }
        s
    } else if f <= 22 {
        // n = round_half_up(m * 10^f / 2^-e); m*10^f < 2^53 * 10^22 < 2^127.
        let num = (m as u128) * 10u128.pow(digits);
        let sh = (-e) as u32;
        let q = if sh >= 128 {
            0 // num < 2^127 <= 2^sh / 2, rounds to 0
        } else {
            let q = num >> sh;
            let rem = num - (q << sh);
            // rem * 2 >= 2^sh  <=>  rem >= 2^(sh-1)
            if rem >= (1u128 << (sh - 1)) { q + 1 } else { q }
        };
        q.to_string()
    } else {
        let num = BigUint::from(m) * pow10_big(digits);
        let sh = (-e) as u64;
        let q: BigUint = &num >> sh;
        let rem = &num - (&q << sh);
        let half = BigUint::from(1u32) << (sh - 1);
        let q = if rem >= half { q + 1u32 } else { q };
        q.to_string()
    };
    place_point(&digits_str, f, negative)
}

/// Exact p-significant-digit rounding (ties away from zero) of finite non-zero |x|.
/// Returns (digit string of length p, decimal exponent e) where value ≈ d.ddd × 10^e.
fn precision_digits(a: f64, p: u32) -> (String, i32) {
    let (m, k) = decompose(a);
    // Initial estimate of floor(log10(a)).
    let mut e = a.log10().floor() as i32;
    let lo = pow10_big(p - 1);
    let hi = pow10_big(p);
    loop {
        let s = e - p as i32 + 1;
        let mut num = BigUint::from(m);
        let mut den = BigUint::from(1u32);
        if k >= 0 {
            num <<= k as u64;
        } else {
            den <<= (-k) as u64;
        }
        if s >= 0 {
            den *= pow10_big(s as u32);
        } else {
            num *= pow10_big((-s) as u32);
        }
        let q = &num / &den;
        // e must be the true floor(log10(a)): check the truncated quotient.
        if q >= hi {
            e += 1;
            continue;
        }
        if q < lo {
            e -= 1;
            continue;
        }
        let r = &num - &q * &den;
        let q = if (r << 1u32) >= den { q + 1u32 } else { q };
        if q == hi {
            // Carry (9.99.. -> 10.0): n = 10^(p-1) at exponent e + 1.
            return (lo.to_string(), e + 1);
        }
        return (q.to_string(), e);
    }
}

/// Fast exact path: if the shortest round-trip representation has <= p digits and
/// p <= 15, the p-digit rounding equals the shortest digits padded with zeros
/// (candidate spacing exceeds 2 ulps, so no other candidate is as close).
fn precision_digits_fast(a: f64, p: u32) -> Option<(String, i32)> {
    // Requires a normal number (ulp <= 2^-52 * a); subnormals take the exact path.
    if p > 15 || a < f64::MIN_POSITIVE {
        return None;
    }
    let mut b = ryu_js::Buffer::new();
    let s = b.format_finite(a);
    // Extract significant digits and decimal exponent from JS formatting.
    let (mant, exp10) = match s.find('e') {
        Some(i) => (&s[..i], s[i + 1..].parse::<i32>().unwrap()),
        None => (s, 0),
    };
    let (ip, fp) = match mant.find('.') {
        Some(i) => (&mant[..i], &mant[i + 1..]),
        None => (mant, ""),
    };
    let mut all = String::with_capacity(ip.len() + fp.len());
    all.push_str(ip);
    all.push_str(fp);
    // Position of decimal point relative to start of `all`.
    let point = ip.len() as i32 + exp10;
    let lead = all.bytes().take_while(|&c| c == b'0').count();
    let sig = all[lead..].trim_end_matches('0');
    if sig.is_empty() || sig.len() > p as usize {
        return None;
    }
    let e = point - lead as i32 - 1;
    let mut d = String::with_capacity(p as usize);
    d.push_str(sig);
    while d.len() < p as usize {
        d.push('0');
    }
    Some((d, e))
}

fn exponential_repr(digits: &str, exponent: i32, negative: bool) -> String {
    let mut out = String::new();
    if negative {
        out.push('-');
    }
    out.push_str(&digits[..1]);
    if digits.len() > 1 {
        out.push('.');
        out.push_str(&digits[1..]);
    }
    out.push('e');
    out.push(if exponent < 0 { '-' } else { '+' });
    out.push_str(&exponent.unsigned_abs().to_string());
    out
}

/// `x.toPrecision(p)`, p in 1..=100.
pub fn to_precision(x: f64, p: u32) -> String {
    assert!((1..=100).contains(&p), "toPrecision() argument must be between 1 and 100");
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".to_string() } else { "-Infinity".to_string() };
    }
    let negative = x < 0.0;
    let a = x.abs();
    let (digits, e) = if a == 0.0 {
        ("0".repeat(p as usize), 0)
    } else {
        precision_digits_fast(a, p).unwrap_or_else(|| precision_digits(a, p))
    };
    if e < -6 || e >= p as i32 {
        return exponential_repr(&digits, e, negative);
    }
    let mut out = String::new();
    if negative {
        out.push('-');
    }
    if e < 0 {
        out.push_str("0.");
        for _ in 0..(-e - 1) {
            out.push('0');
        }
        out.push_str(&digits);
    } else {
        let ip = (e + 1) as usize;
        out.push_str(&digits[..ip]);
        if ip < digits.len() {
            out.push('.');
            out.push_str(&digits[ip..]);
        }
    }
    out
}

/// V8 `Double::Exponent()` > 0, i.e. value >= 2^53 (for positive normal values).
#[inline]
fn v8_exponent(x: f64) -> i32 {
    let bits = x.to_bits();
    let be = ((bits >> 52) & 0x7ff) as i32;
    if be == 0 { 1 - 1075 } else { be - 1075 }
}

/// `x.toString(radix)`, radix in 2..=36 (V8 DoubleToRadixStringView).
pub fn number_to_string_radix(x: f64, radix: u32) -> String {
    assert!((2..=36).contains(&radix), "toString() radix must be between 2 and 36");
    if radix == 10 {
        return number_to_string(x);
    }
    if x.is_nan() {
        return "NaN".to_string();
    }
    if x == 0.0 {
        return "0".to_string();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity".to_string() } else { "-Infinity".to_string() };
    }
    const CHARS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let r = radix as f64;
    let negative = x < 0.0;
    let value = x.abs();
    let mut integer = value.floor();
    let mut fraction = value - integer;
    let mut delta = 0.5 * (f64::from_bits(value.to_bits() + 1) - value);
    if delta <= 0.0 {
        delta = f64::from_bits(1);
    }
    let mut frac_digits: Vec<u8> = Vec::new();
    if fraction >= delta {
        loop {
            fraction *= r;
            delta *= r;
            let mut digit = fraction as i32;
            frac_digits.push(CHARS[digit as usize]);
            fraction -= digit as f64;
            if fraction > 0.5 || (fraction == 0.5 && (digit & 1) != 0) {
                if fraction + delta > 1.0 {
                    loop {
                        match frac_digits.pop() {
                            None => {
                                integer += 1.0;
                                break;
                            }
                            Some(c) => {
                                digit = if c > b'9' { (c - b'a' + 10) as i32 } else { (c - b'0') as i32 };
                                if digit + 1 < radix as i32 {
                                    frac_digits.push(CHARS[(digit + 1) as usize]);
                                    break;
                                }
                            }
                        }
                    }
                    break;
                }
            }
            if !(fraction >= delta) {
                break;
            }
        }
    }
    let mut int_digits: Vec<u8> = Vec::new(); // reversed
    while v8_exponent(integer / r) > 0 {
        integer /= r;
        int_digits.push(b'0');
    }
    loop {
        let remainder = integer % r;
        int_digits.push(CHARS[remainder as usize]);
        integer = (integer - remainder) / r;
        if !(integer > 0.0) {
            break;
        }
    }
    let mut out = String::with_capacity(int_digits.len() + frac_digits.len() + 2);
    if negative {
        out.push('-');
    }
    for &c in int_digits.iter().rev() {
        out.push(c as char);
    }
    if !frac_digits.is_empty() {
        out.push('.');
        for &c in &frac_digits {
            out.push(c as char);
        }
    }
    out
}

// ---------------------------------------------------------------------------
// String -> Number
// ---------------------------------------------------------------------------

/// V8 IsWhiteSpaceOrLineTerminator.
#[inline]
pub fn is_js_whitespace(c: char) -> bool {
    matches!(
        c,
        '\u{9}' | '\u{A}' | '\u{B}' | '\u{C}' | '\u{D}' | ' ' | '\u{A0}' | '\u{1680}'
            | '\u{2000}'..='\u{200A}'
            | '\u{2028}' | '\u{2029}' | '\u{202F}' | '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

#[inline]
fn trim_start_js(s: &str) -> &str {
    s.trim_start_matches(is_js_whitespace)
}

/// True if a non-whitespace char remains (V8 AdvanceToNonspace).
#[inline]
fn has_nonspace(s: &str) -> bool {
    !s.chars().all(is_js_whitespace)
}

#[inline]
fn ldexp(n: f64, e: i32) -> f64 {
    // n < 2^53 integer, e >= 0.
    if e > 1023 {
        return if n == 0.0 { 0.0 } else { f64::INFINITY };
    }
    n * f64::from_bits(((e + 1023) as u64) << 52)
}

#[inline]
fn is_digit(c: u8, radix: i32) -> bool {
    let x = c as i32;
    (x >= '0' as i32 && x <= '9' as i32 && x < '0' as i32 + radix)
        || (radix > 10 && x >= 'a' as i32 && x < 'a' as i32 + radix - 10)
        || (radix > 10 && x >= 'A' as i32 && x < 'A' as i32 + radix - 10)
}

/// V8 InternalStringToIntDouble<radix_log_2>. `s` is non-empty.
/// `rest` handling: returns value; NaN for junk.
fn string_to_int_double(s: &str, radix_log_2: u32, negative: bool, allow_trailing_junk: bool) -> f64 {
    let b = s.as_bytes();
    let end = b.len();
    let mut cur = 0usize;
    while b[cur] == b'0' {
        cur += 1;
        if cur == end {
            return if negative { -0.0 } else { 0.0 };
        }
    }
    // V8 compares against the start *before* skipping leading zeros.
    let start = 0usize;
    let radix: i64 = 1 << radix_log_2;
    let lim_0 = b'0' as i32 + if radix < 10 { radix as i32 } else { 10 };
    let lim_a = b'a' as i32 + (radix as i32 - 10);
    let lim_cap_a = b'A' as i32 + (radix as i32 - 10);
    let mut number: i64 = 0;
    let mut exponent: i32 = 0;
    loop {
        let c = b[cur] as i32;
        let digit: i64;
        if c >= '0' as i32 && c < lim_0 {
            digit = (c - '0' as i32) as i64;
        } else if c >= 'a' as i32 && c < lim_a {
            digit = (c - 'a' as i32 + 10) as i64;
        } else if c >= 'A' as i32 && c < lim_cap_a {
            digit = (c - 'A' as i32 + 10) as i64;
        } else {
            if cur == start {
                return f64::NAN;
            }
            if allow_trailing_junk || !has_nonspace(&s[cur..]) {
                break;
            }
            return f64::NAN;
        }
        number = number * radix + digit;
        let mut overflow = (number >> 53) as i32;
        if overflow != 0 {
            let mut overflow_bits_count = 1;
            while overflow > 1 {
                overflow_bits_count += 1;
                overflow >>= 1;
            }
            let dropped_bits_mask = (1i32 << overflow_bits_count) - 1;
            let dropped_bits = (number as i32) & dropped_bits_mask;
            number >>= overflow_bits_count;
            exponent = overflow_bits_count;
            let mut zero_tail = true;
            loop {
                cur += 1;
                if cur == end || !is_digit(b[cur], radix as i32) {
                    break;
                }
                zero_tail = zero_tail && b[cur] == b'0';
                exponent += radix_log_2 as i32;
            }
            if !allow_trailing_junk && has_nonspace(&s[cur..]) {
                return f64::NAN;
            }
            let middle_value = 1i32 << (overflow_bits_count - 1);
            if dropped_bits > middle_value {
                number += 1;
            } else if dropped_bits == middle_value && ((number & 1) != 0 || !zero_tail) {
                number += 1;
            }
            if (number & (1i64 << 53)) != 0 {
                exponent += 1;
                number >>= 1;
            }
            break;
        }
        cur += 1;
        if cur == end {
            break;
        }
    }
    if exponent == 0 {
        if negative {
            if number == 0 {
                return -0.0;
            }
            return -(number as f64);
        }
        return number as f64;
    }
    let v = ldexp(number as f64, exponent);
    if negative { -v } else { v }
}

/// Length of the longest StrDecimalLiteral-ish prefix accepted by fast_float
/// (general format, no inf/nan, leading '+' allowed). 0 if none.
fn decimal_prefix_len(b: &[u8]) -> usize {
    let mut i = 0;
    if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
        i += 1;
    }
    let int_start = i;
    while i < b.len() && b[i].is_ascii_digit() {
        i += 1;
    }
    let mut ndigits = i - int_start;
    if i < b.len() && b[i] == b'.' {
        let fs = i + 1;
        let mut j = fs;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        ndigits += j - fs;
        if ndigits == 0 {
            return 0;
        }
        i = j;
    }
    if ndigits == 0 {
        return 0;
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        let mut j = i + 1;
        if j < b.len() && (b[j] == b'+' || b[j] == b'-') {
            j += 1;
        }
        let es = j;
        while j < b.len() && b[j].is_ascii_digit() {
            j += 1;
        }
        if j > es {
            i = j;
        }
    }
    i
}

fn parse_decimal(lit: &str) -> f64 {
    // Rust's parser is correctly rounded (as is fast_float); it rejects a
    // leading '+' followed by '.'? No: it accepts "+.5", "1.", ".5", "1.e5".
    lit.parse::<f64>().unwrap()
}

/// V8 InternalStringToDouble.
fn internal_string_to_double(s: &str, allow_non_decimal_prefix: bool, allow_trailing_junk: bool, empty_val: f64) -> f64 {
    let t = trim_start_js(s);
    if t.is_empty() {
        return empty_val;
    }
    let b = t.as_bytes();
    if allow_non_decimal_prefix && b[0] == b'0' {
        if b.len() == 1 {
            return 0.0;
        }
        let radix_log_2 = match b[1] {
            b'x' | b'X' => Some(4),
            b'o' | b'O' => Some(3),
            b'b' | b'B' => Some(1),
            _ => None,
        };
        if let Some(rl) = radix_log_2 {
            if b.len() == 2 {
                return f64::NAN;
            }
            return string_to_int_double(&t[2..], rl, false, false);
        }
    }
    let n = decimal_prefix_len(b);
    if n > 0 {
        let v = parse_decimal(&t[..n]);
        if n == b.len() {
            return v;
        }
        if !allow_trailing_junk && has_nonspace(&t[n..]) {
            return f64::NAN;
        }
        return v;
    }
    let (rest, neg) = match b[0] {
        b'+' => (&t[1..], false),
        b'-' => (&t[1..], true),
        _ => (t, false),
    };
    if let Some(after) = rest.strip_prefix("Infinity") {
        if !allow_trailing_junk && has_nonspace(after) {
            return f64::NAN;
        }
        return if neg { f64::NEG_INFINITY } else { f64::INFINITY };
    }
    f64::NAN
}

/// `Number(s)` / `+s`.
pub fn string_to_number(s: &str) -> f64 {
    internal_string_to_double(s, true, false, 0.0)
}

/// Global `parseFloat(s)`.
pub fn parse_float(s: &str) -> f64 {
    internal_string_to_double(s, false, true, f64::NAN)
}

/// Global `parseInt(s, radix)`. `radix` is the already-ToInt32'd radix
/// (`None` ≡ undefined ≡ 0).
pub fn parse_int(s: &str, radix: Option<u32>) -> f64 {
    let mut radix = radix.unwrap_or(0) as i32;
    if radix != 0 && !(2..=36).contains(&radix) {
        return f64::NAN;
    }
    let t = trim_start_js(s);
    let b = t.as_bytes();
    let end = b.len();
    if end == 0 {
        return f64::NAN;
    }
    let mut cur = 0usize;
    let mut negative = false;
    if b[cur] == b'+' {
        cur += 1;
        if cur == end {
            return f64::NAN;
        }
    } else if b[cur] == b'-' {
        cur += 1;
        if cur == end {
            return f64::NAN;
        }
        negative = true;
    }
    let zero = if negative { -0.0 } else { 0.0 };
    let mut leading_zero = false;
    if radix == 0 {
        radix = 10;
        if b[cur] == b'0' {
            cur += 1;
            if cur == end {
                return zero;
            }
            if b[cur] == b'x' || b[cur] == b'X' {
                radix = 16;
                cur += 1;
                if cur == end {
                    return f64::NAN;
                }
            } else {
                leading_zero = true;
            }
        }
    } else if radix == 16 && b[cur] == b'0' {
        cur += 1;
        if cur == end {
            return zero;
        }
        if b[cur] == b'x' || b[cur] == b'X' {
            cur += 1;
            if cur == end {
                return f64::NAN;
            }
        } else {
            leading_zero = true;
        }
    }
    while b[cur] == b'0' {
        leading_zero = true;
        cur += 1;
        if cur == end {
            return zero;
        }
    }
    if leading_zero && !is_digit(b[cur], radix) {
        return zero;
    }
    if !leading_zero && !is_digit(b[cur], radix) {
        return f64::NAN;
    }
    let result = if radix == 10 {
        let mut j = cur;
        while j < end && b[j].is_ascii_digit() {
            j += 1;
        }
        let take = (j - cur).min(310);
        t[cur..cur + take].parse::<f64>().unwrap()
    } else if (radix as u32).is_power_of_two() {
        string_to_int_double(&t[cur..], radix.trailing_zeros(), false, true)
    } else {
        let lim_0 = b'0' as i32 + if radix < 10 { radix } else { 10 };
        let lim_a = b'a' as i32 + (radix - 10);
        let lim_cap_a = b'A' as i32 + (radix - 10);
        let radix_u = radix as u32;
        let mut result = 0.0f64;
        let mut done = false;
        while !done {
            let mut part: u32 = 0;
            let mut multiplier: u32 = 1;
            loop {
                let c = b[cur] as i32;
                let d: u32;
                if c >= b'0' as i32 && c < lim_0 {
                    d = (c - b'0' as i32) as u32;
                } else if c >= b'a' as i32 && c < lim_a {
                    d = (c - b'a' as i32 + 10) as u32;
                } else if c >= b'A' as i32 && c < lim_cap_a {
                    d = (c - b'A' as i32 + 10) as u32;
                } else {
                    done = true;
                    break;
                }
                const MAX_MULT: u32 = u32::MAX / 36;
                let m = multiplier * radix_u;
                if m > MAX_MULT {
                    break;
                }
                part = part * radix_u + d;
                multiplier = m;
                cur += 1;
                if cur == end {
                    done = true;
                    break;
                }
            }
            result = result * multiplier as f64 + part as f64;
        }
        result
    };
    if negative { -result } else { result }
}
