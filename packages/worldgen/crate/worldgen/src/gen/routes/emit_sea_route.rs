//! Port of packages/generator/src/routes/emit-sea-route.ts.
//!
//! `routesEmitSeaRoute` returns the shared working state of `generateRoutes` (its parts take it
//! apart); here that is the struct [`RoutesEmitSeaRoute`], whose `emit_sea_route` method is the
//! TS closure of the same name.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates;
use super::find_sea_path::{polyline_length_meters, NetworkAdj, SeaEdgeSet, SeaPathResult};
use super::generate_routes_args::GenerateRoutesArgs;
use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::sea_network_builder::build_sea_network_routes;
use crate::core::{AdministrativeTier, Route, RouteKey, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::land_network::{build_trail_web, LandNetwork};
use crate::gen::road_graph::{create_route_search_scratch, get_route_spatial_cache, half_edge_index, river_threshold_for, RouteSearchScratch};
use fmg_js::jsb::{Float32Array, Uint32Array};
use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

/// `pairKeyFor(medium, idA, idB)` = `` `${medium}:${low}-${high}` ``.
pub type PairKey = (RouteMedium, i64, i64);

pub fn pair_key_for(medium: RouteMedium, id_a: i64, id_b: i64) -> PairKey {
    (medium, id_a.min(id_b), id_a.max(id_b))
}

fn add_adj(adj: &mut NetworkAdj, id_a: i64, id_b: i64, dist: f64) {
    adj.entry(id_a).or_default().push((id_b, dist));
    adj.entry(id_b).or_default().push((id_a, dist));
}

/// A new (unpinned) route as the generator creates it: keys in declaration order, no
/// `lengthMeters` yet.
#[allow(clippy::too_many_arguments)]
pub fn new_route(id: u32, medium: RouteMedium, cell_path: Uint32Array, coordinates: fmg_js::jsb::Float32Array, from: i32, to: i32, traffic: RouteTraffic) -> Route {
    Route {
        id,
        medium,
        surface: None,
        cell_path,
        coordinates,
        tunnel_spans: None,
        shared_spans: None,
        bridge_spans: None,
        ferry_spans: None,
        from_settlement_id: from,
        to_settlement_id: to,
        to_rural_site_id: None,
        traffic,
        pinned: false,
        length_meters: None,
        surface_before_rail: None,
        key_order: Vec::new(),
    }
}

/// `r.lengthMeters = x` on a route that has no `lengthMeters` yet (the key goes last).
pub fn set_route_length(r: &mut Route, meters: f64) {
    r.length_meters = Some(meters);
    r.note_added(RouteKey::length_meters);
}

pub struct RoutesEmitSeaRoute<'s> {
    pub connected_pairs: FxHashSet<PairKey>,
    pub existing_sea_edges: SeaEdgeSet,
    pub harbor_cache: HarborCache,
    pub harbor_id_set: FxHashSet<u32>,
    pub harbors: Vec<&'s Settlement>,
    pub harbors_by_basin: BTreeMap<i32, Vec<&'s Settlement>>,
    pub land_network: LandNetwork,
    /// `nextRouteId.now`.
    pub next_route_id: u32,
    pub ordered_settlements: Vec<&'s Settlement>,
    pub river_threshold: f64,
    pub route_scratch: RouteSearchScratch,
    pub routes: Vec<Route>,
    pub sea_network_adj: NetworkAdj,
    pub land_network_adj: NetworkAdj,
}

impl<'s> RoutesEmitSeaRoute<'s> {
    pub fn emit_sea_route(&mut self, state: &'s WorldState, a: &'s Settlement, b: &'s Settlement, sea_result: &SeaPathResult) {
        let sea_key = pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64);
        if self.connected_pairs.contains(&sea_key) {
            return;
        }
        for k in 0..sea_result.ocean_path.len().saturating_sub(1) {
            let u = sea_result.ocean_path[k];
            let v = sea_result.ocean_path[k + 1];
            self.existing_sea_edges.insert(if u < v { (u, v) } else { (v, u) });
        }
        let mut sea_cell_path = vec![0u32; sea_result.ocean_path.len() + 2];
        sea_cell_path[0] = a.cell_id;
        for (k, &c) in sea_result.ocean_path.iter().enumerate() {
            sea_cell_path[k + 1] = c as u32;
        }
        let last = sea_cell_path.len() - 1;
        sea_cell_path[last] = b.cell_id;

        let coords = build_safe_sea_coordinates(state, &sea_result.ocean_path, a, b, None, None, Some(&mut self.harbor_cache));
        let id = self.next_route_id;
        self.next_route_id += 1;
        self.routes.push(new_route(
            id,
            RouteMedium::Sea,
            Uint32Array::from(sea_cell_path),
            coords,
            a.id as i32,
            b.id as i32,
            RouteTraffic { trade: 0.85, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
        ));
        self.connected_pairs.insert(sea_key);
        add_adj(&mut self.sea_network_adj, a.id as i64, b.id as i64, sea_result.length_meters);
    }

    /// Appends a new river route between two settlements and marks the pair as connected.
    pub fn push_river_route(&mut self, from: &Settlement, to: &Settlement, coords: Vec<f32>, traffic: RouteTraffic) {
        let id = self.next_route_id;
        self.next_route_id += 1;
        self.routes.push(new_route(
            id,
            RouteMedium::River,
            Uint32Array::from(vec![from.cell_id, to.cell_id]),
            Float32Array::from(coords),
            from.id as i32,
            to.id as i32,
            traffic,
        ));
        self.connected_pairs.insert(pair_key_for(RouteMedium::River, from.id as i64, to.id as i64));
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

/// What the pinned routes kept from the previous run already connect.
#[derive(Default)]
struct PinnedRouteIndex {
    existing_sea_edges: SeaEdgeSet,
    connected_pairs: FxHashSet<PairKey>,
    land_network_adj: NetworkAdj,
}

impl PinnedRouteIndex {
    /// Gives each pinned route its length and records its settlement pair, land link and sea lanes.
    fn index_routes(&mut self, routes: &mut [Route], planet_radius_meters: f64) {
        for r in routes.iter_mut() {
            if r.length_meters.is_none() {
                let len = polyline_length_meters(&r.coordinates, planet_radius_meters);
                set_route_length(r, len);
            }
            self.connected_pairs.insert(pair_key_for(r.medium, r.from_settlement_id as i64, r.to_settlement_id as i64));
            if r.medium == RouteMedium::Land {
                add_adj(
                    &mut self.land_network_adj,
                    r.from_settlement_id as i64,
                    r.to_settlement_id as i64,
                    polyline_length_meters(&r.coordinates, planet_radius_meters),
                );
            } else if r.medium == RouteMedium::Sea {
                let mut i = 1;
                while (i as i64) < r.cell_path.len() as i64 - 2 {
                    let u = r.cell_path[i] as usize;
                    let v = r.cell_path[i + 1] as usize;
                    self.existing_sea_edges.insert(if u < v { (u, v) } else { (v, u) });
                    i += 1;
                }
            }
        }
    }
}

/// Adds every trail-web link to the land adjacency, weighted by its length along the mesh.
fn add_trail_web_links(state: &WorldState, land_network: &LandNetwork, land_network_adj: &mut NetworkAdj) {
    let spatial = get_route_spatial_cache(state);
    let half_edge_meters = &spatial.half_edge_dist_meters;
    for link in &land_network.links {
        let mut meters = 0.0;
        for k in 0..link.cells.len().saturating_sub(1) {
            meters += half_edge_meters[half_edge_index(state, link.cells[k], link.cells[k + 1])] as f64;
        }
        add_adj(land_network_adj, link.from_settlement_id as i64, link.to_settlement_id as i64, meters);
    }
}

/// Part of `generateRoutes`: `meta`, `mesh`, `settlements`, `routes`, `nextRouteId`,
/// `riverThreshold` and what goes with them.
pub fn routes_emit_sea_route<'s>(args: &GenerateRoutesArgs<'s>) -> RoutesEmitSeaRoute<'s> {
    let state: &'s WorldState = args.state;
    let meta = &state.meta;
    let mesh = &state.mesh;
    let settlements = &state.settlements;
    let mut routes: Vec<Route> = state.routes.iter().filter(|r| r.pinned).cloned().collect();
    let next_route_id = routes.iter().fold(0u32, |m, r| m.max(r.id)) + 1;
    let river_threshold = river_threshold_for(state);
    let route_scratch = create_route_search_scratch(mesh.cell_count as usize);
    let mut pinned = PinnedRouteIndex::default();
    pinned.index_routes(&mut routes, meta.planet_radius_meters);
    let PinnedRouteIndex { existing_sea_edges, connected_pairs, mut land_network_adj } = pinned;
    let mut ordered_settlements: Vec<&'s Settlement> = settlements.iter().collect();
    ordered_settlements.sort_by(|a, b| tier_rank(b.administrative_tier).total_cmp(&tier_rank(a.administrative_tier)).then(a.id.cmp(&b.id)));
    // 1. Trail web (§6.4).
    let land_network = build_trail_web(state, river_threshold);
    add_trail_web_links(state, &land_network, &mut land_network_adj);
    // 2. Maritime sea network + navigable river-estuary shipping.
    let mut harbor_cache: HarborCache = HarborCache::default();
    let harbors: Vec<&'s Settlement> =
        ordered_settlements.iter().copied().filter(|s| resolve_settlement_harbor(state, s, Some(&mut harbor_cache)).is_some()).collect();
    let harbor_id_set: FxHashSet<u32> = harbors.iter().map(|h| h.id).collect();

    let mut part = RoutesEmitSeaRoute {
        connected_pairs,
        existing_sea_edges,
        harbor_cache,
        harbor_id_set,
        harbors,
        harbors_by_basin: BTreeMap::new(),
        land_network,
        next_route_id,
        ordered_settlements,
        river_threshold,
        route_scratch,
        routes: std::mem::take(&mut routes),
        sea_network_adj: NetworkAdj::default(),
        land_network_adj,
    };

    build_sea_network_routes(state, &mut part);
    part
}
