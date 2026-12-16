//! Port of packages/generator/src/rail/search-types.ts.
//!
//! What a search for one leg of a line is given and gives back.

use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::{HalfEdgeMetrics, TunnelRules};
use crate::gen::det_math::det_sin;

/// `admitNewTrack` result for track a station cannot take.
pub const REFUSED: f64 = -2.0;

/// `RailSearchScratch` (typed arrays as `Vec`s; `stamp` holds `gen`).
#[derive(Clone, Debug, Default)]
pub struct RailSearchScratch {
    pub g_score: Vec<f64>,
    pub came_from: Vec<i32>,
    pub closed: Vec<u8>,
    pub stamp: Vec<u32>,
    pub gen: u32,
}

/// `createRailSearchScratch(totalHalfEdges)`.
pub fn create_rail_search_scratch(total_half_edges: usize) -> RailSearchScratch {
    RailSearchScratch {
        g_score: vec![0.0; total_half_edges],
        came_from: vec![0; total_half_edges],
        closed: vec![0; total_half_edges],
        stamp: vec![0; total_half_edges],
        gen: 0,
    }
}

/// `gradeForbids(heMetrics, tunnel, he, heIn, turnAngleRad)`: whether new track cannot be laid on
/// half-edge `he`, entered with a turn of `turn_angle_rad` from half-edge `he_in` (-1 at a start).
#[inline]
pub fn grade_forbids(he_metrics: &HalfEdgeMetrics, tunnel: Option<&TunnelRules>, he: u32, he_in: i32, turn_angle_rad: f64) -> bool {
    let h = he as usize;
    if he_metrics.steep[h] == 1 {
        let Some(tunnel) = tunnel else { return true };
        let mut meters = tunnel.meters[h] as f64;
        let mut cap = tunnel.cap_meters[h] as f64;
        if he_in >= 0 && he_metrics.steep[he_in as usize] == 1 {
            meters += tunnel.meters[he_in as usize] as f64;
            cap = fmg_js::min(cap, tunnel.cap_meters[he_in as usize] as f64);
        }
        return meters > cap;
    }
    let comp_slope = he_metrics.raw_slope[h] as f64
        * (1.0 + RAILWAY_ENGINEERING_RULES.curve_grade_compensation_factor * det_sin(turn_angle_rad * 0.5));
    comp_slope > RAILWAY_ENGINEERING_RULES.ruling_gradient
}
