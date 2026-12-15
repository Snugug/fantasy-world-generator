//! Port of packages/generator/src/rail/generate.ts.
//!
//! Plans the rail network, reads it as drawn, and plans it again while a rule fails on the drawn track.

use super::generate_args::GenerateRailArgs;
use super::plan::RailReports;
use super::plan_memo::ServicesAsked;
use super::rail_river_bridges::sanitize_and_bridge_rail_routes;
use super::replan_checks::ReplanChecks;
use super::replan_loop::ReplanLoop;
use super::replan_main_lines::ReplanMainLines;
use super::replan_state::{replan_state, Replan};
use crate::core::rail_stations::rail_era_params::VICTORIAN_RAIL_PARAMS;
use crate::core::{RailService, Route, Settlement, TransportTechParams, WorldState};
use crate::gen::rail_service_levels::with_service_levels;
use crate::gen::rail_services::derive_rail_services;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::JsSet;

/// What `generateEngineeredRailRoutes` gives: the routes it returns, and the train services it puts
/// in `state.railServices` (`None`: left as they were), for the caller to set.
pub struct GeneratedRail {
    pub routes: Vec<Route>,
    pub rail_services: Option<Vec<RailService>>,
}

/// `memo.servicesAsked()`: `withServiceLevels(state, deriveRailServices(state, railRoutes,
/// waterPortIds), railRoutes, waterPortIds, bulkIds)`. `water_port_ids` is the set the plans were
/// given (the one the TS closure captured).
pub fn run_services_asked(state: &WorldState, asked: &ServicesAsked, water_port_ids: &JsSet<u32>) -> Vec<RailService> {
    let rail_routes: Vec<&Route> = asked.rail_routes.iter().collect();
    let passenger = derive_rail_services(state, &rail_routes, water_port_ids);
    with_service_levels(state, &passenger, &rail_routes, water_port_ids, &asked.bulk_ids, &VICTORIAN_RAIL_PARAMS)
}

/// Rail network as lines through stations (rail rework, design §10).
/// - Stations are existing settlements. A settlement whose cell the track passes is a station, and
///   one route is emitted per stretch of track between two consecutive stations.
/// - Tracks join or part only at a station: new track may meet existing track only at a settlement
///   cell, and outside settlements every track cell has exactly two track neighbours.
/// - Lines are planned in order: bulk exporters to the nearest port or river port (may stand alone);
///   each capital (or, on a landmass without its capital, its largest port) to its polity's large
///   settlements by gravity; to its ports and frontier towns; bordering networks joined at their
///   nearest stations; finally any remaining pieces on a landmass joined, so each landmass has one
///   network plus standalone bulk lines. Every non-bulk line starts at a station on the network.
/// - A line calls at towns near its course when the detour is small, and never passes a town in the
///   next cell without calling there.
///
/// Rail does not read roads.
///
/// `simulate_post_rail_base`: whether the TS closure was given (see `GenerateRailArgs`). `reports`:
/// the world's `railPlanReports` / `railFeederTonnes`. `ground`: the world's terrain-ground cache.
#[allow(clippy::too_many_arguments)]
pub fn generate_engineered_rail_routes<'a>(
    state: &'a WorldState,
    ordered_settlements: &'a [&'a Settlement],
    river_threshold: f64,
    start_route_id: u32,
    existing_pinned_rail_routes: &'a [Route],
    water_port_ids: &'a JsSet<u32>,
    base_routes: &'a [Route],
    tech: &'a TransportTechParams,
    simulate_post_rail_base: bool,
    reports: &mut RailReports,
    ground: &'a TerrainGround,
) -> GeneratedRail {
    let args = GenerateRailArgs {
        state,
        ordered_settlements,
        river_threshold,
        start_route_id,
        existing_pinned_rail_routes,
        water_port_ids,
        base_routes,
        tech,
        simulate_post_rail_base,
        ground,
    };
    let state_part = replan_state(&args);
    let mut replan = Replan {
        args,
        state: state_part,
        checks: ReplanChecks,
        main_lines: ReplanMainLines,
        loop_: ReplanLoop::default(),
        reports: std::mem::take(reports),
    };
    replan.replan_loop();
    let Replan { state: st, mut loop_, reports: mut rep, .. } = replan;
    sanitize_and_bridge_rail_routes(state, &mut loop_.out);
    if let Some(final_report) = rep.report.as_mut() {
        if !st.barred_log.is_empty() {
            final_report.barred_lines = Some(st.barred_log);
        }
    }
    *reports = rep;
    // The services of the plan kept (see RailPlanMemo.servicesOnAsk).
    let rail_services = st.memo.services_asked.as_ref().map(|asked| run_services_asked(state, asked, water_port_ids));
    GeneratedRail { routes: loop_.out, rail_services }
}
