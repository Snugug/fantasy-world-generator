//! Port of packages/generator/src/rail/report.ts.
//!
//! The report of a rail plan, kept beside its world. The TS WeakMaps `railPlanReports` and
//! `railFeederTonnes` (by state) are owned by the caller (see CONVENTIONS: the plan's own report is
//! `Plan.report.report`; the replan code keeps the last one), so `railPlanReportFor`,
//! `restoreRailPlanReport` and `railFeederTonnesFor` are reads of that owner, not functions here.

use super::half_edge_metrics::precompute_half_edge_metrics;
use super::step_ground::HalfEdgeMetrics;
use crate::core::WorldState;
use crate::gen::road_graph::river_threshold_for;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsObject;

/// `RailLineKind`. `home`: a line joining a seat to its capital at home; `late`: a line laid in
/// the major places' second pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RailLineKind {
    Bulk,
    Main,
    Link,
    Home,
    Late,
}

impl RailLineKind {
    pub fn as_str(self) -> &'static str {
        match self {
            RailLineKind::Bulk => "bulk",
            RailLineKind::Main => "main",
            RailLineKind::Link => "link",
            RailLineKind::Home => "home",
            RailLineKind::Late => "late",
        }
    }
}

/// `planned` / `order[].lines` row.
#[derive(Clone, Debug, PartialEq)]
pub struct PlannedLine {
    pub kind: RailLineKind,
    pub station_ids: Vec<u32>,
    pub km: f64,
}

/// `lines` row. `seat_id`: for a home or late line, the seat it was laid to join.
#[derive(Clone, Debug, PartialEq)]
pub struct ReportLine {
    pub kind: RailLineKind,
    pub station_ids: Vec<u32>,
    pub km: f64,
    pub cost_km: f64,
    pub tonnes: f64,
    pub score: f64,
    pub seat_id: Option<u32>,
    pub origin_ends: Option<String>,
}

/// `skipped` row.
#[derive(Clone, Debug, PartialEq)]
pub struct SkippedLine {
    pub target_id: u32,
    pub why: String,
    pub score: f64,
}

/// `seatCalls` row.
#[derive(Clone, Debug, PartialEq)]
pub struct SeatCall {
    pub seat_id: u32,
    pub station_ids: Vec<u32>,
}

/// `runOns` row.
#[derive(Clone, Debug, PartialEq)]
pub struct RunOn {
    pub end_id: u32,
    pub to_id: u32,
    pub station_ids: Vec<u32>,
}

/// `relaxedJoins` row.
#[derive(Clone, Debug, PartialEq)]
pub struct RelaxedJoin {
    pub seat_id: u32,
    pub station_ids: Vec<u32>,
}

/// `villagesPassed` row.
#[derive(Clone, Debug, PartialEq)]
pub struct VillagesPassed {
    pub capital_ids: [u32; 2],
    pub village_ids: Vec<u32>,
    pub station_ids: Vec<u32>,
}

/// `barredLines` row.
#[derive(Clone, Debug, PartialEq)]
pub struct BarredLine {
    pub what: String,
    pub ids: Vec<u32>,
    pub check: String,
    pub faults: Vec<String>,
}

/// `movedBranches` row.
#[derive(Clone, Debug, PartialEq)]
pub struct MovedBranch {
    pub end_id: u32,
    pub from_id: u32,
    pub to_id: u32,
}

/// `order` unit: lines of one landmass, laid whole or not at all.
#[derive(Clone, Debug, PartialEq)]
pub struct OrderUnit {
    pub land: i32,
    pub lines: Vec<PlannedLine>,
}

/// `gapsLeft` row.
#[derive(Clone, Debug, PartialEq)]
pub struct GapLeft {
    pub a_id: u32,
    pub b_id: u32,
    pub straight_km: f64,
    pub rail_km: f64,
    pub why: String,
    pub score: f64,
}

/// What the last rail plan for a world built and what it left out, for reports and tests.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RailPlanReport {
    pub cap_km: JsObject<f64>,
    pub charged_km: JsObject<f64>,
    pub planned: Vec<PlannedLine>,
    pub lines: Vec<ReportLine>,
    pub skipped: Vec<SkippedLine>,
    pub bulk_station_ids: Vec<u32>,
    pub seat_calls: Option<Vec<SeatCall>>,
    pub unreachable_ahead: Option<Vec<String>>,
    pub run_ons: Option<Vec<RunOn>>,
    pub relaxed_joins: Option<Vec<RelaxedJoin>>,
    pub villages_passed: Option<Vec<VillagesPassed>>,
    /// Keyed `a:b` (station ids, a < b).
    pub not_straight: Option<JsObject<String>>,
    pub barred_lines: Option<Vec<BarredLine>>,
    pub moved_branches: Option<Vec<MovedBranch>>,
    pub order: Vec<OrderUnit>,
    pub gaps_left: Vec<GapLeft>,
}

impl RailPlanReport {
    /// planReport's `{ capKm: {}, chargedKm: {}, planned: [], lines: [], skipped: [], bulkStationIds: [], gapsLeft: [], order: [] }`.
    pub fn new() -> Self {
        Self::default()
    }
}

/// `railPlanReports` / `railFeederTonnes` for one world (defined with the Plan in plan.rs; the
/// replan code owns it).
pub use super::plan::RailReports;
use super::plan_built::FeederTonnes;

/// What `railFeederTonnesFor(state)` returns: the last plan's feeder tonnes, or `() => 0`.
pub enum FeederTonnesFor<'r> {
    Planned(&'r mut FeederTonnes),
    None,
}

impl FeederTonnesFor<'_> {
    /// Calls the function: tonnes a year settlement `settlement_id` would send to or receive from
    /// other stations by rail through station `station_id`, at `leg_cost` per tonne to the station.
    pub fn call(&mut self, state: &WorldState, station_id: u32, settlement_id: u32, leg_cost: f64) -> f64 {
        match self {
            FeederTonnesFor::Planned(f) => f.call(state, station_id, settlement_id, leg_cost),
            FeederTonnesFor::None => 0.0,
        }
    }
}

/// `railFeederTonnesFor(state)`: 0 for every question when no rail was planned.
pub fn rail_feeder_tonnes_for(reports: &mut RailReports) -> FeederTonnesFor<'_> {
    match reports.feeder_tonnes.as_mut() {
        Some(f) => FeederTonnesFor::Planned(f),
        None => FeederTonnesFor::None,
    }
}

/// Test seam: the per-half-edge metrics the planner prices steps with, on a world with nothing barred.
pub fn half_edge_metrics_for<'a>(tg: &'a TerrainGround, state: &'a WorldState) -> HalfEdgeMetrics<'a> {
    let mut m = precompute_half_edge_metrics(tg, state, river_threshold_for(state), std::iter::empty(), None);
    for he in 0..m.origin.len() {
        m.ensure(he as u32);
    }
    m
}
