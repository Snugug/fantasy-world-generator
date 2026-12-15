//! Spatial bucket index, path insertion, crossing queries, and rolled-graph mutations on `PlanarRailGraphState`.

use super::dry_land::edge_key;
use super::graph::{PlanarRailGraphState, RAIL_GRID_SIZE};
use super::graph_nodes::{BucketSeg, RailSegmentMerc};
use super::plan_memo::mix_bits;
use super::step_ground::segments_properly_cross_2d;
use std::rc::Rc;

impl<'a> PlanarRailGraphState<'a> {
    #[inline]
    pub(crate) fn seg_box_cells(&self, u: u32, v: u32) -> (usize, usize, usize, usize) {
        let bxu = self.nodes_xy.cell_bx[u as usize] as usize;
        let bxv = self.nodes_xy.cell_bx[v as usize] as usize;
        let byu = self.nodes_xy.cell_by[u as usize] as usize;
        let byv = self.nodes_xy.cell_by[v as usize] as usize;
        if bxu < bxv {
            if byu < byv { (bxu, bxv, byu, byv) } else { (bxu, bxv, byv, byu) }
        } else if byu < byv {
            (bxv, bxu, byu, byv)
        } else {
            (bxv, bxu, byv, byu)
        }
    }

    /// `addPath(cellPath)`.
    pub fn add_path(&mut self, cell_path: &[u32]) {
        let state = self.state;
        let mesh = &state.mesh;
        for &c in cell_path {
            if self.node_flag[c as usize] == 1 {
                continue;
            }
            self.node_flag[c as usize] = 1;
            self.near_rail_cell[c as usize] = 1;
            self.rail_ring_dist[c as usize] = 0;
            let s = mesh.cell_neighbor_offsets[c as usize] as usize;
            let e = mesh.cell_neighbor_offsets[c as usize + 1] as usize;
            for k in s..e {
                let nb = mesh.cell_neighbor_ids[k] as usize;
                self.near_rail_cell[nb] = 1;
                if self.rail_ring_dist[nb] > 1 {
                    self.rail_ring_dist[nb] = 1;
                }
                if self.near_rail_node_count[nb] < 255 {
                    self.near_rail_node_count[nb] += 1;
                }
                if self.ring_spread[nb] == 1 {
                    continue;
                }
                self.ring_spread[nb] = 1;
                let s2 = mesh.cell_neighbor_offsets[nb] as usize;
                let e2 = mesh.cell_neighbor_offsets[nb + 1] as usize;
                for k2 in s2..e2 {
                    let nb2 = mesh.cell_neighbor_ids[k2] as usize;
                    if self.rail_ring_dist[nb2] > 2 {
                        self.rail_ring_dist[nb2] = 2;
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
            let key = edge_key(u, v);
            if !self.edges.insert(key) {
                continue;
            }
            self.mark_built_half_edges(u, v);
            self.mark_built_half_edges(v, u);
            let ax = self.node_nx(u);
            let ay = self.node_ny(u);
            let bx = self.node_nx(v);
            let by = self.node_ny(v);
            let seg_idx = self.segments.len();
            self.segments.push(RailSegmentMerc { u, v, ax, ay, bx, by });
            self.seg_epoch += 1;
            if seg_idx >= self.seg_seen_tick.len() {
                let next = self.seg_seen_tick.len() * 2;
                self.seg_seen_tick.resize(next, 0);
            }
            let bseg = BucketSeg { seg_idx: seg_idx as u32, u, v, ax, ay, bx, by };
            let (x0, x1, y0, y1) = self.seg_box_cells(u, v);
            let sig = if u < v { mix_bits(u as i32, v as i32) } else { mix_bits(v as i32, u as i32) };
            for by_cell in y0..=y1 {
                let row_offset = by_cell * RAIL_GRID_SIZE;
                for bx_cell in x0..=x1 {
                    let b = row_offset + bx_cell;
                    self.seg_buckets[b].push(bseg);
                    self.bucket_sig[b] = self.bucket_sig[b].wrapping_add(sig);
                }
            }
            self.node_neighbors.add(u, v);
            self.node_neighbors.add(v, u);
        }
    }

    /// `ringOf(cell)`: cells within two cells of `cell` (kept in the shared ring cache).
    pub fn ring_of(&self, cell: u32) -> Rc<[u32]> {
        if let Some(kept) = self.ring_cache.rings.borrow().get(&cell) {
            return kept.clone();
        }
        let state = self.state;
        let mesh = &state.mesh;
        let mut out: Vec<u32> = vec![cell];
        let mut from = 0usize;
        for _hop in 0..2 {
            let to = out.len();
            for i in from..to {
                let c = out[i] as usize;
                for k in mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize {
                    let nb = mesh.cell_neighbor_ids[k];
                    if !out.contains(&nb) {
                        out.push(nb);
                    }
                }
            }
            from = to;
        }
        let rc: Rc<[u32]> = out.into();
        self.ring_cache.rings.borrow_mut().insert(cell, rc.clone());
        rc
    }

    /// `markStation(cell)`.
    pub fn mark_station(&mut self, cell: u32) {
        let ring = self.ring_of(cell);
        for &c in ring.iter() {
            self.station_ring[c as usize] = 1;
        }
    }

    pub(crate) fn mark_built_half_edges(&mut self, u: u32, v: u32) {
        let state = self.state;
        let mesh = &state.mesh;
        let e = mesh.cell_neighbor_offsets[u as usize + 1] as usize;
        for he in mesh.cell_neighbor_offsets[u as usize] as usize..e {
            if mesh.cell_neighbor_ids[he] == v {
                self.built_half_edge[he] = 1;
            }
        }
    }

    /// Whether mesh half-edge `he` (u -> v) would properly cross a built segment it does not share an end with.
    pub fn would_cross_existing(&mut self, he: u32, u: u32, v: u32) -> bool {
        let h = he as usize;
        if self.built_half_edge[h] == 1 {
            return false;
        }
        let read = self.buckets_read.is_some();
        if !read && self.segments.is_empty() {
            return false;
        }
        if self.cross_known.is_none() {
            self.cross_known = Some(vec![0; self.built_half_edge.len()]);
        }
        let stamp_now = ((self.seg_epoch as i32).wrapping_add(1)) << 1;
        let had = self.cross_known.as_ref().unwrap()[h];
        let is_known = had >> 1 == stamp_now >> 1;
        if !read && is_known {
            return (had & 1) == 1;
        }
        let (x0, x1, y0, y1) = self.seg_box_cells(u, v);
        if read {
            let gen = self.bucket_read_gen;
            let list = self.buckets_read.as_mut().unwrap();
            if x0 == x1 && y0 == y1 {
                let b = y0 * RAIL_GRID_SIZE + x0;
                if self.bucket_read_stamp[b] != gen {
                    self.bucket_read_stamp[b] = gen;
                    list.push(b as u32);
                }
            } else {
                for by_cell in y0..=y1 {
                    let row = by_cell * RAIL_GRID_SIZE;
                    for bx_cell in x0..=x1 {
                        let b = row + bx_cell;
                        if self.bucket_read_stamp[b] != gen {
                            self.bucket_read_stamp[b] = gen;
                            list.push(b as u32);
                        }
                    }
                }
            }
            if is_known {
                return (had & 1) == 1;
            }
        }
        if self.segments.is_empty() {
            self.cross_known.as_mut().unwrap()[h] = stamp_now;
            return false;
        }
        let ax = self.node_nx(u);
        let ay = self.node_ny(u);
        let bx = self.node_nx(v);
        let by = self.node_ny(v);
        if x0 == x1 && y0 == y1 {
            let bucket = &self.seg_buckets[y0 * RAIL_GRID_SIZE + x0];
            for seg in bucket {
                if seg.u == u || seg.u == v || seg.v == u || seg.v == v {
                    continue;
                }
                if segments_properly_cross_2d(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by) {
                    self.cross_known.as_mut().unwrap()[h] = stamp_now | 1;
                    return true;
                }
            }
            self.cross_known.as_mut().unwrap()[h] = stamp_now;
            return false;
        }
        self.check_tick = self.check_tick.wrapping_add(1);
        let tick = self.check_tick;
        for by_cell in y0..=y1 {
            let row_offset = by_cell * RAIL_GRID_SIZE;
            for bx_cell in x0..=x1 {
                let bucket = &self.seg_buckets[row_offset + bx_cell];
                for seg in bucket {
                    let si = seg.seg_idx as usize;
                    if self.seg_seen_tick[si] == tick {
                        continue;
                    }
                    self.seg_seen_tick[si] = tick;
                    if seg.u == u || seg.u == v || seg.v == u || seg.v == v {
                        continue;
                    }
                    if segments_properly_cross_2d(ax, ay, bx, by, seg.ax, seg.ay, seg.bx, seg.by) {
                        self.cross_known.as_mut().unwrap()[h] = stamp_now | 1;
                        return true;
                    }
                }
            }
        }
        self.cross_known.as_mut().unwrap()[h] = stamp_now;
        false
    }

    /// Rolled graphs: edge {u, v} laid as `add_path` lays a new one (neighbour lists aside); returns its segment.
    pub(crate) fn edge_on(&mut self, u: u32, v: u32) -> u32 {
        self.edges.insert(edge_key(u, v));
        self.mark_built_half_edges(u, v);
        self.mark_built_half_edges(v, u);
        let ax = self.node_nx(u);
        let ay = self.node_ny(u);
        let bx = self.node_nx(v);
        let by = self.node_ny(v);
        let seg_idx = self.segments.len();
        self.segments.push(RailSegmentMerc { u, v, ax, ay, bx, by });
        self.seg_epoch += 1;
        if seg_idx >= self.seg_seen_tick.len() {
            let next = self.seg_seen_tick.len() * 2;
            self.seg_seen_tick.resize(next, 0);
        }
        let bseg = BucketSeg { seg_idx: seg_idx as u32, u, v, ax, ay, bx, by };
        let sig = if u < v { mix_bits(u as i32, v as i32) } else { mix_bits(v as i32, u as i32) };
        let (x0, x1, y0, y1) = self.seg_box_cells(u, v);
        for by_cell in y0..=y1 {
            for bx_cell in x0..=x1 {
                let b = by_cell * RAIL_GRID_SIZE + bx_cell;
                self.seg_buckets[b].push(bseg);
                self.bucket_sig[b] = self.bucket_sig[b].wrapping_add(sig);
            }
        }
        seg_idx as u32
    }

    /// Rolled graphs: edge {u, v} (segment `seg_idx`) taken up again.
    pub(crate) fn edge_off(&mut self, u: u32, v: u32, seg_idx: u32) {
        self.edges.remove(&edge_key(u, v));
        for (a, b) in [(u, v), (v, u)] {
            let mesh = &self.state.mesh;
            for he in mesh.cell_neighbor_offsets[a as usize] as usize..mesh.cell_neighbor_offsets[a as usize + 1] as usize {
                if mesh.cell_neighbor_ids[he] == b {
                    self.built_half_edge[he] = 0;
                }
            }
        }
        self.seg_epoch += 1;
        let sig = if u < v { mix_bits(u as i32, v as i32) } else { mix_bits(v as i32, u as i32) };
        let (x0, x1, y0, y1) = self.seg_box_cells(u, v);
        for by_cell in y0..=y1 {
            for bx_cell in x0..=x1 {
                let b = by_cell * RAIL_GRID_SIZE + bx_cell;
                let bucket = &mut self.seg_buckets[b];
                if let Some(i) = bucket.iter().position(|x| x.seg_idx == seg_idx) {
                    bucket.swap_remove(i);
                }
                self.bucket_sig[b] = self.bucket_sig[b].wrapping_sub(sig);
            }
        }
    }
}
