//! Port of packages/generator/src/settlement-ontology/rebuild-transport-networks.ts.
//!
//! `generateRoutesAndEconomies`, `completeTransportNetworks`, `rebuildTransportNetworks`.

use super::synthesize_settlement_ontologies::synthesize_settlement_ontologies;
use crate::core::{Route, RouteKey, RouteMedium, WorldState};
use crate::gen::cultures::generate_cultures_spread;
use crate::gen::languages::generate_languages_spread;
use crate::gen::religions::generate_religions;
use crate::gen::routes::polyline_length_meters;
use crate::gen::routes::{generate_routes, GenerateRoutesOpts};
use crate::gen::rural_economy::generate_rural_economy;
use crate::gen::transport_networks::{generate_transport_networks, restore_station_feeders, TransportNetwork, TRANSPORT_NETWORK_ORDER};

/// `generateRoutesAndEconomies(state, opts = {})`.
pub fn generate_routes_and_economies(state: &mut WorldState, opts: GenerateRoutesOpts) {
    generate_routes(state, opts);
    generate_cultures_spread(state);
    generate_religions(state);
    generate_languages_spread(state);
    synthesize_settlement_ontologies(state);
    generate_rural_economy(state);
}

/// Adds rail, airships and teleportation to a world generated without them
/// (`generateWorld(..., { stopBeforeTransport: true })`). The result is the world a one-go
/// `generateWorld` gives; it may be run on a copy of the world (the app does, on another worker).
pub fn complete_transport_networks(state: &mut WorldState) {
    rebuild_transport_networks(state, TransportNetwork::Rail);
}

fn network_of(m: RouteMedium) -> Option<TransportNetwork> {
    match m {
        RouteMedium::Rail => Some(TransportNetwork::Rail),
        RouteMedium::Airship => Some(TransportNetwork::Airship),
        RouteMedium::Teleportation => Some(TransportNetwork::Teleportation),
        _ => None,
    }
}

/// Removes the unpinned routes of `from` and of every network downstream of it
/// (rail -> airship -> teleportation), regenerates those enabled in
/// `state.meta.params.transportTech`, and re-synthesises settlement institutions.
/// Land, sea and river routes are not regenerated, and pinned routes of any medium are kept;
/// the ontology re-run rewrites unpinned routes' pilgrimage and military traffic from sectors that
/// read no transit network, so upstream routes come out unchanged. The result equals a fresh
/// `generateWorld` with the same parameters.
///
/// The TS `routes` shares its route objects with `state.routes` until `state.routes = routes`.
/// Nothing reads `state.routes` between the first change made through `routes` and that
/// assignment (the readers during the stage, e.g. the commodity profiles, run before rail is laid,
/// and the planner works from the routes handed to it), so `routes` holds clones here and
/// `state.routes` keeps the routes before filtering until it is replaced.
pub fn rebuild_transport_networks(state: &mut WorldState, from: TransportNetwork) {
    let start = TRANSPORT_NETWORK_ORDER.iter().position(|&n| n == from).unwrap();
    let rebuilt = &TRANSPORT_NETWORK_ORDER[start..];
    // Cart roads made for stations go back to trail before rail is planned again (they are made anew
    // if rail is still on), so the roads rail reads are the roads as built without it.
    if from == TransportNetwork::Rail {
        restore_station_feeders(&mut state.routes);
    }
    let mut routes: Vec<Route> = state
        .routes
        .iter()
        .filter(|r| r.pinned || !network_of(r.medium).is_some_and(|n| rebuilt.contains(&n)))
        .cloned()
        .collect();
    generate_transport_networks(state, &mut routes, from);
    let radius = state.meta.planet_radius_meters;
    for r in routes.iter_mut() {
        if r.length_meters.is_none() {
            r.length_meters = Some(polyline_length_meters(&r.coordinates, radius));
            r.note_added(RouteKey::length_meters);
        }
    }
    state.routes = routes;
    synthesize_settlement_ontologies(state);
}
