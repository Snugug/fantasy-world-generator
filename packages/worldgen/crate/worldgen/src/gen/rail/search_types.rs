//! Port of packages/generator/src/rail/search-types.ts.
//!
//! What a search for one leg of a line is given and gives back.

use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::{HalfEdgeMetrics, TunnelRules};
use crate::gen::det_math::det_sin;
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// `admitNewTrack` result for track a station cannot take.
pub const REFUSED: f64 = -2.0;

/// `EngineeredPathResult`.
#[derive(Clone, Debug, PartialEq)]
pub struct EngineeredPathResult {
    pub path: Vec<u32>,
    pub cost: f64,
}

/// `RailSearchScratch` (typed arrays as `Vec`s; `stamp` holds `gen`).
#[derive(Clone, Debug, Default)]
pub struct RailSearchScratch {
    pub g_score: Vec<f64>,
    pub came_from: Vec<i32>,
    pub closed: Vec<u8>,
    pub stamp: Vec<u32>,
    pub gen: u32,
}

/// Makes the scratch hold at least `size` search states, keeping its generation counter
/// (a fresh scratch starts it again at 0, as in the TS).
pub fn grow_rail_search_scratch(scratch: &mut RailSearchScratch, size: usize) {
    if scratch.g_score.len() >= size {
        return;
    }
    scratch.g_score = vec![0.0; size];
    scratch.came_from = vec![0; size];
    scratch.closed = vec![0; size];
    scratch.stamp = vec![0; size];
    scratch.gen = 0;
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

/// `RailSearchOptions` (every field optional; the search writes `reached` and `settled` back).
#[derive(Default)]
pub struct RailSearchOptions<'o> {
    pub allow_emergency_divide: Option<bool>,
    pub scratch: Option<&'o mut RailSearchScratch>,
    pub blocked_cell: Option<&'o [u8]>,
    /// Cells the line must pass through on the way, in order (its calls).
    pub via: Option<&'o [u32]>,
    /// Set by a failed search: how many of `via` the search got through before it ran out of ways on.
    pub reached: Option<u32>,
    /// By station cell, the only tracks there that new track may carry on from.
    pub partners_at: Option<&'o FxHashMap<u32, FxHashSet<u32>>>,
    /// Instead of one goal: station cells, each with a price added for ending there.
    pub goals: Option<&'o JsMap<u32, f64>>,
    /// When given, the search keeps to cells marked 1.
    pub corridor: Option<&'o [u8]>,
    /// When given, the search keeps to cells marked 1, like `corridor`, but is otherwise an open search.
    pub area: Option<&'o [u8]>,
    /// Station cells new track may run through at up to the open-country limit.
    pub bent_through: Option<&'o FxHashSet<u32>>,
    /// TS `tunnel: TunnelRules | undefined`: the plan's tunnel rules are the metrics' own
    /// (`HalfEdgeMetrics::tunnel()`), so this only says whether the search uses them.
    pub tunnel: bool,
    /// Give up once the cheapest line left to try would cost more than this.
    pub max_cost: Option<f64>,
    /// Give up once this many states have been settled without reaching a goal.
    pub max_settled: Option<u32>,
    /// Set by the search: states it settled.
    pub settled: Option<u32>,
    /// New track only: existing track is not ridden.
    pub new_only: Option<bool>,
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
