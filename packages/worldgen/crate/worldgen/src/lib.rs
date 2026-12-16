//! Rust/WASM world generator for fantasy-maps.

pub mod core;
pub mod dense;
pub mod earcut;
pub mod gen;
pub mod indexed_heap;
pub mod loaded_world;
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

/// `0..n` stably ordered by `cmp` (a bottom-up merge sort). Compiled once: every stable sort of the
/// summaries goes through here instead of instantiating the standard sort per type and comparator.
#[inline(never)]
fn stable_order(n: usize, cmp: &dyn Fn(usize, usize) -> std::cmp::Ordering) -> Vec<usize> {
    let mut order: Vec<usize> = (0..n).collect();
    let mut merged = vec![0usize; n];
    let mut width = 1;
    while width < n {
        for lo in (0..n).step_by(2 * width) {
            let (mid, hi) = ((lo + width).min(n), (lo + 2 * width).min(n));
            let (mut i, mut j) = (lo, mid);
            for slot in &mut merged[lo..hi] {
                let take_left = j >= hi || (i < mid && cmp(order[j], order[i]) != std::cmp::Ordering::Less);
                let from = if take_left { &mut i } else { &mut j };
                *slot = order[*from];
                *from += 1;
            }
        }
        std::mem::swap(&mut order, &mut merged);
        width *= 2;
    }
    order
}

/// `items` stably sorted by `cmp` (items that compare equal keep their order).
pub(crate) fn stable_sorted<T>(items: Vec<T>, cmp: &dyn Fn(&T, &T) -> std::cmp::Ordering) -> Vec<T> {
    let order = stable_order(items.len(), &|a, b| cmp(&items[a], &items[b]));
    let mut slots: Vec<Option<T>> = items.into_iter().map(Some).collect();
    order.into_iter().filter_map(|i| slots[i].take()).collect()
}

/// A JS object of `entries` keyed by their ids, in JS property order (ascending ids).
pub(crate) fn numbered_record<V>(entries: Vec<(u32, V)>) -> fmg_js::JsRecord<V> {
    let entries = stable_sorted(entries, &|a, b| a.0.cmp(&b.0));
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
