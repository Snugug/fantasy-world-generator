//! Upgrade station feeders (`PathKm`, `SharesRoadComponentWithAnother`, `upgrade_station_feeders`, `set_surface_before_rail`) for transport networks.

use super::compute_city_metrics::endpoints_of;
use crate::core::geo::haversine_meters;
use crate::core::{LandRouteSurface, MeshGraph, Route, RouteMedium, WorldState};
use crate::gen::economy_trade::{decide_cart_upgrades, mode_cost_per_tonne_km, TransportMode, UpgradeCandidate, UpgradeTier};
use crate::gen::land_network::build_cost;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::RailReports;
use crate::gen::road_graph::{get_route_spatial_cache, river_threshold_for, RouteSpatialCache};
use rustc_hash::FxHashMap;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// Kilometres along cell paths on the planet, reusing precomputed half-edge distances when adjacent.
pub(super) struct PathKm<'m> {
    pub(super) mesh: &'m MeshGraph,
    pub(super) r_m: f64,
    pub(super) spatial: Arc<RouteSpatialCache>,
}

impl<'m> PathKm<'m> {
    pub(super) fn new(state: &'m WorldState) -> Self {
        Self { mesh: &state.mesh, r_m: state.meta.planet_radius_meters, spatial: get_route_spatial_cache(state) }
    }

    pub(super) fn step_km(&self, u: u32, v: u32) -> f64 {
        let mesh = self.mesh;
        let (s, e) = (mesh.cell_neighbor_offsets[u as usize] as usize, mesh.cell_neighbor_offsets[u as usize + 1] as usize);
        for i in s..e {
            if mesh.cell_neighbor_ids[i] == v {
                return self.spatial.half_edge_dist_meters[i] as f64 / 1000.0;
            }
        }
        haversine_meters(
            mesh.cell_lon[u as usize] as f64,
            mesh.cell_lat[u as usize] as f64,
            mesh.cell_lon[v as usize] as f64,
            mesh.cell_lat[v as usize] as f64,
            self.r_m,
        ) / 1000.0
    }

    pub(super) fn route_km(&self, r: &Route) -> f64 {
        let mut km = 0.0;
        let p = &r.cell_path;
        let mut k = 0;
        while k + 1 < p.len() {
            km += self.step_km(p[k], p[k + 1]);
            k += 1;
        }
        km
    }
}

#[derive(Clone, Copy)]
struct CartEdge {
    to: u32,
    km: f64,
    route: u32,
}

/// The cart-or-better road graph, to keep station feeders from making a road redundant or closing
/// a small loop (the road network's own rules, land-network invariants 7 and the loop rule).
struct CartNetwork<'m> {
    path: PathKm<'m>,
    adj: FxHashMap<u32, Vec<CartEdge>>,
    /// The smallest loop allowed: seven median steps of a land route, and a bit.
    perimeter: f64,
    /// `new Map(routes.map((r) => [r.id, r]))`: the last route of an id wins.
    by_id: FxHashMap<u32, usize>,
}

fn add_edges(adj: &mut FxHashMap<u32, Vec<CartEdge>>, path: &PathKm<'_>, r: &Route) {
    let p = &r.cell_path;
    let mut k = 0;
    while k + 1 < p.len() {
        let u = p[k];
        let v = p[k + 1];
        let km = path.step_km(u, v);
        adj.entry(u).or_default().push(CartEdge { to: v, km, route: r.id });
        adj.entry(v).or_default().push(CartEdge { to: u, km, route: r.id });
        k += 1;
    }
}

impl<'m> CartNetwork<'m> {
    fn new(path: PathKm<'m>, routes: &[Route]) -> Self {
        let is_road = |r: &&Route| r.medium == RouteMedium::Land && r.to_rural_site_id.is_none();
        let mut steps: Vec<f64> = Vec::new();
        for r in routes.iter().filter(is_road) {
            let p = &r.cell_path;
            let mut i = 0;
            while i + 1 < p.len() {
                steps.push(path.step_km(p[i], p[i + 1]));
                i += 1;
            }
        }
        steps.sort_by(f64::total_cmp);
        let perimeter = if !steps.is_empty() { 7.0 * 1.15 * steps[steps.len() >> 1] } else { 0.0 };
        let mut adj: FxHashMap<u32, Vec<CartEdge>> = FxHashMap::default();
        for r in routes.iter().filter(is_road).filter(|r| r.surface != Some(LandRouteSurface::Trail)) {
            add_edges(&mut adj, &path, r);
        }
        let by_id = routes.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
        CartNetwork { path, adj, perimeter, by_id }
    }

    /// Shortest cart-or-better way from a to b avoiding route `skip` (and using `extra`), up to `limit` km; with the routes on it.
    fn way(&self, a: u32, b: u32, skip: u32, limit: f64, extra: Option<&Route>) -> (f64, Vec<u32>) {
        let mut d: FxHashMap<u32, f64> = FxHashMap::default();
        d.insert(a, 0.0);
        let mut via: FxHashMap<u32, (u32, u32)> = FxHashMap::default();
        let mut heap = MinHeap::new();
        heap.push(a, 0.0);
        let mut extra_adj: FxHashMap<u32, Vec<CartEdge>> = FxHashMap::default();
        if let Some(extra) = extra {
            add_edges(&mut extra_adj, &self.path, extra);
        }
        const NONE: &[CartEdge] = &[];
        while heap.size() > 0 {
            let (c, key) = heap.pop().unwrap();
            if key > d[&c] || key > limit {
                continue;
            }
            if c == b {
                return (key, routes_on_way(&via, a, b));
            }
            let first = self.adj.get(&c).map_or(NONE, |v| v.as_slice());
            let second = extra_adj.get(&c).map_or(NONE, |v| v.as_slice());
            for e in first.iter().chain(second.iter()) {
                if e.route == skip {
                    continue;
                }
                let nd = key + e.km;
                if nd < d.get(&e.to).copied().unwrap_or(f64::INFINITY) && nd <= limit {
                    d.insert(e.to, nd);
                    via.insert(e.to, (c, e.route));
                    heap.push(e.to, nd);
                }
            }
        }
        (f64::INFINITY, Vec::new())
    }

    /// Whether making `r` a cart road keeps every cart-or-better road needed and closes no small loop.
    fn feeder_fits(&self, routes: &[Route], r: &Route) -> bool {
        let a = r.cell_path[0];
        let b = r.cell_path[r.cell_path.len() - 1];
        let len = self.path.route_km(r);
        let way = self.way(a, b, r.id, f64::max(1.25 * len, self.perimeter), None);
        if way.0 <= 1.25 * len || way.0 + len < self.perimeter {
            return false;
        }
        // Nor may it make a road on the way it parallels redundant.
        let wide = self.way(a, b, r.id, 4.0 * len + self.perimeter, None);
        for id in wide.1 {
            let e = &routes[self.by_id[&id]];
            let elen = self.path.route_km(e);
            let alt = self.way(e.cell_path[0], e.cell_path[e.cell_path.len() - 1], e.id, 1.25 * elen, Some(r));
            if alt.0 <= 1.25 * elen {
                return false;
            }
        }
        true
    }
}

/// The routes on the way found back from `b` to `a`: `[...new Set(rs)]`, first occurrences, in order.
fn routes_on_way(via: &FxHashMap<u32, (u32, u32)>, a: u32, b: u32) -> Vec<u32> {
    let mut rs: Vec<u32> = Vec::new();
    let mut x = b;
    while x != a {
        let (from, route) = via[&x];
        rs.push(route);
        x = from;
    }
    let mut uniq: Vec<u32> = Vec::with_capacity(rs.len());
    for id in rs {
        if !uniq.contains(&id) {
            uniq.push(id);
        }
    }
    uniq
}

/// What judging a trail out of a station reads.
struct FeederJudge<'a> {
    state: &'a WorldState,
    station_ids: &'a BTreeSet<i32>,
    river_threshold: f64,
    trail_cost: f64,
    cart_cost: f64,
}

impl FeederJudge<'_> {
    /// The trail's length and the cost of building it up to a cart road.
    fn length_and_build_cost(&self, r: &Route, path: &PathKm<'_>) -> (f64, f64) {
        let mesh = &self.state.mesh;
        let (mut km, mut build) = (0.0, 0.0);
        let p = &r.cell_path;
        let mut i = 0;
        while i + 1 < p.len() {
            let (u, v) = (p[i], p[i + 1]);
            km += path.step_km(u, v);
            let mut he: i64 = -1;
            for k in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
                if mesh.cell_neighbor_ids[k as usize] == v {
                    he = k as i64;
                }
            }
            build += if he >= 0 {
                build_cost(self.state, u as usize, v as usize, he as usize, LandRouteSurface::UnpavedRoad, self.river_threshold)
            } else {
                f64::INFINITY
            };
            i += 1;
        }
        (km, build)
    }

    /// The tonnes a trail out of a station would carry to rail, when they pay for a cart road.
    fn feeder_tonnes(&self, r: &Route, path: &PathKm<'_>, reports: &mut RailReports) -> Option<f64> {
        let mut ends: Vec<(i32, i32)> = Vec::with_capacity(2);
        if self.station_ids.contains(&r.from_settlement_id) {
            ends.push((r.from_settlement_id, r.to_settlement_id));
        }
        if self.station_ids.contains(&r.to_settlement_id) {
            ends.push((r.to_settlement_id, r.from_settlement_id));
        }
        if ends.is_empty() {
            return None;
        }
        let (km, build) = self.length_and_build_cost(r, path);
        // The goods pay the trail to the station before they go by rail.
        let mut tonnes = 0.0;
        for &(station, other) in &ends {
            // `railFeederTonnesFor(state)`: `() => 0` when no plan reached planBuilt.
            tonnes += match reports.feeder_tonnes.as_mut() {
                Some(f) => f.call(self.state, station as u32, other as u32, km * self.trail_cost),
                None => 0.0,
            };
        }
        if tonnes <= 0.0 || tonnes.is_nan() {
            return None;
        }
        let mut build_cost_by_polity: BTreeMap<u32, f64> = BTreeMap::new();
        build_cost_by_polity.insert(0, build);
        let decisions = decide_cart_upgrades(&[UpgradeCandidate {
            link_id: r.id,
            tier: UpgradeTier::UnpavedRoad,
            status_quo_cost: tonnes * km * self.trail_cost,
            new_travel_cost: tonnes * km * self.cart_cost,
            build_cost_by_polity,
            built_edges: None,
            end_polity_ids: None,
        }]);
        decisions[0].built.then_some(tonnes)
    }
}

/// Roads answer the railway (design §10, rail round 5 fix 1): a station adds traffic to the roads
/// to its neighbouring settlements in the road graph (every land route with the station at one end):
/// the goods the neighbour would send or receive by rail through the station
/// (`railFeederTonnesFor`). The road economy's cart rule then decides (`decideCartUpgrades`): a
/// trail becomes a cart road when that traffic's yearly saving, trail against cart haulage over the
/// route, pays the yearly cost of building it. Nothing is paved for a station.
///
/// An upgraded route keeps its id and moves to the end of `routes`, after the rail routes: a land
/// route that comes after a rail, airship or teleportation route is a station feeder, which is how
/// `restoreStationFeeders` finds them again when rail is rebuilt or switched off.
///
/// `reports`: the per-world rail WeakMaps; `railFeederTonnesFor(state)` reads its feeder tonnes.
pub fn upgrade_station_feeders(state: &WorldState, routes: &mut [Route], reports: &mut RailReports) {
    let station_ids = endpoints_of(routes.iter(), RouteMedium::Rail);
    if station_ids.is_empty() {
        return;
    }
    let path = PathKm::new(state);
    let mut cart = CartNetwork::new(PathKm::new(state), routes);
    // Station feeders stay a small part of the cart roads: at most a twelfth more than without rail.
    let is_cart_road = |r: &&Route| r.medium == RouteMedium::Land && r.surface == Some(LandRouteSurface::UnpavedRoad);
    let cart_km: f64 = routes.iter().filter(is_cart_road).fold(0.0, |km, r| km + path.route_km(r));
    let mut feeder_budget = cart_km / 12.0;
    let judge = FeederJudge {
        state,
        station_ids: &station_ids,
        river_threshold: river_threshold_for(state),
        trail_cost: mode_cost_per_tonne_km(TransportMode::Trail),
        cart_cost: mode_cost_per_tonne_km(TransportMode::UnpavedRoad),
    };
    // (route index, tonnes)
    let mut candidates: Vec<(usize, f64)> = Vec::new();
    for (ri, r) in routes.iter().enumerate() {
        if r.medium != RouteMedium::Land || r.surface != Some(LandRouteSurface::Trail) || r.pinned {
            continue;
        }
        if let Some(tonnes) = judge.feeder_tonnes(r, &path, reports) {
            candidates.push((ri, tonnes));
        }
    }
    // Busiest first, while they fit the road network's rules and the budget.
    candidates.sort_by(|x, y| y.1.total_cmp(&x.1).then(routes[x.0].id.cmp(&routes[y.0].id)));
    for &(ri, _) in &candidates {
        let km = path.route_km(&routes[ri]);
        if km > feeder_budget || !cart.feeder_fits(routes, &routes[ri]) {
            continue;
        }
        feeder_budget -= km;
        let r = &mut routes[ri];
        set_surface_before_rail(r, LandRouteSurface::Trail);
        r.surface = Some(LandRouteSurface::UnpavedRoad);
        add_edges(&mut cart.adj, &path, &routes[ri]);
    }
}

pub(super) fn set_surface_before_rail(r: &mut Route, s: LandRouteSurface) {
    r.surface_before_rail = Some(s);
}

/// The rail-off skyport rule (§6.9): a settlement qualifies when it shares a road component (cart or
/// better, `roadComponents`) with at least one other settlement.
pub struct SharesRoadComponentWithAnother<'m> {
    road_component_of: &'m BTreeMap<u32, u32>,
    size: FxHashMap<u32, u32>,
}

pub fn shares_road_component_with_another(road_component_of: &BTreeMap<u32, u32>) -> SharesRoadComponentWithAnother<'_> {
    let mut size: FxHashMap<u32, u32> = FxHashMap::default();
    for &comp in road_component_of.values() {
        *size.entry(comp).or_insert(0) += 1;
    }
    SharesRoadComponentWithAnother { road_component_of, size }
}

impl SharesRoadComponentWithAnother<'_> {
    pub fn call(&self, settlement_id: u32) -> bool {
        match self.road_component_of.get(&settlement_id) {
            Some(comp) => self.size.get(comp).copied().unwrap_or(0) >= 2,
            None => false,
        }
    }
}
