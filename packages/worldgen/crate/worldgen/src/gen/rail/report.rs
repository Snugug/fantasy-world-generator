//! The report of a rail plan: what it built and what it left out (the plan owns its report; the
//! replan code keeps the last one).

use super::drawn_readings::DrawnFault;
use std::collections::BTreeMap;

/// The kind of a rail line. `Home`: a line joining a seat to its capital at home; `Late`: a line laid
/// in the major places' second pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum RailLineKind {
    Bulk,
    Main,
    Link,
    Home,
    Late,
}

/// A line planned (in `planned` and each `order` unit).
#[derive(Clone, Debug, PartialEq)]
pub struct PlannedLine {
    pub kind: RailLineKind,
    pub station_ids: Vec<u32>,
    pub km: f64,
}

/// A line built. `seat_id`: for a home or late line, the seat it was laid to join.
#[derive(Clone, Debug, PartialEq)]
pub struct ReportLine {
    pub kind: RailLineKind,
    pub station_ids: Vec<u32>,
    pub km: f64,
    pub cost_km: f64,
    pub tonnes: f64,
    pub score: f64,
    pub seat_id: Option<u32>,
    /// The ends `(a, b)` (a < b) the line was laid between, where it was laid between two stops.
    pub origin_ends: Option<(u32, u32)>,
}

/// A line not built, and why.
#[derive(Clone, Debug, PartialEq)]
pub struct SkippedLine {
    pub target_id: u32,
    pub why: String,
    pub score: f64,
}

/// A seat a line was made to call at.
#[derive(Clone, Debug, PartialEq)]
pub struct SeatCall {
    pub seat_id: u32,
    pub station_ids: Vec<u32>,
}

/// A line end run on to another station.
#[derive(Clone, Debug, PartialEq)]
pub struct RunOn {
    pub end_id: u32,
    pub to_id: u32,
    pub station_ids: Vec<u32>,
}

/// A seat joined with the rules relaxed.
#[derive(Clone, Debug, PartialEq)]
pub struct RelaxedJoin {
    pub seat_id: u32,
    pub station_ids: Vec<u32>,
}

/// Villages a line between two capitals passed by.
#[derive(Clone, Debug, PartialEq)]
pub struct VillagesPassed {
    pub capital_ids: [u32; 2],
    pub village_ids: Vec<u32>,
    pub station_ids: Vec<u32>,
}

/// A line barred by a check, with its faults.
#[derive(Clone, Debug, PartialEq)]
pub struct BarredLine {
    pub what: String,
    pub ids: Vec<u32>,
    pub check: String,
    pub faults: Vec<DrawnFault>,
}

/// A branch moved from one junction to another.
#[derive(Clone, Debug, PartialEq)]
pub struct MovedBranch {
    pub end_id: u32,
    pub from_id: u32,
    pub to_id: u32,
}

/// Lines of one landmass, laid whole or not at all.
#[derive(Clone, Debug, PartialEq)]
pub struct OrderUnit {
    pub land: i32,
    pub lines: Vec<PlannedLine>,
}

/// Two places left without a rail link near enough.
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
    pub cap_km: BTreeMap<i32, f64>,
    pub charged_km: BTreeMap<i32, f64>,
    pub planned: Vec<PlannedLine>,
    pub lines: Vec<ReportLine>,
    pub skipped: Vec<SkippedLine>,
    pub bulk_station_ids: Vec<u32>,
    pub seat_calls: Option<Vec<SeatCall>>,
    /// `(end, station)` pairs no line within the rules reaches.
    pub unreachable_ahead: Vec<(u32, u32)>,
    pub run_ons: Option<Vec<RunOn>>,
    pub relaxed_joins: Option<Vec<RelaxedJoin>>,
    pub villages_passed: Option<Vec<VillagesPassed>>,
    /// Keyed `(a, b)` (station ids, a < b).
    pub not_straight: Option<BTreeMap<(u32, u32), String>>,
    pub barred_lines: Option<Vec<BarredLine>>,
    pub moved_branches: Option<Vec<MovedBranch>>,
    pub order: Vec<OrderUnit>,
    pub gaps_left: Vec<GapLeft>,
}

impl RailPlanReport {
    /// An empty report.
    pub fn new() -> Self {
        Self::default()
    }
}


