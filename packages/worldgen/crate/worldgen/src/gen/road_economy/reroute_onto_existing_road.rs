//! Port of packages/generator/src/road-economy/reroute-onto-existing-road.ts (the part the
//! settlement-ontology stage reaches: `clamp`).

use fmg_js as js;

pub fn clamp(lo: f64, hi: f64, x: f64) -> f64 {
    js::min(hi, js::max(lo, x))
}
