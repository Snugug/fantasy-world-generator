//! Build trail web (`LandNetwork`, `build_trail_web`) for land network.

use super::edge_surfaces::{
    trail_cost_per_meter, EdgeSurfaces, LandLink, RoadSurface, TrailCostContext, DELAUNAY_DETOUR_RATIO,
    TRAIL_REUSE_FACTOR,
};
pub use super::trail_connectivity::CellUnion;
use super::trail_connectivity::UrquhartDistances;
use crate::core::geo::{haversine_meters, lon_lat_to_mercator_normalized};
use crate::core::{RouteMedium, Settlement, WorldState};
use crate::gen::road_graph::{
    compute_delaunay_and_urquhart_edges, compute_dry_land_components, create_route_search_scratch, find_mesh_path,
    get_route_spatial_cache, road_edge_key, FindMeshPathOpts, MeshPathResult, PlanarRoadGraphState, RoadEdgeKey,
    RouteSearchScratch, SettlementEdge,
};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug)]
pub struct LandNetwork {
    pub road_graph: PlanarRoadGraphState,
    pub links: Vec<LandLink>,
    /// key = roadEdgeKey(u, v)
    pub surface_of_edge: EdgeSurfaces,
    pub pinned_edges: BTreeSet<RoadEdgeKey>,
    /// Ids of links that could not avoid ice and summit cells and were pathed at finite cost (phase 2).
    pub ice_phase2_link_ids: Vec<usize>,
}

struct TrailWeb<'s> {
    state: &'s WorldState,
    river_threshold: f64,
    road_graph: PlanarRoadGraphState,
    links: Vec<LandLink>,
    surface_of_edge: EdgeSurfaces,
    ice_phase2_link_ids: Vec<usize>,
    joined: CellUnion,
    scratch: RouteSearchScratch,
}

impl TrailWeb<'_> {
    fn path_trail(&mut self, from: &Settlement, to: &Settlement, forbid_ice_and_summits: bool) -> Option<MeshPathResult> {
        let state = self.state;
        let spatial = get_route_spatial_cache(state);
        let road_graph = &self.road_graph;
        let context = TrailCostContext { road_graph: Some(road_graph), goal_cell: Some(to.cell_id as usize), forbid_ice_and_summits };
        let river_threshold = self.river_threshold;
        let mut cost = |u: usize, v: usize, i: usize| {
            trail_cost_per_meter(state, u, v, i, river_threshold, &context) * spatial.half_edge_dist_meters[i] as f64
        };
        find_mesh_path(
            state,
            from.cell_id as usize,
            to.cell_id as usize,
            road_graph,
            &mut cost,
            FindMeshPathOpts { min_cost_per_meter: TRAIL_REUSE_FACTOR, max_raw_meters: None, max_cost: None, scratch: Some(&mut self.scratch) },
        )
    }

    fn try_link(&mut self, from: &Settlement, to: &Settlement) -> bool {
        let found = match self.path_trail(from, to, true) {
            Some(f) => f,
            None => match self.path_trail(from, to, false) {
                Some(f) => {
                    self.ice_phase2_link_ids.push(self.links.len());
                    f
                }
                None => return false,
            },
        };
        self.road_graph.add_path(self.state, &found.path);
        for i in 0..found.path.len() - 1 {
            let u = found.path[i];
            let v = found.path[i + 1];
            let key = road_edge_key(u, v);
            if !self.surface_of_edge.has(&key) {
                self.surface_of_edge.set(key, RoadSurface::Trail);
            }
            self.joined.union(u, v);
        }
        self.links.push(LandLink { id: self.links.len(), from_settlement_id: from.id, to_settlement_id: to.id, cells: found.path });
        true
    }
}

fn build_mercator_node_coords(state: &WorldState) -> (Vec<f64>, Vec<f64>) {
    let mesh = &state.mesh;
    let n = mesh.cell_count as usize;
    let mut settlement_by_cell: FxHashMap<usize, &Settlement> = FxHashMap::default();
    for s in &state.settlements {
        settlement_by_cell.entry(s.cell_id as usize).or_insert(s);
    }
    let mut node_nx = vec![0.0; n];
    let mut node_ny = vec![0.0; n];
    for c in 0..n {
        let [nx, ny] = match settlement_by_cell.get(&c) {
            Some(s) => lon_lat_to_mercator_normalized(s.lon, s.lat),
            None => lon_lat_to_mercator_normalized(mesh.cell_lon[c] as f64, mesh.cell_lat[c] as f64),
        };
        node_nx[c] = nx;
        node_ny[c] = ny;
    }
    (node_nx, node_ny)
}

fn seed_pinned_land_routes(state: &WorldState, web: &mut TrailWeb<'_>) -> BTreeSet<RoadEdgeKey> {
    let mesh = &state.mesh;
    let mut pinned_edges: BTreeSet<RoadEdgeKey> = BTreeSet::new();
    let is_mesh_step = |u: usize, v: usize| -> bool {
        (mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize)
            .any(|i| mesh.cell_neighbor_ids[i] as usize == v)
    };
    for r in &state.routes {
        if !r.pinned || r.medium != RouteMedium::Land {
            continue;
        }
        let cell_path: Vec<usize> = r.cell_path.iter().map(|&c| c as usize).collect();
        let surface: RoadSurface = r.surface.unwrap_or(RoadSurface::Trail);
        for i in 0..cell_path.len().saturating_sub(1) {
            let u = cell_path[i];
            let v = cell_path[i + 1];
            if u == v || !is_mesh_step(u, v) {
                continue;
            }
            web.road_graph.add_path(state, &[u, v]);
            let key = road_edge_key(u, v);
            web.surface_of_edge.set(key, surface);
            pinned_edges.insert(key);
            web.joined.union(u, v);
        }
    }
    pinned_edges
}

fn group_nodes_by_landmass(state: &WorldState) -> BTreeMap<i32, Vec<&Settlement>> {
    // One node per occupied dry cell (lowest settlement id), grouped by landmass.
    let land_comp = compute_dry_land_components(state);
    let mut nodes_by_comp: BTreeMap<i32, Vec<&Settlement>> = BTreeMap::new();
    let mut node_cells: FxHashSet<usize> = FxHashSet::default();
    let mut sorted: Vec<&Settlement> = state.settlements.iter().collect();
    sorted.sort_by_key(|a| a.id);
    for s in sorted {
        let comp = land_comp[s.cell_id as usize];
        if comp < 0 || node_cells.contains(&(s.cell_id as usize)) {
            continue;
        }
        node_cells.insert(s.cell_id as usize);
        nodes_by_comp.entry(comp).or_default().push(s);
    }
    nodes_by_comp
}

fn dominant_web_root(joined: &mut CellUnion, nodes: &[&Settlement]) -> Option<usize> {
    let mut counts: FxHashMap<usize, usize> = FxHashMap::default();
    for s in nodes {
        let r = joined.find(s.cell_id as usize);
        *counts.entry(r).or_insert(0) += 1;
    }
    let mut best: Option<usize> = None;
    let mut best_count = 0;
    for s in nodes {
        let r = joined.find(s.cell_id as usize);
        let n = counts[&r];
        if n > best_count {
            best = Some(r);
            best_count = n;
        }
    }
    if best_count == nodes.len() { None } else { best }
}

fn connect_landmass_trails(web: &mut TrailWeb<'_>, nodes: &[&Settlement], planet_radius_meters: f64) {
    let graph = compute_delaunay_and_urquhart_edges(nodes, planet_radius_meters);
    let urquhart_keys: FxHashSet<(u32, u32)> = graph.urquhart.iter().map(|e| (e.a.id, e.b.id)).collect();
    let mut urq_dist = UrquhartDistances::new(nodes, &graph.urquhart);
    let mut candidates: Vec<SettlementEdge> = graph.urquhart.clone();
    for e in &graph.delaunay {
        if !urquhart_keys.contains(&(e.a.id, e.b.id)) && urq_dist.dist(e.a.id, e.b.id) > DELAUNAY_DETOUR_RATIO * e.dist {
            candidates.push(*e);
        }
    }
    candidates.sort_by(|x, y| x.dist.total_cmp(&y.dist).then(x.a.id.cmp(&y.a.id)).then(x.b.id.cmp(&y.b.id)));
    for e in &candidates {
        web.try_link(e.a, e.b);
    }

    // Connectivity fallback.
    let mut merged = true;
    while merged {
        merged = false;
        for s in nodes {
            let Some(root) = dominant_web_root(&mut web.joined, nodes) else { break };
            if web.joined.find(s.cell_id as usize) == root {
                continue;
            }
            let mut others: Vec<(&Settlement, f64)> = nodes
                .iter()
                .filter(|t| t.id != s.id)
                .map(|t| (*t, haversine_meters(s.lon, s.lat, t.lon, t.lat, planet_radius_meters)))
                .collect();
            others.sort_by(|x, y| x.1.total_cmp(&y.1).then(x.0.id.cmp(&y.0.id)));
            for (t, _) in others {
                if web.joined.find(t.cell_id as usize) == web.joined.find(s.cell_id as usize) {
                    continue;
                }
                if web.try_link(s, t) {
                    merged = true;
                    break;
                }
            }
        }
    }
}

/// Seeds pinned land routes at their surface, then builds the trail web per landmass (§6.4).
pub fn build_trail_web(state: &WorldState, river_threshold: f64) -> LandNetwork {
    let n = state.mesh.cell_count as usize;
    let (node_nx, node_ny) = build_mercator_node_coords(state);

    let mut web = TrailWeb {
        state,
        river_threshold,
        road_graph: PlanarRoadGraphState::new(state, node_nx, node_ny),
        links: Vec::new(),
        surface_of_edge: EdgeSurfaces::new(&state.mesh),
        ice_phase2_link_ids: Vec::new(),
        joined: CellUnion::new(n),
        scratch: create_route_search_scratch(n),
    };
    let pinned_edges = seed_pinned_land_routes(state, &mut web);

    let nodes_by_comp = group_nodes_by_landmass(state);
    for nodes in nodes_by_comp.values() {
        if nodes.len() >= 2 {
            connect_landmass_trails(&mut web, nodes, state.meta.planet_radius_meters);
        }
    }

    LandNetwork {
        road_graph: web.road_graph,
        links: web.links,
        surface_of_edge: web.surface_of_edge,
        pinned_edges,
        ice_phase2_link_ids: web.ice_phase2_link_ids,
    }
}
