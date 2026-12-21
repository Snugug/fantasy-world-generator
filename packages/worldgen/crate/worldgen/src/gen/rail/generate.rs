//! Plans the rail network, reads it as drawn, and plans it again while a rule fails on the drawn track.

use super::generate_args::GenerateRailArgs;
use super::plan::RailReports;
use super::plan_memo::ServicesAsked;
use super::rail_river_bridges::sanitize_and_bridge_rail_routes;
use super::replan_state::{replan_state, Replan};
use crate::core::rail_stations::rail_era_params::VICTORIAN_RAIL_PARAMS;
use crate::core::{RailService, Route, WorldState};
use crate::gen::rail_service_levels::with_service_levels;
use crate::gen::rail_services::derive_rail_services;
use rustc_hash::FxHashSet;

/// The routes the railway is drawn as, and the train services to set in `state.railServices`
/// (`None`: left as they were).
pub struct GeneratedRail {
    pub routes: Vec<Route>,
    pub rail_services: Option<Vec<RailService>>,
}

/// The train services of the plan kept, with their service levels. `water_port_ids` is the set the
/// plans were given.
fn run_services_asked(
    state: &WorldState,
    pinned: &[Route],
    emitted: &[Route],
    asked: &ServicesAsked,
    water_port_ids: &FxHashSet<u32>,
) -> Vec<RailService> {
    let rail_routes: Vec<&Route> = pinned.iter().chain(emitted.iter()).collect();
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
/// `reports`: the world's plan reports and feeder tonnes.
pub fn generate_engineered_rail_routes(args: GenerateRailArgs<'_>, reports: &mut RailReports) -> GeneratedRail {
    let (state, water_port_ids, pinned) = (args.state, args.water_port_ids, args.existing_pinned_rail_routes);
    let state_part = replan_state(&args);
    let mut replan = Replan {
        args,
        state: state_part,
        out: Vec::new(),
        reports: std::mem::take(reports),
    };
    replan.replan_loop();
    let Replan { state: mut st, mut out, reports: mut rep, .. } = replan;
    // The services of the plan kept (read off the pre-sanitized emitted routes, matching `RailPlanMemo.servicesOnAsk`).
    let rail_services = st.memo.services_asked.as_ref().map(|asked| run_services_asked(state, pinned, &out, asked, water_port_ids));
    sanitize_and_bridge_rail_routes(state, &mut out, &mut st.laid_ground);
    if let Some(final_report) = rep.report.as_mut() {
        if !st.barred_log.is_empty() {
            final_report.barred_lines = Some(st.barred_log);
        }
    }
    *reports = rep;
    GeneratedRail { routes: out, rail_services }
}
