//! Arcane teleportation network (`'teleportation'`) and shared point-to-point route builder
//! extracted from `generate_airship_network.rs`.

use super::compute_city_metrics::{
    build_straight_line_coordinates, endpoints_of, pair_key, pairs_of, TransportContext,
};
use crate::core::{AdministrativeTier, Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use fmg_js::jsb::Uint32Array;
use fmg_js::sort::sort_by;

pub(super) fn new_transport_route(
    id: u32,
    medium: RouteMedium,
    a: &Settlement,
    b: &Settlement,
    coordinates: fmg_js::jsb::Float32Array,
    traffic: RouteTraffic,
) -> Route {
    Route {
        id,
        medium,
        surface: None,
        cell_path: Uint32Array::from(vec![a.cell_id, b.cell_id]),
        coordinates,
        tunnel_spans: None,
        shared_spans: None,
        bridge_spans: None,
        ferry_spans: None,
        from_settlement_id: a.id as i32,
        to_settlement_id: b.id as i32,
        to_rural_site_id: None,
        traffic,
        pinned: false,
        length_meters: None,
        surface_before_rail: None,
        key_order: Vec::new(),
    }
}

/// Arcane teleportation (`'teleportation'`, surface: null, straight Mercator ley lines).
/// - Every polity capital receives a circle connected directly to every other capital (K_n).
/// - Non-capital additions (only on tiny <3-polity worlds) come from skyport / rail cities first.
/// - Explicitly NOT trade routes (`trade: 0`).
pub(super) fn generate_teleportation_network(state: &WorldState, routes: &mut Vec<Route>, ctx: &mut TransportContext) {
    if state.settlements.len() < 3 {
        return;
    }
    let city_metrics = &ctx.city_metrics;
    let ordered_settlements = &ctx.ordered_settlements;
    let rail_connected_set = endpoints_of(routes.iter(), RouteMedium::Rail);
    let skyport_connected_set = endpoints_of(routes.iter(), RouteMedium::Airship);
    let mut connected_pairs = pairs_of(routes, RouteMedium::Teleportation);

    let mut arcane_seats: Vec<&Settlement> =
        ordered_settlements.iter().copied().filter(|s| s.administrative_tier == AdministrativeTier::Capital).collect();
    // On tiny <3-polity worlds, supplement strictly from top Major Skyport / rail cities
    let want = 3usize.min(ordered_settlements.len());
    if arcane_seats.len() < want {
        let mut skyport_ranked: Vec<&Settlement> = ordered_settlements
            .iter()
            .copied()
            .filter(|s| skyport_connected_set.contains(&(s.id as i32)) || rail_connected_set.contains(&(s.id as i32)))
            .collect();
        sort_by(&mut skyport_ranked, |a, b| {
            let d = city_metrics[&b.id].mass - city_metrics[&a.id].mass;
            if fmg_js::truthy(d) {
                d
            } else {
                a.id as f64 - b.id as f64
            }
        });
        for s in skyport_ranked.iter().copied().chain(ordered_settlements.iter().copied()) {
            if arcane_seats.len() >= want {
                break;
            }
            if !arcane_seats.iter().any(|x| x.id == s.id) {
                arcane_seats.push(s);
            }
        }
    }

    // Every circle connects directly via straight Mercator ley line to every other circle
    for i in 0..arcane_seats.len() {
        for j in i + 1..arcane_seats.len() {
            let a = arcane_seats[i];
            let b = arcane_seats[j];
            let tele_key = pair_key(a.id as i32, b.id as i32);
            if connected_pairs.contains(&tele_key) {
                continue;
            }

            let coords = build_straight_line_coordinates(a, b, 16);
            let id = ctx.next_route_id;
            ctx.next_route_id += 1;
            routes.push(new_transport_route(
                id,
                RouteMedium::Teleportation,
                a,
                b,
                coords,
                RouteTraffic { trade: 0.0, administrative: 0.9, pilgrimage: 0.55, military: 0.65 },
            ));
            connected_pairs.insert(tele_key);
        }
    }
}
