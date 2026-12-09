//! Port of packages/generator/src/road-graph/compute-delaunay-and-urquhart-edges.ts.

use super::get_route_spatial_cache::DEG_TO_RAD;
use super::planar_road_graph_state_add_path::planar_road_graph_state_crosses_since;
use super::planar_road_graph_state_add_path::{
    planar_road_graph_state_add_path, planar_road_graph_state_collapse_short_bypass_chords, planar_road_graph_state_crosses_existing,
    planar_road_graph_state_find_short_existing_subpath,
};
use crate::core::{Settlement, WorldState};
use crate::gen::det_geo::{haversine_meters, lon_lat_to_mercator_normalized};
use crate::gen::det_math::det_cos;
use crate::gen::vendor::d3_delaunay::Delaunay;
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::{Cell, RefCell};

/// Index into `mesh.cellNeighborIds` of the half-edge u -> v; panics when u and v are not neighbours.
pub fn half_edge_index(state: &WorldState, u: usize, v: usize) -> usize {
    let mesh = &state.mesh;
    for i in mesh.cell_neighbor_offsets[u] as usize..mesh.cell_neighbor_offsets[u + 1] as usize {
        if mesh.cell_neighbor_ids[i] as usize == v {
            return i;
        }
    }
    panic!("road-graph: cells {u} and {v} are not mesh neighbours");
}

/// `roadEdgeKey(u, v)`: the string `"low:high"`, here the pair `(low, high)` (same identity, same
/// insertion order in the Maps/Sets keyed by it).
pub type RoadEdgeKey = (usize, usize);

#[inline]
pub fn road_edge_key(u: usize, v: usize) -> RoadEdgeKey {
    if u < v {
        (u, v)
    } else {
        (v, u)
    }
}

/// `a || b` on numbers (a comparator chain).
#[inline]
pub(crate) fn or_num(a: f64, b: impl FnOnce() -> f64) -> f64 {
    if fmg_js::truthy(a) {
        a
    } else {
        b()
    }
}

#[allow(clippy::too_many_arguments)]
pub fn segments_properly_cross_2d(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> bool {
    let min_abx = fmg_js::min(ax, bx);
    let max_abx = fmg_js::max(ax, bx);
    let min_cdx = fmg_js::min(cx, dx);
    let max_cdx = fmg_js::max(cx, dx);
    if max_abx < min_cdx || max_cdx < min_abx {
        return false;
    }
    let min_aby = fmg_js::min(ay, by);
    let max_aby = fmg_js::max(ay, by);
    let min_cdy = fmg_js::min(cy, dy);
    let max_cdy = fmg_js::max(cy, dy);
    if max_aby < min_cdy || max_cdy < min_aby {
        return false;
    }
    let eps = 1e-8;
    if ((ax - cx).abs() < eps && (ay - cy).abs() < eps)
        || ((ax - dx).abs() < eps && (ay - dy).abs() < eps)
        || ((bx - cx).abs() < eps && (by - cy).abs() < eps)
        || ((bx - dx).abs() < eps && (by - dy).abs() < eps)
    {
        return false;
    }
    let orient = |px: f64, py: f64, qx: f64, qy: f64, rx: f64, ry: f64| (qx - px) * (ry - py) - (qy - py) * (rx - px);
    let o1 = orient(ax, ay, bx, by, cx, cy);
    let o2 = orient(ax, ay, bx, by, dx, dy);
    let o3 = orient(cx, cy, dx, dy, ax, ay);
    let o4 = orient(cx, cy, dx, dy, bx, by);
    (o1 > 0.0) != (o2 > 0.0) && (o3 > 0.0) != (o4 > 0.0)
}

#[derive(Clone, Copy, Debug)]
pub struct SettlementEdge<'a> {
    pub a: &'a Settlement,
    pub b: &'a Settlement,
    pub dist: f64,
}

#[derive(Clone, Debug, Default)]
pub struct SettlementProximityGraph<'a> {
    pub urquhart: Vec<SettlementEdge<'a>>,
    pub delaunay: Vec<SettlementEdge<'a>>,
    pub neighbors_by_id: JsMap<u32, Vec<&'a Settlement>>,
}

fn by_dist(x: &SettlementEdge, y: &SettlementEdge) -> f64 {
    or_num(x.dist - y.dist, || or_num(x.a.id as f64 - y.a.id as f64, || x.b.id as f64 - y.b.id as f64))
}

/// Builds the 2D cosine-corrected Delaunay triangulation and its Urquhart subgraph plus 1-ring
/// Delaunay neighbour lists.
pub fn compute_delaunay_and_urquhart_edges<'a>(nodes: &[&'a Settlement], planet_radius_meters: f64) -> SettlementProximityGraph<'a> {
    let mut urquhart: Vec<SettlementEdge<'a>> = Vec::new();
    let mut delaunay: Vec<SettlementEdge<'a>> = Vec::new();
    let mut neighbors_by_id: JsMap<u32, Vec<&'a Settlement>> = JsMap::default();
    let count = nodes.len();
    if count < 2 {
        return SettlementProximityGraph { urquhart, delaunay, neighbors_by_id };
    }
    if count == 2 {
        let a = nodes[0];
        let b = nodes[1];
        let dist = haversine_meters(a.lon, a.lat, b.lon, b.lat, planet_radius_meters);
        let edge = if a.id < b.id { SettlementEdge { a, b, dist } } else { SettlementEdge { a: b, b: a, dist } };
        urquhart.push(edge);
        delaunay.push(edge);
        neighbors_by_id.insert(a.id, vec![b]);
        neighbors_by_id.insert(b.id, vec![a]);
        return SettlementProximityGraph { urquhart, delaunay, neighbors_by_id };
    }

    let mut lat_sum = 0.0;
    for n in nodes {
        lat_sum += n.lat;
    }
    let cos_lat = fmg_js::max(0.15, det_cos((lat_sum / count as f64) * DEG_TO_RAD));

    let del = Delaunay::from(nodes, |s| s.lon * cos_lat, |s| s.lat);
    let pair_key = |i: usize, j: usize| if i < j { (i, j) } else { (j, i) };
    // (i, j, dist) by pair key, in insertion order.
    let mut edge_map: JsMap<(usize, usize), (usize, usize, f64)> = JsMap::default();
    let mut dropped_from_urquhart: FxHashSet<(usize, usize)> = FxHashSet::default();

    let register_pair = |edge_map: &mut JsMap<(usize, usize), (usize, usize, f64)>, i: usize, j: usize| -> f64 {
        let k = pair_key(i, j);
        if let Some(existing) = edge_map.get(&k) {
            return existing.2;
        }
        let sa = nodes[i];
        let sb = nodes[j];
        let dist = haversine_meters(sa.lon, sa.lat, sb.lon, sb.lat, planet_radius_meters);
        edge_map.insert(k, (i, j, dist));
        dist
    };

    let triangles = &del.triangles;
    if triangles.len() >= 3 {
        let mut t = 0;
        while t < triangles.len() {
            let i0 = triangles[t] as usize;
            let i1 = triangles[t + 1] as usize;
            let i2 = triangles[t + 2] as usize;
            let d01 = register_pair(&mut edge_map, i0, i1);
            let d12 = register_pair(&mut edge_map, i1, i2);
            let d20 = register_pair(&mut edge_map, i2, i0);
            if d01 >= d12 && d01 >= d20 {
                dropped_from_urquhart.insert(pair_key(i0, i1));
            } else if d12 >= d01 && d12 >= d20 {
                dropped_from_urquhart.insert(pair_key(i1, i2));
            } else {
                dropped_from_urquhart.insert(pair_key(i2, i0));
            }
            t += 3;
        }
    } else {
        let hull = &del.hull;
        for h in 0..hull.len().saturating_sub(1) {
            register_pair(&mut edge_map, hull[h] as usize, hull[h + 1] as usize);
        }
    }

    let mut adj_temp: JsMap<u32, Vec<(&'a Settlement, f64)>> = JsMap::default();
    for (key, &(i, j, dist)) in edge_map.iter() {
        let sa = nodes[i];
        let sb = nodes[j];
        let ordered = if sa.id < sb.id { SettlementEdge { a: sa, b: sb, dist } } else { SettlementEdge { a: sb, b: sa, dist } };
        delaunay.push(ordered);
        if !dropped_from_urquhart.contains(key) {
            urquhart.push(ordered);
        }
        adj_temp.entry(sa.id).or_default().push((sb, dist));
        adj_temp.entry(sb.id).or_default().push((sa, dist));
    }

    fmg_js::sort::sort_by(&mut delaunay, by_dist);
    fmg_js::sort::sort_by(&mut urquhart, by_dist);

    for (sid, list) in adj_temp.iter_mut() {
        fmg_js::sort::sort_by(list, |x, y| or_num(x.1 - y.1, || x.0.id as f64 - y.0.id as f64));
        neighbors_by_id.insert(*sid, list.iter().map(|e| e.0).collect());
    }
    SettlementProximityGraph { urquhart, delaunay, neighbors_by_id }
}

pub const ROAD_GRID_SIZE: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RoadSegment {
    pub u: usize,
    pub v: usize,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NeighborDist {
    pub to: usize,
    pub dist: f64,
}

/// `PlanarRoadGraphState`. The TS object holds its `state`; here the methods that read the world
/// take it as an argument. The search caches (`dryHalfEdge`, the crossing memo and tick) are
/// interior-mutable so searches can read the graph while they fill them.
#[derive(Clone, Debug)]
pub struct PlanarRoadGraphState {
    pub edges: JsSet<RoadEdgeKey>,
    pub nodes: JsSet<usize>,
    pub near_road_node_count: Vec<u8>,
    pub dry_half_edge: Vec<Cell<i8>>,
    pub node_neighbors: JsMap<usize, JsSet<usize>>,
    pub node_neighbor_dists: JsMap<usize, Vec<NeighborDist>>,
    pub segments: Vec<RoadSegment>,
    pub seg_buckets: Vec<Vec<u32>>,
    pub(crate) min_nx: f64,
    pub(crate) min_ny: f64,
    pub(crate) inv_span_nx: f64,
    pub(crate) inv_span_ny: f64,
    pub seg_seen_tick: RefCell<Vec<i64>>,
    pub check_tick: Cell<i64>,
    pub node_nx: Vec<f64>,
    pub node_ny: Vec<f64>,
    pub cell_count: usize,
    /// `edges` again, as `low * cellCount + high`.
    pub edge_numbers: FxHashSet<usize>,
    /// wouldCrossExisting's answers by `u * cellCount + v`: (segments then, crossed).
    cross_known: RefCell<FxHashMap<usize, (usize, bool)>>,
    /// `would_cross_existing_at`'s answers by half-edge: (segments checked, crossed).
    cross_by_half_edge: RefCell<Vec<(u32, bool)>>,
    /// `edges` again, by mesh half-edge (both halves of each edge between mesh neighbours).
    pub edge_by_half_edge: Vec<bool>,
}

impl PlanarRoadGraphState {
    pub fn new(state: &WorldState, node_nx: Vec<f64>, node_ny: Vec<f64>) -> Self {
        let bounds = &state.meta.bounds;
        let [nx0, ny0] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
        let [nx1, ny1] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
        let span_x = fmg_js::max(1e-6, (nx1 - nx0).abs());
        let span_y = fmg_js::max(1e-6, (ny1 - ny0).abs());
        let n = state.mesh.cell_count as usize;
        PlanarRoadGraphState {
            edges: JsSet::default(),
            nodes: JsSet::default(),
            near_road_node_count: vec![0; n],
            dry_half_edge: (0..state.mesh.cell_neighbor_ids.len()).map(|_| Cell::new(0)).collect(),
            node_neighbors: JsMap::default(),
            node_neighbor_dists: JsMap::default(),
            segments: Vec::new(),
            seg_buckets: vec![Vec::new(); ROAD_GRID_SIZE * ROAD_GRID_SIZE],
            min_nx: fmg_js::min(nx0, nx1),
            min_ny: fmg_js::min(ny0, ny1),
            inv_span_nx: ROAD_GRID_SIZE as f64 / span_x,
            inv_span_ny: ROAD_GRID_SIZE as f64 / span_y,
            seg_seen_tick: RefCell::new(vec![0; 256]),
            check_tick: Cell::new(0),
            node_nx,
            node_ny,
            cell_count: n,
            edge_numbers: FxHashSet::default(),
            cross_known: RefCell::default(),
            cross_by_half_edge: RefCell::default(),
            edge_by_half_edge: vec![false; state.mesh.cell_neighbor_ids.len()],
        }
    }

    pub fn bucket_coord_x(&self, nx: f64) -> usize {
        let bx = ((nx - self.min_nx) * self.inv_span_nx).floor();
        if bx < 0.0 {
            0
        } else if bx >= ROAD_GRID_SIZE as f64 {
            ROAD_GRID_SIZE - 1
        } else {
            bx as usize
        }
    }

    pub fn bucket_coord_y(&self, ny: f64) -> usize {
        let by = ((ny - self.min_ny) * self.inv_span_ny).floor();
        if by < 0.0 {
            0
        } else if by >= ROAD_GRID_SIZE as f64 {
            ROAD_GRID_SIZE - 1
        } else {
            by as usize
        }
    }

    pub fn add_path(&mut self, state: &WorldState, cell_path: &[usize]) {
        planar_road_graph_state_add_path(self, state, cell_path)
    }

    pub fn would_cross_existing(&self, u: usize, v: usize) -> bool {
        let known_key = u * self.cell_count + v;
        let segments_now = self.segments.len();
        if let Some(&(segs, crossed)) = self.cross_known.borrow().get(&known_key) {
            if segs == segments_now {
                return crossed;
            }
        }
        let crosses = planar_road_graph_state_crosses_existing(self, u, v);
        self.cross_known.borrow_mut().insert(known_key, (segments_now, crosses));
        crosses
    }

    /// `wouldCrossExisting(u, v)` for the half-edge `i` from `u` to its neighbour `v`: the same
    /// answer, kept incrementally. The test is "some segment not touching u or v properly crosses
    /// (u, v)", unless (u, v) is itself an edge; segments and edges are only ever added. So a step
    /// seen crossing keeps crossing (while it is not an edge), and one seen clear of the first `k`
    /// segments only needs segments `k..` checked.
    pub fn would_cross_existing_at(&self, u: usize, v: usize, i: usize) -> bool {
        let now = self.segments.len();
        let mut cache = self.cross_by_half_edge.borrow_mut();
        if cache.is_empty() {
            cache.resize(self.dry_half_edge.len(), (0, false));
        }
        let (k, crossed) = cache[i];
        if k as usize == now {
            return crossed;
        }
        let cc = self.cell_count;
        let crosses = if self.edge_numbers.contains(&(if u < v { u * cc + v } else { v * cc + u })) {
            false
        } else if crossed {
            true
        } else {
            planar_road_graph_state_crosses_since(self, u, v, k as usize)
        };
        cache[i] = (now as u32, crosses);
        crosses
    }

    pub fn find_short_existing_subpath(&self, start_c: usize, goal_c: usize, max_hops: usize) -> Option<Vec<usize>> {
        planar_road_graph_state_find_short_existing_subpath(self, start_c, goal_c, max_hops)
    }

    pub fn has_short_existing_hop_path(&self, start_c: usize, goal_c: usize, max_hops: usize) -> bool {
        self.find_short_existing_subpath(start_c, goal_c, max_hops).is_some()
    }

    pub fn collapse_short_bypass_chords(&self, state: &WorldState, cell_path: &[usize], settlement_cells: &FxHashSet<usize>) -> Vec<usize> {
        planar_road_graph_state_collapse_short_bypass_chords(self, state, cell_path, settlement_cells)
    }
}
