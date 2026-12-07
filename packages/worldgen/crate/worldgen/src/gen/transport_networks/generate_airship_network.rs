//! Port of packages/generator/src/transport-networks/generate-airship-network.ts.
//!
//! `generateAirshipNetwork`, `generateTeleportationNetwork`, `generateTransportNetworks`, `STAGES`.

use super::compute_city_metrics::{
    build_bowed_arc_coordinates, build_straight_line_coordinates, compute_city_metrics, endpoints_of,
    generate_rail_network, pair_key, pairs_of, TransportContext, TransportNetwork, TRANSPORT_NETWORK_ORDER,
};
use super::upgrade_station_feeders::shares_road_component_with_another;
use crate::core::{AdministrativeTier, RailService, Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::land_routes::road_components;
use crate::gen::rail::report::RailReports;
use crate::gen::road_graph::compute_dry_land_components;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::jsb::Uint32Array;
use fmg_js::sort::sort_by;

fn new_route(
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

/// Airship skyways (`'airship'`, surface: null, 20-vertex bowed arcs ~8% of chord).
/// - Skyports (owner's rule, §6.9): only at a settlement with a rail station; with rail switched
///   off, only at a settlement sharing a road component with at least one other settlement. No
///   fallback hands skyports out otherwise.
/// - Routing: pure point-to-point luxury gravity model across vast distances.
fn generate_airship_network(state: &WorldState, routes: &mut Vec<Route>, ctx: &mut TransportContext) {
    let meta = &state.meta;
    if state.settlements.len() < 4 {
        return;
    }
    let land_comp = &ctx.land_comp;
    let diag_meters = ctx.diag_meters;
    let city_metrics = &ctx.city_metrics;
    let rail_connected_set = endpoints_of(routes.iter(), RouteMedium::Rail);
    let mut connected_pairs = pairs_of(routes, RouteMedium::Airship);

    let min_catchment_spacing = diag_meters * 0.085;
    let on_shared_road = shares_road_component_with_another(&ctx.road_component_of);
    let meets_skyport_hierarchy = |s: &Settlement| -> bool {
        if ctx.tech.rail {
            rail_connected_set.contains(&(s.id as i32))
        } else {
            on_shared_road.call(s.id)
        }
    };

    let mut major_skyport_candidates: Vec<&Settlement> = ctx
        .ordered_settlements
        .iter()
        .copied()
        .filter(|s| {
            if s.administrative_tier != AdministrativeTier::Capital && s.administrative_tier != AdministrativeTier::Provincial {
                return false;
            }
            if !meets_skyport_hierarchy(s) {
                return false;
            }
            let m = &city_metrics[&s.id];
            s.administrative_tier == AdministrativeTier::Capital || (m.est_pop >= 15_000.0 && m.est_wealth >= 0.52)
        })
        .collect();
    sort_by(&mut major_skyport_candidates, |a, b| {
        let d = city_metrics[&b.id].mass - city_metrics[&a.id].mass;
        if fmg_js::truthy(d) {
            d
        } else {
            a.id as f64 - b.id as f64
        }
    });

    let mut major_skyports: Vec<&Settlement> = Vec::new();
    let max_skyports = fmg_js::max(4.0, fmg_js::min(9.0, (state.polities.len() as f64 * 1.05).ceil())) as usize;
    for cand in major_skyport_candidates {
        if major_skyports.len() >= max_skyports {
            break;
        }
        let cannibalized = major_skyports.iter().any(|existing| {
            haversine_meters(cand.lon, cand.lat, existing.lon, existing.lat, meta.planet_radius_meters) < min_catchment_spacing
        });
        if !cannibalized {
            major_skyports.push(cand);
        }
    }

    struct SkywayGravityPair<'s> {
        a: &'s Settlement,
        b: &'s Settlement,
        gravity: f64,
    }
    let mut gravity_pairs: Vec<SkywayGravityPair> = Vec::new();
    for i in 0..major_skyports.len() {
        let a = major_skyports[i];
        let ma = &city_metrics[&a.id];
        let comp_a = land_comp[a.cell_id as usize];
        for j in i + 1..major_skyports.len() {
            let b = major_skyports[j];
            let mb = &city_metrics[&b.id];
            let comp_b = land_comp[b.cell_id as usize];
            let dist = haversine_meters(a.lon, a.lat, b.lon, b.lat, meta.planet_radius_meters);
            let crosses_sea_or_unrailed = comp_a != comp_b
                || !(rail_connected_set.contains(&(a.id as i32)) && rail_connected_set.contains(&(b.id as i32)));

            // Minimum stage-length threshold: airships cross vast distances, not short carriage/train hops!
            let min_stage_dist = if crosses_sea_or_unrailed { diag_meters * 0.11 } else { diag_meters * 0.18 };
            if dist < min_stage_dist && major_skyports.len() >= 5 {
                continue;
            }

            let norm_d = fmg_js::max(0.12, dist / fmg_js::max(1.0, diag_meters));
            // Long-haul utility peaks across 25%..85% of map diagonal, with gentle d^-0.30 distance friction
            let stage_factor = if norm_d < 0.22 {
                0.55 + (norm_d / 0.22) * 0.45
            } else {
                fmg_js::math::pow(norm_d / 0.35, -0.30)
            };
            let barrier_bonus = if comp_a != comp_b {
                1.38
            } else if crosses_sea_or_unrailed {
                1.18
            } else {
                1.0
            };

            let gravity = ma.mass * mb.mass * stage_factor * barrier_bonus;
            gravity_pairs.push(SkywayGravityPair { a, b, gravity });
        }
    }

    // Fallback if all skyports clustered on a tiny island < minStageDist
    if gravity_pairs.len() < 3 {
        for i in 0..major_skyports.len() {
            for j in i + 1..major_skyports.len() {
                let a = major_skyports[i];
                let b = major_skyports[j];
                if !gravity_pairs.iter().any(|p| p.a.id == a.id && p.b.id == b.id) {
                    let d = haversine_meters(a.lon, a.lat, b.lon, b.lat, meta.planet_radius_meters);
                    gravity_pairs.push(SkywayGravityPair {
                        a,
                        b,
                        gravity: city_metrics[&a.id].mass * city_metrics[&b.id].mass * (d / fmg_js::max(1.0, diag_meters)),
                    });
                }
            }
        }
    }

    sort_by(&mut gravity_pairs, |x, y| {
        let d = y.gravity - x.gravity;
        if fmg_js::truthy(d) {
            return d;
        }
        let d = x.a.id as f64 - y.a.id as f64;
        if fmg_js::truthy(d) {
            return d;
        }
        x.b.id as f64 - y.b.id as f64
    });

    // Select all pairs whose bilateral wealth×size×distance gravity meets the viability threshold
    let top_gravity = gravity_pairs.first().map_or(1.0, |p| p.gravity);
    let viability_threshold = top_gravity * 0.34;
    let min_routes = gravity_pairs.len().min(3);
    let max_routes = 6usize.max(18usize.min(major_skyports.len() * 2));

    let mut air_count = 0usize;
    for (idx, p) in gravity_pairs.iter().enumerate() {
        let (a, b, gravity) = (p.a, p.b, p.gravity);
        if air_count >= max_routes {
            break;
        }
        if idx >= min_routes && gravity < viability_threshold {
            break;
        }

        let air_key = pair_key(a.id as i32, b.id as i32);
        if connected_pairs.contains(&air_key) {
            continue;
        }

        let coords = build_bowed_arc_coordinates(a, b, 0.08, &meta.bounds, 20);
        let id = ctx.next_route_id;
        ctx.next_route_id += 1;
        routes.push(new_route(
            id,
            RouteMedium::Airship,
            a,
            b,
            coords,
            RouteTraffic { trade: 0.2, administrative: 0.75, pilgrimage: 0.3, military: 0.45 },
        ));
        connected_pairs.insert(air_key);
        air_count += 1;
    }
}

/// Arcane teleportation (`'teleportation'`, surface: null, straight Mercator ley lines).
/// - Every polity capital receives a circle connected directly to every other capital (K_n).
/// - Non-capital additions (only on tiny <3-polity worlds) come from skyport / rail cities first.
/// - Explicitly NOT trade routes (`trade: 0`).
fn generate_teleportation_network(state: &WorldState, routes: &mut Vec<Route>, ctx: &mut TransportContext) {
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
            routes.push(new_route(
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

fn tier_rank(t: AdministrativeTier) -> f64 {
    match t {
        AdministrativeTier::Capital => 3.0,
        AdministrativeTier::Provincial => 2.0,
        AdministrativeTier::Municipal => 1.0,
        _ => 0.0,
    }
}

/// Appends to `routes` the unpinned routes of `from` and of every network downstream of it whose
/// `transportTech` toggle is on. `routes` must already hold the land, sea and river routes and
/// every pinned route, and no unpinned route of `from` or later. Ids continue from the largest id
/// in `routes`; everything is derived from the state and `routes`, so a fresh generation and a
/// rebuild over the same settlements produce the same routes.
///
/// The state is only read while the networks are made (`state.routes` keeps what the caller had
/// in it, as in the TS); `state.railServices` is set at the end.
pub fn generate_transport_networks(state: &mut WorldState, routes: &mut Vec<Route>, from: TransportNetwork) {
    let rail_services: Option<Vec<RailService>> = {
        let state: &WorldState = state;
        let mut ordered_settlements: Vec<&Settlement> = state.settlements.iter().collect();
        sort_by(&mut ordered_settlements, |a, b| {
            let d = tier_rank(b.administrative_tier) - tier_rank(a.administrative_tier);
            if fmg_js::truthy(d) {
                d
            } else {
                a.id as f64 - b.id as f64
            }
        });
        let land_comp = compute_dry_land_components(state);
        let bounds = &state.meta.bounds;
        let planet_radius_meters = state.meta.planet_radius_meters;
        let city_metrics = compute_city_metrics(state, &ordered_settlements, &land_comp);
        let road_component_of = road_components(state, routes);
        let mut next_route_id = 0u32;
        for r in routes.iter() {
            next_route_id = next_route_id.max(r.id);
        }
        let mut ctx = TransportContext {
            // A world saved before a setting existed takes its default (the decoded params are whole).
            tech: state.meta.params.transport_tech.clone(),
            ordered_settlements,
            land_comp,
            road_component_of,
            diag_meters: haversine_meters(
                bounds.min_lon,
                bounds.min_lat,
                bounds.max_lon,
                bounds.max_lat,
                planet_radius_meters,
            ),
            city_metrics,
            next_route_id: next_route_id + 1,
            rail_reports: RailReports::default(),
            ground: TerrainGround::new(),
        };
        let start = TRANSPORT_NETWORK_ORDER.iter().position(|&n| n == from).unwrap();
        let mut rail_services: Option<Vec<RailService>> = None;
        for &network in &TRANSPORT_NETWORK_ORDER[start..] {
            // Train services are made with the rail; none when rail is off.
            if network == TransportNetwork::Rail {
                rail_services = Some(Vec::new());
            }
            match network {
                TransportNetwork::Rail => {
                    if ctx.tech.rail {
                        if let Some(s) = generate_rail_network(state, routes, &mut ctx) {
                            rail_services = Some(s);
                        }
                    }
                }
                TransportNetwork::Airship => {
                    if ctx.tech.airship {
                        generate_airship_network(state, routes, &mut ctx);
                    }
                }
                TransportNetwork::Teleportation => {
                    if ctx.tech.teleportation {
                        generate_teleportation_network(state, routes, &mut ctx);
                    }
                }
            }
        }
        rail_services
    };
    if let Some(s) = rail_services {
        state.rail_services = Some(s);
    }
}
