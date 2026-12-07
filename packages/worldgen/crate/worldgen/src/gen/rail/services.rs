//! Port of packages/generator/src/rail/services.ts.
//!
//! Reads the train services off a rail network: which stretches one train runs over, end to end.
//!
//! The TS parts (`servicesStart`, `servicesNetwork`, `servicesLines`, `servicesStubs`,
//! `servicesOut`) share one context, [`Services`]: each part's state is a field, and the part's
//! closures are methods implemented in the part's mirror file.

use super::services_args::RailServicesArgs;
use super::services_network::{services_start, ServicesNetwork, ServicesStart};
use super::services_stubs::ServicesStubs;
use crate::core::{RailService, RailServiceKind, Route, WorldState};
use fmg_js::JsSet;

/// The parts of `deriveRailServices`, in the order they are made.
pub struct Services<'a> {
    pub args: RailServicesArgs<'a>,
    pub start: ServicesStart<'a>,
    pub network: ServicesNetwork,
    pub stubs: ServicesStubs,
}

pub fn derive_rail_services<'a>(
    state: &'a WorldState,
    rail_routes: &'a [&'a Route],
    // Stations that are ports (the planner's water ports: a service may end at a port).
    ports: &'a JsSet<u32>,
) -> Vec<RailService> {
    let args = RailServicesArgs { state, rail_routes, ports };
    let start = services_start(&args);
    if start.stretches.is_empty() {
        return Vec::new();
    }
    let mut svc = Services { args, start, network: ServicesNetwork::default(), stubs: ServicesStubs::default() };
    svc.services_network();
    // `servicesLines` runs its steps on the pairings; its `readLines` is a method.
    svc.services_lines();
    svc.services_stubs();
    let services = svc.services_out();
    // Service kind and trains a day are set by the service-level calculation (placeholder until it lands).
    services
        .into_iter()
        .enumerate()
        .map(|(id, l)| RailService {
            id: id as u32,
            route_ids: l.stretches.iter().map(|&s| svc.start.stretches[s].route.id).collect(),
            station_ids: l.stations,
            kind: RailServiceKind::Passenger,
            trains_per_day: 0.0,
            pattern: None,
            short_workings: None,
            through_portions: None,
        })
        .collect()
}
