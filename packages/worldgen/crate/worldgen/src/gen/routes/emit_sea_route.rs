//! Port of packages/generator/src/routes/emit-sea-route.ts.
//!
//! `routesEmitSeaRoute` returns the shared working state of `generateRoutes` (its parts take it
//! apart); here that is the struct [`RoutesEmitSeaRoute`], whose `emit_sea_route` method is the
//! TS closure of the same name.

use super::build_safe_sea_coordinates::build_safe_sea_coordinates;
use super::find_sea_path::{find_sea_path, polyline_length_meters, shortest_land_network_distance, NetworkAdj, SeaEdgeSet, SeaPathResult};
use super::generate_routes_args::GenerateRoutesArgs;
use super::resolve_settlement_harbor::{resolve_settlement_harbor, HarborCache};
use super::segment_stays_ocean::find_safe_ocean_crossing;
use crate::core::{AdministrativeTier, Route, RouteKey, RouteMedium, RouteTraffic, Settlement, WorldState};
use crate::gen::det_geo::{haversine_lat_lower_bound_meters, haversine_meters};
use crate::gen::land_network::{build_trail_web, LandNetwork};
use crate::gen::road_graph::{create_route_search_scratch, get_route_spatial_cache, half_edge_index, is_ocean_cell, river_threshold_for, RouteSearchScratch};
use fmg_js::jsb::Uint32Array;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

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
    pub harbors_by_basin: JsMap<i32, Vec<&'s Settlement>>,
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
}

fn tier_rank(t: AdministrativeTier) -> f64 {
    match t {
        AdministrativeTier::Capital => 3.0,
        AdministrativeTier::Provincial => 2.0,
        AdministrativeTier::Municipal => 1.0,
        _ => 0.0,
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
    let mut existing_sea_edges: SeaEdgeSet = SeaEdgeSet::default();
    let mut connected_pairs: FxHashSet<PairKey> = FxHashSet::default();
    let mut land_network_adj: NetworkAdj = NetworkAdj::default();
    for r in routes.iter_mut() {
        if r.length_meters.is_none() {
            let len = polyline_length_meters(&r.coordinates, meta.planet_radius_meters);
            set_route_length(r, len);
        }
        connected_pairs.insert(pair_key_for(r.medium, r.from_settlement_id as i64, r.to_settlement_id as i64));
        if r.medium == RouteMedium::Land {
            add_adj(
                &mut land_network_adj,
                r.from_settlement_id as i64,
                r.to_settlement_id as i64,
                polyline_length_meters(&r.coordinates, meta.planet_radius_meters),
            );
        } else if r.medium == RouteMedium::Sea {
            let mut i = 1;
            while (i as i64) < r.cell_path.len() as i64 - 2 {
                let u = r.cell_path[i] as usize;
                let v = r.cell_path[i + 1] as usize;
                existing_sea_edges.insert(if u < v { (u, v) } else { (v, u) });
                i += 1;
            }
        }
    }
    let mut ordered_settlements: Vec<&'s Settlement> = settlements.iter().collect();
    fmg_js::sort::sort_by(&mut ordered_settlements, |a, b| {
        let d = tier_rank(b.administrative_tier) - tier_rank(a.administrative_tier);
        if fmg_js::truthy(d) {
            d
        } else {
            a.id as f64 - b.id as f64
        }
    });
    // 1. Trail web (§6.4).
    let land_network = build_trail_web(state, river_threshold);
    {
        let spatial = get_route_spatial_cache(state);
        let half_edge_meters = &spatial.half_edge_dist_meters;
        for link in &land_network.links {
            let mut meters = 0.0;
            for k in 0..link.cells.len().saturating_sub(1) {
                meters += half_edge_meters[half_edge_index(state, link.cells[k], link.cells[k + 1])] as f64;
            }
            add_adj(&mut land_network_adj, link.from_settlement_id as i64, link.to_settlement_id as i64, meters);
        }
    }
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
        harbors_by_basin: JsMap::default(),
        land_network,
        next_route_id,
        ordered_settlements,
        river_threshold,
        route_scratch,
        routes: std::mem::take(&mut routes),
        sea_network_adj: NetworkAdj::default(),
        land_network_adj,
    };

    // 2A. Group harbors by connected ocean basin.
    let n = mesh.cell_count as usize;
    let mut ocean_comp = vec![-1i32; n];
    let mut next_ocean_comp = 0;
    let mut oq: Vec<usize> = Vec::new();
    for c in 0..n {
        if ocean_comp[c] != -1 || !is_ocean_cell(state, c) {
            continue;
        }
        let oc_id = next_ocean_comp;
        next_ocean_comp += 1;
        ocean_comp[c] = oc_id;
        oq.clear();
        oq.push(c);
        let mut qi = 0;
        while qi < oq.len() {
            let cur = oq[qi];
            qi += 1;
            let s = mesh.cell_neighbor_offsets[cur] as usize;
            let e = mesh.cell_neighbor_offsets[cur + 1] as usize;
            for k in s..e {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                if ocean_comp[nb] == -1 && is_ocean_cell(state, nb) && find_safe_ocean_crossing(state, cur, nb).is_some() {
                    ocean_comp[nb] = oc_id;
                    oq.push(nb);
                }
            }
        }
    }
    let mut harbors_by_basin: JsMap<i32, Vec<&'s Settlement>> = JsMap::default();
    for &h in &part.harbors {
        let Some(resolved) = resolve_settlement_harbor(state, h, Some(&mut part.harbor_cache)) else { continue };
        let mut basins: JsSet<i32> = JsSet::default();
        for &oc in &resolved.ocean_cells {
            if ocean_comp[oc] >= 0 {
                basins.insert(ocean_comp[oc]);
            }
        }
        for b_id in basins {
            harbors_by_basin.entry(b_id).or_default().push(h);
        }
    }
    // Maritime spanning tree per ocean basin.
    for basin_harbors in harbors_by_basin.values() {
        if basin_harbors.len() < 2 {
            continue;
        }
        let mut in_sea_tree: FxHashSet<u32> = FxHashSet::default();
        in_sea_tree.insert(basin_harbors[0].id);
        let mut guard = 0;
        while in_sea_tree.len() < basin_harbors.len() && {
            let g = guard;
            guard += 1;
            g < basin_harbors.len() + 4
        } {
            let mut bridge_cands: Vec<(&'s Settlement, &'s Settlement, f64)> = Vec::new();
            for &dst in basin_harbors {
                if in_sea_tree.contains(&dst.id) {
                    continue;
                }
                let mut best_src: Option<&'s Settlement> = None;
                let mut best_d = f64::INFINITY;
                for &src in basin_harbors {
                    if !in_sea_tree.contains(&src.id) {
                        continue;
                    }
                    // `d < best_d` cannot hold when this bound already reaches `best_d`.
                    if haversine_lat_lower_bound_meters(src.lon, src.lat, dst.lon, dst.lat, meta.planet_radius_meters) >= best_d {
                        continue;
                    }
                    let d = haversine_meters(src.lon, src.lat, dst.lon, dst.lat, meta.planet_radius_meters);
                    if d < best_d {
                        best_d = d;
                        best_src = Some(src);
                    }
                }
                if let Some(src) = best_src {
                    bridge_cands.push((src, dst, best_d));
                }
            }
            fmg_js::sort::sort_by(&mut bridge_cands, |x, y| x.2 - y.2);
            if bridge_cands.is_empty() {
                break;
            }
            let mut bridged = false;
            for &(src, dst, _) in bridge_cands.iter().take(4) {
                let sea_result = find_sea_path(
                    state,
                    src,
                    dst,
                    &part.existing_sea_edges,
                    f64::INFINITY,
                    Some(&mut part.route_scratch),
                    None,
                    None,
                    Some(&mut part.harbor_cache),
                );
                if let Some(sea_result) = sea_result {
                    if !sea_result.ocean_path.is_empty() {
                        part.emit_sea_route(state, src, dst, &sea_result);
                        in_sea_tree.insert(dst.id);
                        bridged = true;
                        break;
                    }
                }
            }
            if !bridged {
                in_sea_tree.insert(bridge_cands[0].1.id);
            }
        }
    }
    part.harbors_by_basin = harbors_by_basin;

    // 2B. Regional coastal cabotage & cross-sea trade routes.
    let harbors = part.harbors.clone();
    for &a in &harbors {
        if a.administrative_tier == AdministrativeTier::None {
            continue;
        }
        let mut candidates: Vec<(&'s Settlement, f64)> = harbors
            .iter()
            .copied()
            .filter(|b| b.id != a.id)
            .map(|b| (b, haversine_meters(a.lon, a.lat, b.lon, b.lat, meta.planet_radius_meters)))
            .collect();
        fmg_js::sort::sort_by(&mut candidates, |x, y| x.1 - y.1);

        let max_port_links = match a.administrative_tier {
            AdministrativeTier::Capital => 4,
            AdministrativeTier::Provincial => 3,
            _ => 2,
        };
        let mut port_links = part.sea_network_adj.get(&(a.id as i64)).map_or(0, |l| l.len());

        for &(b, cand_dist) in candidates.iter().take(4) {
            if port_links >= max_port_links {
                break;
            }
            let sea_key = pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64);
            if part.connected_pairs.contains(&sea_key) {
                continue;
            }
            let Some(sea_result) = find_sea_path(
                state,
                a,
                b,
                &part.existing_sea_edges,
                cand_dist * 3.2,
                Some(&mut part.route_scratch),
                None,
                None,
                Some(&mut part.harbor_cache),
            ) else {
                continue;
            };
            if sea_result.ocean_path.is_empty() {
                continue;
            }
            let existing_sea_dist = shortest_land_network_distance(&part.sea_network_adj, a.id as i64, b.id as i64);
            if existing_sea_dist <= sea_result.length_meters * 1.65 {
                continue;
            }
            let land_dist = shortest_land_network_distance(&part.land_network_adj, a.id as i64, b.id as i64);
            if port_links > 0 && land_dist.is_finite() && sea_result.length_meters > land_dist * 6.0 {
                continue;
            }
            part.emit_sea_route(state, a, b, &sea_result);
            port_links += 1;
        }
    }
    part
}
