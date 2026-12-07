//! Port of packages/generator/src/road-economy/reroute-onto-existing-road.ts.

/// `clamp(lo, hi, x)` = `Math.min(hi, Math.max(lo, x))`.
pub fn clamp(lo: f64, hi: f64, x: f64) -> f64 {
    fmg_js::min(hi, fmg_js::max(lo, x))
}
