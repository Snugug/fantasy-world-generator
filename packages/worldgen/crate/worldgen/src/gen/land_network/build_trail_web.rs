//! Port of packages/generator/src/land-network/build-trail-web.ts.

use super::edge_surfaces::{trail_cost_per_meter, EdgeSurfaces, LandLink, RoadSurface, TrailCostContext, DELAUNAY_DETOUR_RATIO, TRAIL_REUSE_FACTOR};
use crate::core::{RouteMedium, Settlement, WorldState};
use crate::gen::det_geo::{haversine_meters, lon_lat_to_mercator_normalized};
use crate::gen::min_heap::MinHeap;
use crate::gen::road_graph::{
    compute_delaunay_and_urquhart_edges, compute_dry_land_components, create_route_search_scratch, find_mesh_path, get_route_spatial_cache,
    or_num, road_edge_key, FindMeshPathOpts, MeshPathResult, PlanarRoadGraphState, RoadEdgeKey, RouteSearchScratch, SettlementEdge,
};
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};

#[derive(Clone, Debug)]
pub struct LandNetwork {
    pub road_graph: PlanarRoadGraphState,
    pub links: Vec<LandLink>,
    /// key = roadEdgeKey(u, v)
    pub surface_of_edge: EdgeSurfaces,
    pub pinned_edges: JsSet<RoadEdgeKey>,
    /// Ids of links that could not avoid ice and summit cells and were pathed at finite cost (phase 2).
    pub ice_phase2_link_ids: Vec<usize>,
}

/// Union-find over mesh cells, tracking which cells the road network has joined.
#[derive(Clone, Debug)]
pub struct CellUnion {
    parent: Vec<i32>,
}

impl CellUnion {
    pub fn new(n: usize) -> Self {
        CellUnion { parent: (0..n as i32).collect() }
    }

    pub fn find(&mut self, c: usize) -> usize {
        let mut c = c;
        let mut r = c;
        while self.parent[r] as usize != r {
            r = self.parent[r] as usize;
        }
        while self.parent[c] as usize != r {
            let next = self.parent[c] as usize;
            self.parent[c] = r as i32;
            c = next;
        }
        r
    }

    pub fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra == rb {
            return;
        }
        if ra < rb {
            self.parent[rb] = ra as i32;
        } else {
            self.parent[ra] = rb as i32;
        }
    }
}

/// Shortest Urquhart-graph distance (haversine-weighted) between every pair that needs it.
struct UrquhartDistances {
    index: FxHashMap<u32, usize>,
    adj: Vec<Vec<(usize, f64)>>,
    rows: FxHashMap<usize, Vec<f64>>,
}

impl UrquhartDistances {
    fn new(nodes: &[&Settlement], urquhart: &[SettlementEdge]) -> Self {
        let mut index = FxHashMap::default();
        for (i, s) in nodes.iter().enumerate() {
            index.insert(s.id, i);
        }
        let mut adj: Vec<Vec<(usize, f64)>> = vec![Vec::new(); nodes.len()];
        for e in urquhart {
            let a = index[&e.a.id];
            let b = index[&e.b.id];
            adj[a].push((b, e.dist));
            adj[b].push((a, e.dist));
        }
        UrquhartDistances { index, adj, rows: FxHashMap::default() }
    }

    fn dist(&mut self, from_id: u32, to_id: u32) -> f64 {
        let from = self.index[&from_id];
        let n = self.adj.len();
        let adj = &self.adj;
        let row = self.rows.entry(from).or_insert_with(|| {
            let mut row = vec![f64::INFINITY; n];
            row[from] = 0.0;
            let mut heap = MinHeap::new();
            heap.push(from as f64, 0.0);
            while heap.size() > 0 {
                let (id, key) = heap.pop().unwrap();
                let id = id as usize;
                if key > row[id] {
                    continue;
                }
                for &(to, dist) in &adj[id] {
                    let d = key + dist;
                    if d < row[to] {
                        row[to] = d;
                        heap.push(to as f64, d);
                    }
                }
            }
            row
        });
        row[self.index[&to_id]]
    }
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

/// Seeds pinned land routes at their surface, then builds the trail web per landmass (§6.4).
pub fn build_trail_web(state: &WorldState, river_threshold: f64) -> LandNetwork {
    let mesh = &state.mesh;
    let meta = &state.meta;
    let settlements = &state.settlements;
    let n = mesh.cell_count as usize;

    let mut settlement_by_cell: FxHashMap<usize, &Settlement> = FxHashMap::default();
    for s in settlements {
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

    let mut web = TrailWeb {
        state,
        river_threshold,
        road_graph: PlanarRoadGraphState::new(state, node_nx, node_ny),
        links: Vec::new(),
        surface_of_edge: EdgeSurfaces::new(mesh),
        ice_phase2_link_ids: Vec::new(),
        joined: CellUnion::new(n),
        scratch: create_route_search_scratch(n),
    };
    let mut pinned_edges: JsSet<RoadEdgeKey> = JsSet::default();

    let is_mesh_step = |u: usize, v: usize| -> bool {
        (mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize).any(|i| mesh.cell_neighbor_ids[i] as usize == v)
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

    // One node per occupied dry cell (lowest settlement id), grouped by landmass.
    let land_comp = compute_dry_land_components(state);
    let mut nodes_by_comp: JsMap<i32, Vec<&Settlement>> = JsMap::default();
    let mut node_cells: FxHashSet<usize> = FxHashSet::default();
    let mut sorted: Vec<&Settlement> = settlements.iter().collect();
    fmg_js::sort::sort_by(&mut sorted, |a, b| a.id as f64 - b.id as f64);
    for s in sorted {
        let comp = land_comp[s.cell_id as usize];
        if comp < 0 || node_cells.contains(&(s.cell_id as usize)) {
            continue;
        }
        node_cells.insert(s.cell_id as usize);
        nodes_by_comp.entry(comp).or_default().push(s);
    }

    let mut comps: Vec<i32> = nodes_by_comp.keys().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut comps, |a, b| a as f64 - b as f64);
    for comp in comps {
        let nodes = &nodes_by_comp[&comp];
        if nodes.len() < 2 {
            continue;
        }

        let graph = compute_delaunay_and_urquhart_edges(nodes, meta.planet_radius_meters);
        let urquhart_keys: FxHashSet<(u32, u32)> = graph.urquhart.iter().map(|e| (e.a.id, e.b.id)).collect();
        let mut urq_dist = UrquhartDistances::new(nodes, &graph.urquhart);
        let mut candidates: Vec<SettlementEdge> = graph.urquhart.clone();
        for e in &graph.delaunay {
            if urquhart_keys.contains(&(e.a.id, e.b.id)) {
                continue;
            }
            if urq_dist.dist(e.a.id, e.b.id) > DELAUNAY_DETOUR_RATIO * e.dist {
                candidates.push(*e);
            }
        }
        fmg_js::sort::sort_by(&mut candidates, |x, y| {
            or_num(x.dist - y.dist, || or_num(x.a.id as f64 - y.a.id as f64, || x.b.id as f64 - y.b.id as f64))
        });
        for e in &candidates {
            web.try_link(e.a, e.b);
        }

        // Connectivity fallback.
        let web_root = |joined: &mut CellUnion| -> Option<usize> {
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
            if best_count == nodes.len() {
                None
            } else {
                best
            }
        };
        let mut merged = true;
        while merged {
            merged = false;
            for s in nodes {
                let Some(root) = web_root(&mut web.joined) else { break };
                if web.joined.find(s.cell_id as usize) == root {
                    continue;
                }
                let mut others: Vec<(&Settlement, f64)> = nodes
                    .iter()
                    .filter(|t| t.id != s.id)
                    .map(|t| (*t, haversine_meters(s.lon, s.lat, t.lon, t.lat, meta.planet_radius_meters)))
                    .collect();
                fmg_js::sort::sort_by(&mut others, |x, y| or_num(x.1 - y.1, || x.0.id as f64 - y.0.id as f64));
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

    LandNetwork {
        road_graph: web.road_graph,
        links: web.links,
        surface_of_edge: web.surface_of_edge,
        pinned_edges,
        ice_phase2_link_ids: web.ice_phase2_link_ids,
    }
}
