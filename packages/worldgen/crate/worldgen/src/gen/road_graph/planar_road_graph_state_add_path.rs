//! Planar road graph state add path helpers (`planar_road_graph_state_add_path`, `planar_road_graph_state_crosses_since`) for road graph.

use super::compute_delaunay_and_urquhart_edges::{road_edge_key, segments_properly_cross_2d, NeighborDist, PlanarRoadGraphState, RoadSegment, ROAD_GRID_SIZE};
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use std::cell::RefCell;

thread_local! {
    static CROSS_SEEN_TICK: RefCell<(Vec<u64>, u64)> = const { RefCell::new((Vec::new(), 0)) };
}

pub(crate) fn clear_cross_seen_tls() {
    CROSS_SEEN_TICK.with(|c| *c.borrow_mut() = (Vec::new(), 0));
}

/// Adds the path's new cells to the graph's nodes, counting each for its neighbours.
fn add_path_nodes(self_: &mut PlanarRoadGraphState, state: &WorldState, cell_path: &[usize]) {
    let mesh = &state.mesh;
    for &c in cell_path {
        if !self_.nodes.contains(&c) {
            self_.nodes.insert(c);
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for k in s..e {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                if self_.near_road_node_count[nb] < 255 {
                    self_.near_road_node_count[nb] += 1;
                }
            }
        }
    }
}

/// Adds the road segment `u -> v` to the segment list and to every grid bucket it spans.
fn add_segment(self_: &mut PlanarRoadGraphState, u: usize, v: usize) {
    let ax = self_.node_nx[u];
    let ay = self_.node_ny[u];
    let bx = self_.node_nx[v];
    let by = self_.node_ny[v];
    let seg_idx = self_.segments.len();
    self_.segments.push(RoadSegment { u, v, ax, ay, bx, by });
    let x0 = self_.bucket_coord_x(if ax < bx { ax } else { bx });
    let x1 = self_.bucket_coord_x(if ax > bx { ax } else { bx });
    let y0 = self_.bucket_coord_y(if ay < by { ay } else { by });
    let y1 = self_.bucket_coord_y(if ay > by { ay } else { by });
    for by_cell in y0..=y1 {
        let row_offset = by_cell * ROAD_GRID_SIZE;
        for bx_cell in x0..=x1 {
            self_.seg_buckets[row_offset + bx_cell].push(seg_idx as u32);
        }
    }
}

/// `PlanarRoadGraphState.addPath`.
pub fn planar_road_graph_state_add_path(self_: &mut PlanarRoadGraphState, state: &WorldState, cell_path: &[usize]) {
    let mesh = &state.mesh;
    add_path_nodes(self_, state, cell_path);
    for i in 0..cell_path.len().saturating_sub(1) {
        let u = cell_path[i];
        let v = cell_path[i + 1];
        if u == v {
            continue;
        }
        let key = road_edge_key(u, v);
        if self_.edges.contains(&key) {
            continue;
        }
        self_.edges.insert(key);
        for (a, b) in [(u, v), (v, u)] {
            for k in mesh.cell_neighbor_offsets[a] as usize..mesh.cell_neighbor_offsets[a + 1] as usize {
                if mesh.cell_neighbor_ids[k] as usize == b {
                    self_.edge_by_half_edge[k] = true;
                }
            }
        }
        let cc = mesh.cell_count as usize;
        self_.edge_numbers.insert(if u < v { u * cc + v } else { v * cc + u });
        add_segment(self_, u, v);
        self_.node_neighbors.entry(u).or_default().insert(v);
        self_.node_neighbors.entry(v).or_default().insert(u);

        let meta = &state.meta;
        let edge_dist = haversine_meters(
            mesh.cell_lon[u] as f64,
            mesh.cell_lat[u] as f64,
            mesh.cell_lon[v] as f64,
            mesh.cell_lat[v] as f64,
            meta.planet_radius_meters,
        );
        self_.node_neighbor_dists.entry(u).or_default().push(NeighborDist { to: v, dist: edge_dist });
        self_.node_neighbor_dists.entry(v).or_default().push(NeighborDist { to: u, dist: edge_dist });
    }
}

/// The segment scan of `crossesExisting` over segments `first..` only (the edge check is the
/// caller's). Bucket lists hold segment indexes in increasing order, so each is read from its end.
pub(crate) fn planar_road_graph_state_crosses_since(self_: &PlanarRoadGraphState, u: usize, v: usize, first: usize) -> bool {
    let ax = self_.node_nx[u];
    let ay = self_.node_ny[u];
    let bx = self_.node_nx[v];
    let by = self_.node_ny[v];
    let x0 = self_.bucket_coord_x(if ax < bx { ax } else { bx });
    let x1 = self_.bucket_coord_x(if ax > bx { ax } else { bx });
    let y0 = self_.bucket_coord_y(if ay < by { ay } else { by });
    let y1 = self_.bucket_coord_y(if ay > by { ay } else { by });
    CROSS_SEEN_TICK.with(|cell| {
        let mut guard = cell.borrow_mut();
        let (seen, tick_counter) = &mut *guard;
        if seen.len() < self_.segments.len() {
            seen.resize(self_.segments.len().next_power_of_two().max(256), 0);
        }
        *tick_counter = tick_counter.wrapping_add(1);
        let tick = *tick_counter;
        for by_cell in y0..=y1 {
            let row_offset = by_cell * ROAD_GRID_SIZE;
            for bx_cell in x0..=x1 {
                let bucket = &self_.seg_buckets[row_offset + bx_cell];
                for &seg_idx in bucket.iter().rev() {
                    let seg_idx = seg_idx as usize;
                    if seg_idx < first {
                        break;
                    }
                    if seen[seg_idx] == tick {
                        continue;
                    }
                    seen[seg_idx] = tick;
                    let seg = &self_.segments[seg_idx];
                    if seg.u == u || seg.u == v || seg.v == u || seg.v == v {
                        continue;
                    }
                    if segments_properly_cross_2d(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by) {
                        return true;
                    }
                }
            }
        }
        false
    })
}

