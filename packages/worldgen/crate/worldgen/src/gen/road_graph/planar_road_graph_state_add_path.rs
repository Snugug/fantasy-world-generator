//! Port of packages/generator/src/road-graph/planar-road-graph-state-add-path.ts.

use super::compute_delaunay_and_urquhart_edges::{road_edge_key, segments_properly_cross_2d, NeighborDist, PlanarRoadGraphState, RoadSegment, ROAD_GRID_SIZE};
use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;

/// `PlanarRoadGraphState.addPath`.
pub fn planar_road_graph_state_add_path(self_: &mut PlanarRoadGraphState, state: &WorldState, cell_path: &[usize]) {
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
        let ax = self_.node_nx[u];
        let ay = self_.node_ny[u];
        let bx = self_.node_nx[v];
        let by = self_.node_ny[v];
        let seg_idx = self_.segments.len();
        self_.segments.push(RoadSegment { u, v, ax, ay, bx, by });
        {
            let mut tick = self_.seg_seen_tick.borrow_mut();
            if seg_idx >= tick.len() {
                let len = tick.len() * 2;
                tick.resize(len, 0);
            }
        }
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
        self_.node_neighbors.entry(u).or_insert_with(JsSet::default).insert(v);
        self_.node_neighbors.entry(v).or_insert_with(JsSet::default).insert(u);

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

/// `PlanarRoadGraphState.crossesExisting`.
pub fn planar_road_graph_state_crosses_existing(self_: &PlanarRoadGraphState, u: usize, v: usize) -> bool {
    let cc = self_.cell_count;
    if self_.edge_numbers.contains(&(if u < v { u * cc + v } else { v * cc + u })) {
        return false;
    }
    let ax = self_.node_nx[u];
    let ay = self_.node_ny[u];
    let bx = self_.node_nx[v];
    let by = self_.node_ny[v];
    let x0 = self_.bucket_coord_x(if ax < bx { ax } else { bx });
    let x1 = self_.bucket_coord_x(if ax > bx { ax } else { bx });
    let y0 = self_.bucket_coord_y(if ay < by { ay } else { by });
    let y1 = self_.bucket_coord_y(if ay > by { ay } else { by });
    let tick = self_.check_tick.get() + 1;
    self_.check_tick.set(tick);
    let mut seen = self_.seg_seen_tick.borrow_mut();
    for by_cell in y0..=y1 {
        let row_offset = by_cell * ROAD_GRID_SIZE;
        for bx_cell in x0..=x1 {
            let bucket = &self_.seg_buckets[row_offset + bx_cell];
            for &seg_idx in bucket {
                let seg_idx = seg_idx as usize;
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
    let tick = self_.check_tick.get() + 1;
    self_.check_tick.set(tick);
    let mut seen = self_.seg_seen_tick.borrow_mut();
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
}

/// `PlanarRoadGraphState.findShortExistingSubpath`.
pub fn planar_road_graph_state_find_short_existing_subpath(
    self_: &PlanarRoadGraphState,
    start_c: usize,
    goal_c: usize,
    max_hops: usize,
) -> Option<Vec<usize>> {
    if !self_.nodes.contains(&start_c) || !self_.nodes.contains(&goal_c) {
        return None;
    }
    // prev (-1 for the start) and depth by cell; only lookups, the queue keeps the order.
    let mut prev_map: JsMap<usize, (i64, usize)> = JsMap::default();
    prev_map.insert(start_c, (-1, 0));
    let mut queue: Vec<usize> = vec![start_c];
    let mut q = 0;
    while q < queue.len() {
        let cur = queue[q];
        q += 1;
        let depth = prev_map[&cur].1;
        if cur == goal_c {
            let mut rev = vec![goal_c];
            let mut p = prev_map[&goal_c].0;
            while p != -1 {
                rev.push(p as usize);
                p = prev_map[&(p as usize)].0;
            }
            rev.reverse();
            return Some(rev);
        }
        if depth >= max_hops {
            continue;
        }
        let Some(nbs) = self_.node_neighbors.get(&cur) else { continue };
        for &nb in nbs {
            if !prev_map.contains_key(&nb) {
                prev_map.insert(nb, (cur as i64, depth + 1));
                queue.push(nb);
            }
        }
    }
    None
}

/// `PlanarRoadGraphState.collapseShortBypassChords`.
pub fn planar_road_graph_state_collapse_short_bypass_chords(
    self_: &PlanarRoadGraphState,
    state: &WorldState,
    cell_path: &[usize],
    settlement_cells: &FxHashSet<usize>,
) -> Vec<usize> {
    if self_.edges.is_empty() || cell_path.len() < 3 {
        return cell_path.to_vec();
    }
    let mesh = &state.mesh;
    let r = state.meta.planet_radius_meters;
    let step_len = |a: usize, b: usize| {
        haversine_meters(mesh.cell_lon[a] as f64, mesh.cell_lat[a] as f64, mesh.cell_lon[b] as f64, mesh.cell_lat[b] as f64, r)
    };
    let mut out: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < cell_path.len() {
        let u = cell_path[i];
        out.push(u);
        if i == cell_path.len() - 1 {
            break;
        }
        if !self_.nodes.contains(&u) || self_.edges.contains(&road_edge_key(u, cell_path[i + 1])) {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        let mut has_new_settlement = false;
        while j < cell_path.len() && !self_.nodes.contains(&cell_path[j]) && j - i <= 8 {
            if settlement_cells.contains(&cell_path[j]) {
                has_new_settlement = true;
                break;
            }
            j += 1;
        }
        if !has_new_settlement && j < cell_path.len() && j - i <= 8 && self_.nodes.contains(&cell_path[j]) {
            if let Some(existing_sub) = self_.find_short_existing_subpath(u, cell_path[j], (j - i) + 2) {
                if existing_sub.len() >= 2 {
                    let mut chord_len = 0.0;
                    for k in i..j {
                        chord_len += step_len(cell_path[k], cell_path[k + 1]);
                    }
                    let mut exist_len = 0.0;
                    for k in 0..existing_sub.len() - 1 {
                        exist_len += step_len(existing_sub[k], existing_sub[k + 1]);
                    }
                    if exist_len <= chord_len * 1.32 {
                        out.extend_from_slice(&existing_sub[1..existing_sub.len() - 1]);
                        i = j;
                        continue;
                    }
                }
            }
        }
        i += 1;
    }
    out
}
