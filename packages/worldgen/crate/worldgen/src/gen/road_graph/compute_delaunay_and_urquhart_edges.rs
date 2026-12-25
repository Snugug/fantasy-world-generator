//! Index into `mesh.cellNeighborIds` of the half-edge u -> v; panics when u and v are not neighbours.

use super::get_route_spatial_cache::DEG_TO_RAD;
use super::planar_road_graph_state_add_path::planar_road_graph_state_crosses_since;
use super::planar_road_graph_state_add_path::{
    planar_road_graph_state_add_path, };
use crate::core::{Settlement, WorldState};
use crate::core::geo::{haversine_meters, lon_lat_to_mercator_normalized};
use crate::gen::triangulation::Triangulation;
use rustc_hash::FxHashSet;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicI8, AtomicU32, Ordering};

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

#[allow(clippy::too_many_arguments)]
pub fn segments_properly_cross_2d(ax: f64, ay: f64, bx: f64, by: f64, cx: f64, cy: f64, dx: f64, dy: f64) -> bool {
    let min_abx = f64::min(ax, bx);
    let max_abx = f64::max(ax, bx);
    let min_cdx = f64::min(cx, dx);
    let max_cdx = f64::max(cx, dx);
    if max_abx < min_cdx || max_cdx < min_abx {
        return false;
    }
    let min_aby = f64::min(ay, by);
    let max_aby = f64::max(ay, by);
    let min_cdy = f64::min(cy, dy);
    let max_cdy = f64::max(cy, dy);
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
    pub neighbors_by_id: BTreeMap<u32, Vec<&'a Settlement>>,
}

fn by_dist(x: &SettlementEdge, y: &SettlementEdge) -> std::cmp::Ordering {
    x.dist.total_cmp(&y.dist).then(x.a.id.cmp(&y.a.id)).then(x.b.id.cmp(&y.b.id))
}

/// The Delaunay edges between `nodes` as `(i, j, dist)` by pair key (in key order), and the
/// keys of each triangle's longest edge (which the Urquhart graph drops).
type DelaunayPairs = (BTreeMap<(usize, usize), (usize, usize, f64)>, FxHashSet<(usize, usize)>);

/// Triangulates the nodes (2D, longitudes scaled by `cos_lat`) and measures every edge.
fn delaunay_pairs(nodes: &[&Settlement], cos_lat: f64, planet_radius_meters: f64) -> DelaunayPairs {
    let coords: Vec<[f64; 2]> = nodes.iter().map(|s| [s.lon * cos_lat, s.lat]).collect();
    let del = Triangulation::new(&coords);
    let pair_key = |i: usize, j: usize| if i < j { (i, j) } else { (j, i) };
    // (i, j, dist) by pair key, in insertion order.
    let mut edge_map: BTreeMap<(usize, usize), (usize, usize, f64)> = BTreeMap::new();
    let mut dropped_from_urquhart: FxHashSet<(usize, usize)> = FxHashSet::default();

    let register_pair = |edge_map: &mut BTreeMap<(usize, usize), (usize, usize, f64)>, i: usize, j: usize| -> f64 {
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
    (edge_map, dropped_from_urquhart)
}

/// The proximity graph of exactly two settlements: the one edge between them.
fn two_node_proximity_graph<'a>(a: &'a Settlement, b: &'a Settlement, planet_radius_meters: f64) -> SettlementProximityGraph<'a> {
    let dist = haversine_meters(a.lon, a.lat, b.lon, b.lat, planet_radius_meters);
    let edge = if a.id < b.id { SettlementEdge { a, b, dist } } else { SettlementEdge { a: b, b: a, dist } };
    let mut graph = SettlementProximityGraph::default();
    graph.urquhart.push(edge);
    graph.delaunay.push(edge);
    graph.neighbors_by_id.insert(a.id, vec![b]);
    graph.neighbors_by_id.insert(b.id, vec![a]);
    graph
}

/// Builds the 2D cosine-corrected Delaunay triangulation and its Urquhart subgraph plus 1-ring
/// Delaunay neighbour lists.
pub fn compute_delaunay_and_urquhart_edges<'a>(nodes: &[&'a Settlement], planet_radius_meters: f64) -> SettlementProximityGraph<'a> {
    let mut urquhart: Vec<SettlementEdge<'a>> = Vec::new();
    let mut delaunay: Vec<SettlementEdge<'a>> = Vec::new();
    let mut neighbors_by_id: BTreeMap<u32, Vec<&'a Settlement>> = BTreeMap::new();
    let count = nodes.len();
    if count < 2 {
        return SettlementProximityGraph { urquhart, delaunay, neighbors_by_id };
    }
    if count == 2 {
        return two_node_proximity_graph(nodes[0], nodes[1], planet_radius_meters);
    }

    let mut lat_sum = 0.0;
    for n in nodes {
        lat_sum += n.lat;
    }
    let cos_lat = f64::max(0.15, f64::cos((lat_sum / count as f64) * DEG_TO_RAD));
    let (edge_map, dropped_from_urquhart) = delaunay_pairs(nodes, cos_lat, planet_radius_meters);

    let mut adj_temp: BTreeMap<u32, Vec<(&'a Settlement, f64)>> = BTreeMap::new();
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

    delaunay.sort_by(by_dist);
    urquhart.sort_by(by_dist);

    for (sid, list) in adj_temp.iter_mut() {
        list.sort_by(|x, y| x.1.total_cmp(&y.1).then(x.0.id.cmp(&y.0.id)));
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
#[derive(Debug)]
pub struct PlanarRoadGraphState {
    pub edges: BTreeSet<RoadEdgeKey>,
    pub nodes: BTreeSet<usize>,
    pub near_road_node_count: Vec<u8>,
    pub dry_half_edge: Vec<AtomicI8>,
    pub node_neighbors: BTreeMap<usize, BTreeSet<usize>>,
    pub node_neighbor_dists: BTreeMap<usize, Vec<NeighborDist>>,
    pub segments: Vec<RoadSegment>,
    pub seg_buckets: Vec<Vec<u32>>,
    pub(crate) min_nx: f64,
    pub(crate) min_ny: f64,
    pub(crate) inv_span_nx: f64,
    pub(crate) inv_span_ny: f64,
    pub node_nx: Vec<f64>,
    pub node_ny: Vec<f64>,
    pub cell_count: usize,
    /// `would_cross_existing_at`'s answers by half-edge: `(segments_checked << 1) | crossed`.
    cross_by_half_edge: Vec<AtomicU32>,
    /// `edges` again, by mesh half-edge (both halves of each edge between mesh neighbours).
    pub edge_by_half_edge: Vec<bool>,
    /// The grid bucket `[x, y]` of each node; empty when some node coordinate is NaN (the bucket
    /// of the lesser of two coordinates is then not the lesser of their buckets).
    pub(crate) node_bucket: Vec<[u8; 2]>,
    /// One past the highest segment index listed in each grid bucket (0 when it lists none).
    pub(crate) seg_bucket_end: Vec<u32>,
}

impl PlanarRoadGraphState {
    pub fn new(state: &WorldState, node_nx: Vec<f64>, node_ny: Vec<f64>) -> Self {
        let bounds = &state.meta.bounds;
        let [nx0, ny0] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
        let [nx1, ny1] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
        let span_x = f64::max(1e-6, (nx1 - nx0).abs());
        let span_y = f64::max(1e-6, (ny1 - ny0).abs());
        let n = state.mesh.cell_count as usize;
        let he_len = state.mesh.cell_neighbor_ids.len();
        let mut graph = PlanarRoadGraphState {
            edges: BTreeSet::new(),
            nodes: BTreeSet::new(),
            near_road_node_count: vec![0; n],
            dry_half_edge: (0..he_len).map(|_| AtomicI8::new(0)).collect(),
            node_neighbors: BTreeMap::new(),
            node_neighbor_dists: BTreeMap::new(),
            segments: Vec::new(),
            seg_buckets: vec![Vec::new(); ROAD_GRID_SIZE * ROAD_GRID_SIZE],
            min_nx: f64::min(nx0, nx1),
            min_ny: f64::min(ny0, ny1),
            inv_span_nx: ROAD_GRID_SIZE as f64 / span_x,
            inv_span_ny: ROAD_GRID_SIZE as f64 / span_y,
            node_nx,
            node_ny,
            cell_count: n,
            cross_by_half_edge: (0..he_len).map(|_| AtomicU32::new(0)).collect(),
            edge_by_half_edge: vec![false; he_len],
            node_bucket: Vec::new(),
            seg_bucket_end: vec![0; ROAD_GRID_SIZE * ROAD_GRID_SIZE],
        };
        if graph.node_nx.iter().chain(graph.node_ny.iter()).all(|c| !c.is_nan()) {
            graph.node_bucket = (0..graph.node_nx.len().min(graph.node_ny.len()))
                .map(|c| [graph.bucket_coord_x(graph.node_nx[c]) as u8, graph.bucket_coord_y(graph.node_ny[c]) as u8])
                .collect();
        }
        graph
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

    /// `wouldCrossExisting(u, v)` for the half-edge `i` from `u` to its neighbour `v`: the same
    /// answer, kept incrementally. The test is "some segment not touching u or v properly crosses
    /// (u, v)", unless (u, v) is itself an edge; segments and edges are only ever added. So a step
    /// seen crossing keeps crossing (while it is not an edge), and one seen clear of the first `k`
    /// segments only needs segments `k..` checked.
    pub fn would_cross_existing_at(&self, u: usize, v: usize, i: usize) -> bool {
        let now = self.segments.len() as u32;
        let packed = self.cross_by_half_edge[i].load(Ordering::Relaxed);
        let k = packed >> 1;
        let crossed = (packed & 1) != 0;
        if k == now {
            return crossed;
        }
        // `i` is the half-edge from `u` to `v`, so `edge_by_half_edge[i]` says whether (u, v) is an edge.
        let crosses = if self.edge_by_half_edge[i] {
            false
        } else if crossed {
            true
        } else {
            planar_road_graph_state_crosses_since(self, u, v, k as usize)
        };
        self.cross_by_half_edge[i].store((now << 1) | u32::from(crosses), Ordering::Relaxed);
        crosses
    }

}
