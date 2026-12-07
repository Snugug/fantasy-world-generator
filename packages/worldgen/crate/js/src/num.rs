//! PLACEHOLDER (partly) — `to_fixed`, `to_precision`, radix and parsing are replaced by exact ports.
//! `number_to_string` is final (ryu-js formats exactly like JS `Number.prototype.toString()`).

pub fn number_to_string(x: f64) -> String {
    let mut b = ryu_js::Buffer::new();
    b.format(x).to_string()
}

pub fn to_fixed(x: f64, digits: u32) -> String {
    format!("{:.*}", digits as usize, x)
}

pub fn to_precision(x: f64, p: u32) -> String {
    format!("{:.*e}", p.saturating_sub(1) as usize, x)
}

pub fn number_to_string_radix(x: f64, radix: u32) -> String {
    assert_eq!(radix, 10, "placeholder");
    number_to_string(x)
}

pub fn parse_int(s: &str, radix: Option<u32>) -> f64 {
    let t = s.trim();
    i64::from_str_radix(t, radix.unwrap_or(10)).map(|v| v as f64).unwrap_or(f64::NAN)
}

pub fn parse_float(s: &str) -> f64 {
    s.trim().parse().unwrap_or(f64::NAN)
}

pub fn string_to_number(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() { 0.0 } else { t.parse().unwrap_or(f64::NAN) }
}
