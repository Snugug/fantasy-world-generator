//! Port of packages/generator/src/rail/plan-memo.ts.
//!
//! What one planning of a world keeps between its plans, so a later plan does not work out again
//! what cannot have changed.

use super::graph::{PlanarRailGraphState, RingCache};
use super::half_edge_metrics::HalfEdgeGround;
use super::lay_layers::{GateSteps, GateStepsKey};
use super::lay_rules::LaidStretch;
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::HalfEdgeMetrics;
use crate::core::{Route, Settlement};
use crate::gen::rail_economics::{RailEconomy, RAIL_ECONOMICS};
use crate::gen::rail_ground::{GroundProfile, GroundProfileOpts};
use fmg_js::JsSet;
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::RefCell;
use std::rc::Rc;

/// Earthworks: a cutting or embankment evens track out over ground this far above or below it, m.
pub const EARTHWORKS_METERS: f64 = 30.0;

/// How the ground along a piece of line is read: the earthworks allowance and the grade a tunnel is driven at.
pub const GROUND_PROFILE_OPTS: GroundProfileOpts = GroundProfileOpts {
    step_meters: None,
    earthworks_meters: EARTHWORKS_METERS,
    tunnel_grade: RAIL_ECONOMICS.tunnel_grade_share * RAILWAY_ENGINEERING_RULES.ruling_gradient,
    samples: false,
};

/// Ground profiles of the straight pieces between two cell centres, by `from * cellCount + to`, kept for one planning.
pub type PairProfiles = FxHashMap<u64, GroundProfile>;

/// A `Uint8Array` mask whose object identity the TS compares (`===`, WeakSet/WeakMap keys):
/// compare with `Rc::ptr_eq`, key by `Rc::as_ptr(&m) as usize` (the memo keeps every such mask
/// alive, so an address names one mask).
pub type Mask = Rc<Vec<u8>>;

/// `memo.nodes`: where track through each cell runs: Mercator x and y, lon/lat, and 64×64 spatial bucket coords.
#[derive(Clone, Debug, Default)]
pub struct RailNodes {
    pub nx: Vec<f64>,
    pub ny: Vec<f64>,
    pub lon: Vec<f64>,
    pub lat: Vec<f64>,
    pub cell_bx: Vec<u16>,
    pub cell_by: Vec<u16>,
}

/// An entry of `memo.taken`: a line taken into the hours, and the cells of the hours it changed.
#[derive(Clone, Debug, Default)]
pub struct TakenLine {
    pub stops: Vec<u32>,
    pub hours: Vec<f64>,
    pub cells: Vec<u32>,
    pub values: Vec<f64>,
}

/// The `memo.servicesAsked` closure (`() => withServiceLevels(state, deriveRailServices(state,
/// railRoutes, waterPortIds), railRoutes, waterPortIds, bulkIds)`, set in planEmit) as the data it
/// captured. Running it is planEmit's / generate's business (placeholder: field types may be
/// changed by the planEmit porter).
#[derive(Clone, Debug, Default)]
pub struct ServicesAsked {
    pub rail_routes: Vec<Route>,
    pub water_port_ids: FxHashSet<u32>,
    pub bulk_ids: JsSet<u32>,
}

pub use super::plan_memo_keys::{GoalsKey, LaidKey, LegMemoKey, PlanLegsScratch};

/// `RailPlanMemo`: results kept from one plan of the network to the next.
#[derive(Default)]
pub struct RailPlanMemo<'a> {
    /// clearanceOf, by settlement id.
    pub clearance: FxHashMap<u32, Vec<u32>>,
    /// straightGroundCost, by `a * cellCount + b`.
    pub straight_cost: FxHashMap<u64, f64>,
    /// rasterLine, by `a * cellCount + b`.
    pub raster: FxHashMap<u64, Option<Vec<u32>>>,
    /// layStretch, by its arguments.
    pub laid: FxHashMap<LaidKey, LaidStretch>,
    /// `LayRules::gate_steps` persisted across replans (depends only on immutable world + tech rules).
    pub gate_steps: FxHashMap<GateStepsKey, GateSteps>,
    /// Reusable `HalfEdgeMetrics` buffers (including `TunnelOnFill`) across replan rounds.
    pub he_metrics: Option<HalfEdgeMetrics<'a>>,
    /// Reusable `PlanarRailGraphState` buffers across replan rounds.
    pub rail_graph: Option<PlanarRailGraphState<'a>>,
    /// Reusable `plan_built` rolling & built graph buffers across replan rounds.
    pub built_scratch: Option<super::plan_built_graphs::PlanBuiltScratch<'a>>,
    /// Reusable `PlanCorridor::plain_step_costs` buffer (`192k * 8 B`) across replan rounds.
    pub plain_step_costs: Option<Vec<f64>>,
    /// Barred half-edges reflected in cached `he_metrics` / `plain_step_costs` (for sparse delta invalidation).
    pub prev_barred: Vec<u32>,
    /// Cached `PlanCorridor::bridge_spans` across replan rounds (depends only on immutable mesh/elevation).
    pub bridge_spans: FxHashMap<(u32, u32), Option<super::plan_corridor::BridgeSpan>>,
    /// routeLine's ellipse of cells between two places, by `a>b` / `a>b:w` (settlement ids).
    pub ellipse: FxHashMap<String, Mask>,
    /// gapCorridor, by `a>b` (settlement ids) as `(a, b)`.
    pub corridor: FxHashMap<(u32, u32), Mask>,
    /// searchLeg, by what the search was asked.
    pub legs: FxHashMap<LegMemoKey, Vec<LegMemoEntry>>,
    /// Cached dry-land component IDs across replan rounds (mesh & waterbodies never change).
    pub land_comp: Option<Vec<i32>>,
    /// Reusable search scratch across replan rounds.
    pub rail_scratch: Option<super::search_types::RailSearchScratch>,
    /// Reusable `PlanLegs` scratch arrays across replan rounds.
    pub legs_scratch: Option<PlanLegsScratch>,
    /// How many plans have been made with this memo.
    pub round: u32,
    /// buildRailEconomy for the world and the routes rail is planned over.
    pub economy: Option<RailEconomy>,
    /// Hours between every two settlements by road and water, before any rail.
    pub road_hours: Option<Vec<f64>>,
    /// The turn from each half-edge onto each half-edge out of the cell it ends at (NaN: not yet).
    pub turn_base: Option<Vec<u32>>,
    pub turn_of: Option<Vec<f64>>,
    /// Metres between the two cell centres of each half-edge (NaN: not yet worked out).
    pub step_meters: Option<Vec<f64>>,
    /// `distOf[id]`: the settlement of that id (identity compared with `std::ptr::eq`).
    pub dist_of: Option<Vec<Option<&'a Settlement>>>,
    pub dist_rows: Option<Vec<Option<Vec<f64>>>>,
    /// The cells within two cells of a cell (`ringOf`), shared by every graph of the planning.
    pub rings: Option<Rc<RingCache>>,
    /// What each line taken into the hours changed there, in the order the last plan took them.
    pub taken: Option<Vec<TakenLine>>,
    /// Set by a caller that plans several times (see the TS).
    pub services_on_ask: Option<bool>,
    pub services_asked: Option<ServicesAsked>,
    /// Where track through each cell runs.
    pub nodes: Option<Rc<RailNodes>>,
    /// The corridors kept in `corridor` (by mask address, see `Mask`).
    pub kept_corridors: Option<FxHashSet<usize>>,
    /// Each ellipse of `ellipse` cut down to one kept corridor: by (ellipse address, corridor address).
    pub bands_within: Option<FxHashMap<(usize, usize), Mask>>,
    /// What the plans have read of each step on the ground (see HalfEdgeGround).
    pub ground: Option<Rc<RefCell<HalfEdgeGround>>>,
    /// `placesPassed(path)` (no soft calls), by the path: it reads only the path and what is the
    /// same in every plan of the planning (the settlements, the water ports and the mesh).
    pub passed: RefCell<FxHashMap<Vec<u32>, Vec<super::plan_calls::CallNeed<'a>>>>,
}

/// `LegMemoEntry`: a leg search kept from an earlier plan.
#[derive(Clone, Debug)]
pub struct LegMemoEntry {
    pub cells: Vec<u32>,
    pub buckets: Vec<u32>,
    pub sig_a: i32,
    pub sig_b: i32,
    pub out: Option<Vec<u32>>,
    pub stats: String,
    pub round: u32,
}

/// Incrementally updates `he_metrics` and `plain_step_costs` for ONLY the half-edges whose barred status changed.
pub(crate) fn sync_half_edge_metrics_for_plan(
    m: &mut HalfEdgeMetrics<'_>,
    prev_barred: &mut Vec<u32>,
    mut plain_step_costs: Option<&mut [f64]>,
    new_barred: &JsSet<u32>,
) {
    let invalidate = |m: &mut HalfEdgeMetrics<'_>, psc: &mut Option<&mut [f64]>, h: usize| {
        m.filled[h] = 0;
        m.valid_dry[h] = 0;
        m.dist_meters[h] = 0.0;
        m.static_multiplier[h] = 0.0;
        m.raw_slope[h] = 0.0;
        m.steep[h] = 0;
        m.climb_meters[h] = 0.0;
        m.highest_meters[h] = 0.0;
        m.tunnel_meters[h] = 0.0;
        if let Some(f) = m.on_fill.as_mut() {
            f.rules.meters[h] = 0.0;
            f.rules.cap_meters[h] = 0.0;
            f.rules.cost_per_meter[h] = 0.0;
            f.tunneller_half_edge[h] = 0;
        }
        if let Some(costs) = psc.as_deref_mut() {
            if h < costs.len() {
                costs[h] = f64::NAN;
            }
        }
    };
    for &he in prev_barred.iter() {
        let h = he as usize;
        if h < m.barred.len() && !new_barred.contains(&he) {
            m.barred[h] = 0;
            invalidate(m, &mut plain_step_costs, h);
        }
    }
    for &he in new_barred.iter() {
        let h = he as usize;
        if h < m.barred.len() && m.barred[h] == 0 {
            m.barred[h] = 1;
            invalidate(m, &mut plain_step_costs, h);
        }
    }
    prev_barred.clear();
    prev_barred.extend(new_barred.iter().copied());
}

/// `createRailPlanMemo()`.
pub fn create_rail_plan_memo<'a>() -> RailPlanMemo<'a> {
    RailPlanMemo::default()
}

/// Most searches kept for one question (the newest are tried first).
pub const LEG_MEMO_PER_KEY: usize = 400;

/// `mixBits(a, b)`. Pass the ToInt32 of the TS operands (`a ^ ..` and `(b + ..) | 0` read them so);
/// every TS caller passes integers, for which `(b + C) | 0` is the wrapping add.
#[inline]
pub fn mix_bits(a: i32, b: i32) -> i32 {
    // `Math.imul(x, y)` on int32s is the wrapping i32 product.
    let mut h = (a ^ 0x9e3779b9u32 as i32).wrapping_mul(0x85ebca6bu32 as i32)
        ^ b.wrapping_add(0x7f4a7c15).wrapping_mul(0xc2b2ae35u32 as i32);
    h ^= ((h as u32) >> 15) as i32;
    h = h.wrapping_mul(0x2c1b3c6d);
    h ^= ((h as u32) >> 12) as i32;
    h = h.wrapping_mul(0x297a2d39);
    h ^= ((h as u32) >> 15) as i32;
    h
}

/// `mixFloat(h, x)`: the Float64 bits of `x` as two int32 words, low word first (little-endian).
#[inline]
pub fn mix_float(h: i32, x: f64) -> i32 {
    let bits = x.to_bits();
    let lo = bits as u32 as i32;
    let hi = (bits >> 32) as u32 as i32;
    mix_bits(mix_bits(h, lo), hi)
}
