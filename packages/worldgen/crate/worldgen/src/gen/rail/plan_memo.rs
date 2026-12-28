//! What one planning of a world keeps between its plans, so a later plan does not work out again
//! what cannot have changed.

use super::graph::{PlanarRailGraphState, RingCache};
use super::half_edge_metrics::HalfEdgeGround;
use super::lay_layers::{GateSteps, GateStepsKey};
use super::lay_rules::LaidStretch;
use super::rules::RAILWAY_ENGINEERING_RULES;
use super::step_ground::HalfEdgeMetrics;
use crate::core::Settlement;
use crate::gen::rail_economics::{RailEconomy, RAIL_ECONOMICS};
use crate::gen::rail_ground::{GroundProfile, GroundProfileOpts};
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

/// A cell mask shared by identity: compare with `Rc::ptr_eq`, key by `Rc::as_ptr(&m) as usize`
/// (the memo keeps every such mask alive, so an address names one mask).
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

/// What the services of the last plan are worked out from, when asked (set in planEmit, run by generate).
#[derive(Clone, Debug, Default)]
pub struct ServicesAsked {
    pub bulk_ids: FxHashSet<u32>,
}

pub use super::plan_memo_keys::{LaidKey, LegMemoKey, LegScratch};

/// Results kept from one plan of the network to the next.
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
    /// Cached `PlanCorridor::bridge_spans` across replan rounds (depends only on the mesh, the
    /// elevations and where the settlements stand, as `nodes` does).
    pub bridge_spans: FxHashMap<(u32, u32), Option<super::plan_corridor::BridgeSpan>>,
    /// routeLine's ellipse of cells between two places, by settlement ids and whether it is the wide one.
    pub ellipse: FxHashMap<(u32, u32, bool), Mask>,
    /// Corridors by `(min_id, max_id, tier)`: tier 0 = gap (1.4x), tier 1 = wide (2.4x), tier 2 = outer (3.2x).
    pub corridor: FxHashMap<(u32, u32, u8), Mask>,
    /// Multi-goal corridors for `line_to`, by `(origin_id, target_ids, tier)`.
    pub multi_corridor: FxHashMap<(u32, Vec<u32>, u8), Mask>,
    /// searchLeg, by what the search was asked.
    pub legs: FxHashMap<LegMemoKey, Vec<LegMemoEntry>>,
    /// Cached dry-land component IDs across replan rounds (mesh & waterbodies never change).
    pub land_comp: Option<Vec<i32>>,
    /// Reusable search scratch across replan rounds.
    pub rail_scratch: Option<super::search_types::RailSearchScratch>,
    /// The leg search's arrays, reused across replan rounds.
    pub legs_scratch: Option<LegScratch>,
    /// Reusable `PlanStraighten` scratch (`sq_g`/`sq_prev`/`sq_stamp` + `river_of_cell`) across replan rounds.
    pub straighten: Option<super::plan_straighten::PlanStraighten>,
    /// How many plans have been made with this memo.
    pub round: u32,
    /// buildRailEconomy for the world and the routes rail is planned over.
    pub economy: Option<Rc<RailEconomy>>,
    /// Immutable per-world economy/trunk caches reused across replan rounds.
    pub paved_km: Option<std::collections::BTreeMap<(u32, i32), f64>>,
    pub bulk_ids: Option<FxHashSet<u32>>,
    pub cell_km: Option<f64>,
    pub bordering_polities: Option<FxHashSet<(u32, u32)>>,
    /// Gabriel-graph candidate pairs as indices into the sorted `ends` slice (before `crowding_lines` filtering).
    pub near_candidate_pairs: Option<Vec<(usize, usize)>>,
    /// Reusable `PlanHours` (`idx`, `demand_by`, `h`, scratch buffers) across replan rounds.
    pub hours_scratch: Option<super::plan_hours::PlanHours>,
    /// Reusable `ThroughScratch` across replan rounds.
    pub through_scratch: Option<super::through_check::ThroughScratch>,
    /// Reusable `PlanRouteLine` scratch (`forbid`, `cleared`, `leg_failures`, `ellipse`) across replan rounds.
    pub route_line_scratch: Option<super::plan_route_line::RouteLineScratch>,
    /// Hours between every two settlements by road and water, before any rail.
    pub road_hours: Option<Vec<f64>>,
    /// Metres between the two cell centres of each half-edge (NaN: not yet worked out).
    pub step_meters: Option<Vec<f64>>,
    /// The settlement of each id (identity compared with `std::ptr::eq`).
    pub dist_of: Option<Vec<Option<&'a Settlement>>>,
    pub dist_rows: Option<Vec<Option<Vec<f64>>>>,
    /// The cells within two cells of a cell, shared by every graph of the planning.
    pub rings: Option<Rc<RingCache>>,
    /// What each line taken into the hours changed there, in the order the last plan took them.
    pub taken: Option<Vec<TakenLine>>,
    /// Set by a caller that plans several times: services are worked out only when asked.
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
    /// Whether `ground` has been parallel pre-warmed for active paved landmasses.
    pub he_ground_warmed: bool,
    /// The places a path passes (no soft calls), by the path: it reads only the path and what is the
    /// same in every plan of the planning (the settlements, the water ports and the mesh).
    pub passed: RefCell<FxHashMap<Vec<u32>, Vec<super::plan_calls::CallNeed<'a>>>>,
    /// The station distances and route lengths the triangles' detour check has worked out.
    pub detours: RefCell<super::triangle_detours::DetourKept>,
}

/// A leg search kept from an earlier plan.
#[derive(Clone, Debug)]
pub struct LegMemoEntry {
    pub cells: Box<[u32]>,
    pub buckets: Box<[u32]>,
    pub bucket_sig: (i32, i32),
    pub head_sig: (i32, i32),
    pub tail_sig: (i32, i32),
    pub out: Option<Rc<[u32]>>,
    pub stats: String,
    pub round: u32,
    /// Whether the search had any junction starts or junction goals available.
    pub used_junctions: bool,
}

/// Incrementally updates `he_metrics` and `plain_step_costs` for ONLY the half-edges whose barred status changed.
pub(crate) fn sync_half_edge_metrics_for_plan(
    m: &mut HalfEdgeMetrics<'_>,
    prev_barred: &mut Vec<u32>,
    mut plain_step_costs: Option<&mut [f64]>,
    new_barred: &FxHashSet<u32>,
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

/// Most searches kept for one question (the newest are tried first).
pub const LEG_MEMO_PER_KEY: usize = 400;

/// Mixes two 32-bit words into one hash word.
#[inline]
pub fn mix_bits(a: i32, b: i32) -> i32 {
    let mut h = (a ^ 0x9e3779b9u32 as i32).wrapping_mul(0x85ebca6bu32 as i32)
        ^ b.wrapping_add(0x7f4a7c15).wrapping_mul(0xc2b2ae35u32 as i32);
    h ^= ((h as u32) >> 15) as i32;
    h = h.wrapping_mul(0x2c1b3c6d);
    h ^= ((h as u32) >> 12) as i32;
    h = h.wrapping_mul(0x297a2d39);
    h ^= ((h as u32) >> 15) as i32;
    h
}

/// Mixes the bits of `x` into `h`, low word first.
#[inline]
pub fn mix_float(h: i32, x: f64) -> i32 {
    let bits = x.to_bits();
    let lo = bits as u32 as i32;
    let hi = (bits >> 32) as u32 as i32;
    mix_bits(mix_bits(h, lo), hi)
}
