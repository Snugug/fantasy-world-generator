//! Emit sea route (`RoutesEmitSeaRoute`, `pair_key_for`, `new_route`) for routes.

use super::build_safe_sea_coordinates::{sea_lane_coordinates, SeaLaneEnd};
use super::find_sea_path::{polyline_length_meters, NetworkAdj, SeaEdgeSet, SeaPathResult};
use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::sea_network_builder::{add_regional_sea_routes, span_ocean_basins};
use crate::core::{AdministrativeTier, Route, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::land_network::{build_trail_web, LandNetwork};
use crate::gen::road_graph::{
    create_route_search_scratch, get_river_crossing_index, get_route_spatial_cache, half_edge_index, river_threshold_for, RouteSearchScratch,
};
use crate::jsb::{Float32Array, Uint32Array};
use rayon::prelude::*;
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
pub fn new_route(id: u32, medium: RouteMedium, cell_path: Uint32Array, coordinates: crate::jsb::Float32Array, from: i32, to: i32, traffic: RouteTraffic) -> Route {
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
    }
}

/// Sets `r.length_meters`.
pub fn set_route_length(r: &mut Route, meters: f64) {
    r.length_meters = Some(meters);
}

/// A sea route whose lane is still to be drawn: its place in `routes`, the ocean cells it
/// crosses and the settlements it joins.
pub struct PendingSeaLane<'s> {
    route_idx: usize,
    ocean_path: Vec<usize>,
    from: &'s Settlement,
    to: &'s Settlement,
}

pub struct RoutesEmitSeaRoute<'s> {
    pub connected_pairs: FxHashSet<PairKey>,
    /// Sea routes emitted with no coordinates yet; `draw_pending_sea_lanes` fills them in.
    pub pending_sea_lanes: Vec<PendingSeaLane<'s>>,
    pub existing_sea_edges: SeaEdgeSet,
    pub harbor_cache: HarborCache,
    pub harbor_id_set: FxHashSet<u32>,
    pub harbors: Vec<&'s Settlement>,
    pub harbors_by_basin: BTreeMap<i32, Vec<&'s Settlement>>,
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
    /// Records the sea route between `a` and `b` along `sea_result`'s ocean cells. Its lane is
    /// drawn later, by `draw_pending_sea_lanes`: the lane depends only on the cells and the two
    /// harbors, and nothing reads a sea route's coordinates before then.
    pub fn emit_sea_route(&mut self, a: &'s Settlement, b: &'s Settlement, sea_result: &SeaPathResult) {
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

        self.pending_sea_lanes.push(PendingSeaLane {
            route_idx: self.routes.len(),
            ocean_path: sea_result.ocean_path.clone(),
            from: a,
            to: b,
        });
        let id = self.next_route_id;
        self.next_route_id += 1;
        self.routes.push(new_route(
            id,
            RouteMedium::Sea,
            Uint32Array::from(sea_cell_path),
            Float32Array::from(Vec::new()),
            a.id as i32,
            b.id as i32,
            RouteTraffic { trade: 0.85, administrative: 0.25, pilgrimage: 0.2, military: 0.25 },
        ));
        self.connected_pairs.insert(sea_key);
        add_adj(&mut self.sea_network_adj, a.id as i64, b.id as i64, sea_result.length_meters);
    }

    /// Draws the lane of every sea route emitted so far, in parallel. Each lane reads only the
    /// world and its two harbors, so the threads it is drawn on change nothing.
    pub fn draw_pending_sea_lanes(&mut self, state: &WorldState) {
        let pending = std::mem::take(&mut self.pending_sea_lanes);
        for lane in &pending {
            resolve_settlement_harbor(state, lane.from, Some(&mut self.harbor_cache));
            resolve_settlement_harbor(state, lane.to, Some(&mut self.harbor_cache));
        }
        let harbor_cache = &self.harbor_cache;
        let end_at = |s: &'s Settlement| SeaLaneEnd::at_harbor(s, harbor_cache.get(&s.id).and_then(|h| h.as_deref()));
        let jobs: Vec<(&PendingSeaLane, SeaLaneEnd, SeaLaneEnd)> =
            pending.iter().map(|lane| (lane, end_at(lane.from), end_at(lane.to))).collect();
        let drawn: Vec<Float32Array> = jobs
            .par_iter()
            .map_init(crate::memo::MemoScope::enter, |_memo, (lane, from, to)| sea_lane_coordinates(state, &lane.ocean_path, from, to))
            .collect();
        for (lane, coordinates) in pending.iter().zip(drawn) {
            self.routes[lane.route_idx].coordinates = coordinates;
        }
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

/// The pinned routes kept from the previous run, each with its length, and what they connect.
fn pinned_routes_of(state: &WorldState) -> (Vec<Route>, PinnedRouteIndex) {
    let mut routes: Vec<Route> = state.routes.iter().filter(|r| r.pinned).cloned().collect();
    let mut pinned = PinnedRouteIndex::default();
    pinned.index_routes(&mut routes, state.meta.planet_radius_meters);
    (routes, pinned)
}

/// The settlements by administrative tier (capitals first), then id.
fn settlements_by_tier(state: &WorldState) -> Vec<&Settlement> {
    let mut ordered: Vec<&Settlement> = state.settlements.iter().collect();
    ordered.sort_by(|a, b| tier_rank(b.administrative_tier).total_cmp(&tier_rank(a.administrative_tier)).then(a.id.cmp(&b.id)));
    ordered
}

/// Initializes pinned routes, builds the land trail web, resolves coastal harbors, and seeds
/// the primary sea-lane network. Returns the stage's state and the trail web.
///
/// The trail web reads nothing the harbors and the ocean-basin spanning trees write (and the
/// other way round), so it is built on a pool thread while those run here; the regional sea
/// links, which compare against the trail web's distances, follow once both are done.
pub fn routes_emit_sea_route<'s>(state: &'s WorldState) -> (RoutesEmitSeaRoute<'s>, LandNetwork) {
    let (routes, pinned) = pinned_routes_of(state);
    let next_route_id = routes.iter().fold(0u32, |m, r| m.max(r.id)) + 1;
    let river_threshold = river_threshold_for(state);
    let PinnedRouteIndex { existing_sea_edges, connected_pairs, land_network_adj } = pinned;
    // Both sides read these world caches: build them before the work splits.
    let _ = (get_route_spatial_cache(state), get_river_crossing_index(state));
    let mut part = RoutesEmitSeaRoute {
        connected_pairs,
        pending_sea_lanes: Vec::new(),
        existing_sea_edges,
        harbor_cache: HarborCache::default(),
        harbor_id_set: FxHashSet::default(),
        harbors: Vec::new(),
        harbors_by_basin: BTreeMap::new(),
        next_route_id,
        ordered_settlements: settlements_by_tier(state),
        river_threshold,
        route_scratch: create_route_search_scratch(state.mesh.cell_count as usize),
        routes,
        sea_network_adj: NetworkAdj::default(),
        land_network_adj,
    };
    let mut trail_web: Option<LandNetwork> = None;
    rayon::in_place_scope(|scope| {
        // 1. Trail web (§6.4).
        scope.spawn(|_| {
            let _memo = crate::memo::MemoScope::enter();
            trail_web = Some(build_trail_web(state, river_threshold));
        });
        // 2. Maritime sea network + navigable river-estuary shipping.
        let harbor_cache = &mut part.harbor_cache;
        part.harbors =
            part.ordered_settlements.iter().copied().filter(|s| resolve_settlement_harbor(state, s, Some(&mut *harbor_cache)).is_some()).collect();
        part.harbor_id_set = part.harbors.iter().map(|h| h.id).collect();
        span_ocean_basins(state, &mut part);
    });
    let land_network = trail_web.expect("the trail web task ran");
    add_trail_web_links(state, &land_network, &mut part.land_network_adj);
    add_regional_sea_routes(state, &mut part);
    (part, land_network)
}
