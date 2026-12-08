//! Port of packages/generator/src/rail/rules.ts.
//!
//! The engineering, network and planning rules of the railway, as numbers.

use crate::gen::det_math::det_cos;
use std::sync::LazyLock;

/// The type of `RAILWAY_ENGINEERING_RULES` (see the TS doc comment for the rules themselves).
#[derive(Clone, Copy, Debug)]
pub struct RailwayEngineeringRules {
    /// Hard limit on a step of new track outside a summit tunnel, curve-compensated.
    pub ruling_gradient: f64,
    /// Grade starts to cost steeply from here.
    pub steep_grade_onset: f64,
    /// Level metres of new track that one metre of rise or fall costs (cumulative climb).
    pub climb_cost_meters_per_meter: f64,
    pub curve_grade_compensation_factor: f64,
    pub max_pass_elev_meters: f64,
    pub max_base_tunnel_elev_meters: f64,
    pub political_border_penalty: f64,
    pub shared_track_cost_multiplier: f64,
    pub parallel_corridor_penalty: f64,
    pub min_capital_divergence_deg: f64,
    pub min_station_divergence_deg: f64,
    pub max_running_deflection_deg: f64,
    pub max_station_deflection_deg: f64,
    pub max_station_start_deflection_deg: f64,
    pub station_curve_reference_deg: f64,
    pub side_by_side_deg: f64,
    pub max_rendered_vertex_deflection_deg: f64,
    pub bridge_max_water_km: f64,
    pub bridge_cost_factor: f64,
}

/// `RAILWAY_ENGINEERING_RULES`.
pub const RAILWAY_ENGINEERING_RULES: RailwayEngineeringRules = RailwayEngineeringRules {
    ruling_gradient: 0.03,
    steep_grade_onset: 0.0125,
    climb_cost_meters_per_meter: 75.0,
    curve_grade_compensation_factor: 0.85,
    max_pass_elev_meters: 1650.0,
    max_base_tunnel_elev_meters: 2200.0,
    political_border_penalty: 1.0,
    shared_track_cost_multiplier: 0.035,
    parallel_corridor_penalty: 32.0,
    min_capital_divergence_deg: 34.0,
    min_station_divergence_deg: 34.0,
    max_running_deflection_deg: 96.0,
    max_station_deflection_deg: 60.0,
    max_station_start_deflection_deg: 96.0,
    station_curve_reference_deg: 40.0,
    side_by_side_deg: 30.0,
    max_rendered_vertex_deflection_deg: 12.0,
    bridge_max_water_km: 3.0,
    bridge_cost_factor: 4.0,
};

pub const DEG_TO_RAD: f64 = std::f64::consts::PI / 180.0;

pub static COS_MAX_RUNNING: LazyLock<f64> =
    LazyLock::new(|| det_cos(RAILWAY_ENGINEERING_RULES.max_running_deflection_deg * DEG_TO_RAD));

pub static COS_MIN_CAPITAL_SECTOR: LazyLock<f64> =
    LazyLock::new(|| det_cos(RAILWAY_ENGINEERING_RULES.min_capital_divergence_deg * DEG_TO_RAD));

pub static COS_MIN_STATION_SECTOR: LazyLock<f64> =
    LazyLock::new(|| det_cos(RAILWAY_ENGINEERING_RULES.min_station_divergence_deg * DEG_TO_RAD));

pub static COS_MAX_STATION: LazyLock<f64> =
    LazyLock::new(|| det_cos(RAILWAY_ENGINEERING_RULES.max_station_deflection_deg * DEG_TO_RAD));

/// Limits tried in turn for new track that carries on from a station's existing track: straightest first.
pub static STATION_START_COS_TIERS: LazyLock<[f64; 2]> = LazyLock::new(|| {
    [*COS_MAX_STATION, det_cos(RAILWAY_ENGINEERING_RULES.max_station_start_deflection_deg * DEG_TO_RAD)]
});

pub static COS_RELAXED_RUNNING: LazyLock<f64> = LazyLock::new(|| det_cos(104.0 * DEG_TO_RAD));

/// Least a metre of new track costs in the search, as a share of its length.
pub const NEW_TRACK_HEURISTIC_SCALE: f64 = 0.39;

/// The same for a search for a line of its own (rail round 5): a weighted search.
pub const NEW_ONLY_HEURISTIC_SCALE: f64 = 0.8;

pub static COS_SIDE_BY_SIDE: LazyLock<f64> =
    LazyLock::new(|| det_cos(RAILWAY_ENGINEERING_RULES.side_by_side_deg * DEG_TO_RAD));

/// Most a line may turn carrying straight on from another track at a station.
const LINE_CARRY_ON_DEG: f64 = 45.0;

pub static COS_LINE_CARRY_ON: LazyLock<f64> = LazyLock::new(|| det_cos(LINE_CARRY_ON_DEG * DEG_TO_RAD));

/// How much longer than the branch it replaces a branch laid again may be.
pub const BRANCH_REATTACH_SHARE: f64 = 2.0;

/// Most a seat's rail journey to its capital over its own country's stations may be, times the straight line.
pub const HOME_DETOUR: f64 = 1.5;

/// The curve cost reaches at this turn through a station what it reaches at 60° in open country.
pub const STATION_CURVE_REFERENCE_RAD: f64 = RAILWAY_ENGINEERING_RULES.station_curve_reference_deg * DEG_TO_RAD;

/// The type of `RAIL_NETWORK_RULES`.
#[derive(Clone, Copy, Debug)]
pub struct RailNetworkRules {
    pub max_stretch_detour: f64,
    pub parallel_apart_cells: f64,
    pub station_approach_cells: f64,
    pub min_approach_chord_to_arc: f64,
}

/// Limits on the shape of a line, whatever planned it.
pub const RAIL_NETWORK_RULES: RailNetworkRules = RailNetworkRules {
    max_stretch_detour: 1.4,
    parallel_apart_cells: 6.0,
    station_approach_cells: 5.0,
    min_approach_chord_to_arc: 0.62,
};

/// The type of `RAIL_PLAN_RULES` (fields in TS order; see the TS for each rule's meaning).
#[derive(Clone, Copy, Debug)]
pub struct RailPlanRules {
    pub plan_maturity: f64,
    pub mature_share: f64,
    pub major_population: f64,
    pub call_population: f64,
    pub call_km: f64,
    pub major_call_km: f64,
    pub call_plan_km: f64,
    pub capital_trunk_factor: f64,
    pub group_items: f64,
    pub optional_trunk_share: f64,
    pub extra_trunk_detour: f64,
    pub second_trunk_tries: f64,
    pub junction_call_km: f64,
    pub min_soft_call_km: f64,
    pub max_band_cells: f64,
    pub max_corridor_attempts: f64,
    pub last_resort_pass_tries: f64,
    pub axis_sight_km: f64,
    pub cap_overshoot: f64,
    pub estimate_detour: f64,
    pub attach_near_share: f64,
    pub attach_detour_weight: f64,
    pub attach_stations: f64,
    pub attach_area_factor: f64,
    pub min_attach_area_steps: f64,
    pub max_attach_states: f64,
    pub max_lone_bulk_km: f64,
    pub neighbour_km: f64,
    pub neighbour_detour: f64,
    pub far_km: f64,
    pub far_detour: f64,
    pub min_ring_km: f64,
    pub join_tries: f64,
    pub density_km: f64,
    pub density_limit: f64,
    pub stop_short_cone_deg: f64,
    pub drawn_stop_short_cone_deg: f64,
    pub max_line_km: f64,
    pub plans_per_round: f64,
}

/// How the mature railway is planned and in what order it is built (rail round 5, design §10).
pub const RAIL_PLAN_RULES: RailPlanRules = RailPlanRules {
    plan_maturity: 1.0,
    mature_share: 1.0,
    major_population: 20_000.0,
    call_population: 5_000.0,
    call_km: 30.0,
    major_call_km: 60.0,
    call_plan_km: 34.0,
    capital_trunk_factor: 0.75,
    group_items: 4.0,
    optional_trunk_share: 0.85,
    extra_trunk_detour: 1.6,
    second_trunk_tries: 3.0,
    junction_call_km: 80.0,
    min_soft_call_km: 25.0,
    max_band_cells: 10.0,
    max_corridor_attempts: 12.0,
    last_resort_pass_tries: 3.0,
    axis_sight_km: 40.0,
    cap_overshoot: 0.1,
    estimate_detour: 1.15,
    attach_near_share: 0.5,
    attach_detour_weight: 0.25,
    attach_stations: 6.0,
    attach_area_factor: 1.6,
    min_attach_area_steps: 10.0,
    max_attach_states: 150_000.0,
    max_lone_bulk_km: 50.0,
    neighbour_km: 150.0,
    neighbour_detour: 2.0,
    far_km: 220.0,
    far_detour: 3.0,
    min_ring_km: 250.0,
    join_tries: 8.0,
    density_km: 80.0,
    density_limit: 1.5,
    stop_short_cone_deg: 30.0,
    drawn_stop_short_cone_deg: 40.0,
    max_line_km: 400.0,
    plans_per_round: 3.0,
};

/// How far a through station may sit from its town's centre, as a share of the town's radius.
pub const STATION_OFF_CENTRE_SHARE: f64 = 0.6;

/// How many cells out each track's way is read for the line through a station.
pub const STATION_SIGHT_CELLS: u32 = 2;

/// A spur's first step off its junction, and the town it led to.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpurStep {
    pub end: u32,
    pub he: u32,
}

/// Most times the network is planned again for steps barred (each round bars at least one).
pub const MAX_GRADE_REPLANS: u32 = 6;

/// Most times the network is planned again for home lines that made a journey far round.
pub const MAX_HOME_REPLANS: u32 = 8;

/// How much longer than the stretch it replaces a stretch laid again to call at a seat may be.
pub const SEAT_CALL_SHARE: f64 = 1.6;

/// The crowding limit the drawn network is read with: within this many km of a station.
pub const DENSITY_KM: f64 = 80.0;

/// …at most this many times the track its stations and their own tracks need.
pub const DENSITY_LIMIT: f64 = 1.5;
