//! Port of packages/generator/src/routes/water-lanes.ts.

use super::emit_sea_route::set_route_length;
use super::find_sea_path::polyline_length_meters;
use super::generate_routes_args::GenerateRoutesOpts;
use crate::core::{Route, RouteMedium, WorldState};
use crate::gen::economy_trade::TransportMode;
use crate::gen::land_network::LandNetwork;
use crate::gen::land_routes::{apply_water_lane_traffic, emit_land_routes, record_road_economy};
use crate::gen::road_economy::{run_road_economy, WaterLane};

/// The parts of `RoutesEmitSeaRoute` this step reads, owned (they outlive the read borrow).
pub struct WaterLanesInput {
    pub land_network: LandNetwork,
    pub next_route_id: u32,
    pub river_threshold: f64,
    pub routes: Vec<Route>,
}

pub fn routes_water_lanes(state: &mut WorldState, opts: GenerateRoutesOpts, input: WaterLanesInput) {
    let WaterLanesInput { land_network, mut next_route_id, river_threshold, mut routes } = input;
    let radius = state.meta.planet_radius_meters;
    let memo = crate::memo::MemoScope::enter();
    let mut water_lanes: Vec<WaterLane> = Vec::new();
    for r in &routes {
        if r.medium != RouteMedium::Sea && r.medium != RouteMedium::River {
            continue;
        }
        water_lanes.push(WaterLane {
            from_settlement_id: r.from_settlement_id,
            to_settlement_id: r.to_settlement_id,
            length_km: r.length_meters.unwrap_or_else(|| polyline_length_meters(&r.coordinates, radius)) / 1000.0,
            mode: if r.medium == RouteMedium::Sea { TransportMode::Sea } else { TransportMode::River },
        });
    }
    let road_economy = run_road_economy(state, land_network, &water_lanes, river_threshold);
    record_road_economy(state, &road_economy);
    let (land_routes, busiest_tonnes) = emit_land_routes(state, &road_economy, next_route_id);
    for r in land_routes {
        next_route_id = next_route_id.max(r.id + 1);
        routes.push(r);
    }
    apply_water_lane_traffic(&mut routes, &road_economy, busiest_tonnes);
    // The transport stage below may reshape the world: no memo across it.
    drop(memo);
    if opts.transport != Some(false) {
        // Rail, airships and teleportation follow the roads and the transport-tech toggles (§6.9). A caller
        // may leave them for later (`completeTransportNetworks`), to show the world before rail is planned.
        crate::gen::transport_networks::generate_transport_networks(
            state,
            &mut routes,
            crate::gen::transport_networks::TransportNetwork::Rail,
        );
    }
    for r in routes.iter_mut() {
        if r.length_meters.is_none() {
            let len = polyline_length_meters(&r.coordinates, radius);
            set_route_length(r, len);
        }
    }
    let _ = next_route_id;
    state.routes = routes;
}
