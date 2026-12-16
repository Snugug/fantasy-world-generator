//! Rust/WASM world generator for fantasy-maps.

pub mod core;
pub mod dense;
pub mod earcut;
pub mod gen;
pub mod indexed_heap;
pub mod loaded_world;
pub mod math;
pub mod memo;
pub mod pipeline;
pub mod summaries;
pub mod terrain_tile;
pub mod vector_tile;

/// Orders by the sign of a comparator result (`a - b` style): negative is less, positive is
/// greater, and zero (either sign) or NaN is equal.
pub(crate) fn ord(x: f64) -> std::cmp::Ordering {
    x.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
}

/// `x` rounded to `digits` decimal places.
pub(crate) fn round_to(x: f64, digits: u32) -> f64 {
    let m = 10f64.powi(digits as i32);
    (x * m).round() / m
}

/// `Math.round(x)`: halves round toward +infinity (`-2.5` -> `-2`), unlike `f64::round`.
pub(crate) fn js_round(x: f64) -> f64 {
    let up = x.ceil();
    if up - 0.5 > x { up - 1.0 } else { up }
}

/// A JS object of `entries` keyed by their ids, in JS property order (ascending ids).
pub(crate) fn numbered_record<V>(mut entries: Vec<(u32, V)>) -> fmg_js::JsRecord<V> {
    entries.sort_by_key(|e| e.0);
    fmg_js::JsRecord(entries.into_iter().map(|(id, v)| (id.to_string(), v)).collect())
}

/// A numeric map key back to its number (NaN when it is not one).
pub(crate) fn parse_num(s: &str) -> f64 {
    s.parse().unwrap_or(f64::NAN)
}

/// A number as text: integers without a fractional part, others in shortest round-trip form.
pub(crate) fn num_str(x: f64) -> String {
    if x == 0.0 { "0".to_string() } else { format!("{x}") }
}

/// Active Rayon worker thread count (`1` when built without the `parallel` feature).
pub fn parallel_thread_count() -> usize {
    #[cfg(feature = "parallel")]
    {
        rayon::current_num_threads()
    }
    #[cfg(not(feature = "parallel"))]
    {
        1
    }
}

/// Whether a number counts as set: non-zero and not NaN.
pub(crate) fn truthy(x: f64) -> bool {
    x != 0.0 && !x.is_nan()
}
