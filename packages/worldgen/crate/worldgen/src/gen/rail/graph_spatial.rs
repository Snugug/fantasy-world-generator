//! The track grid of a rail graph: laying and taking up track, the rings round it, and whether a
//! new step would cross track already laid.

use super::dry_land::edge_key;
use super::graph::{PlanarRailGraphState, RAIL_GRID_SIZE};
use super::graph_nodes::{BucketSeg, RailSegmentMerc};
use super::plan_memo::mix_bits;
use super::step_ground::segments_properly_cross_2d;
use std::rc::Rc;

/// The track grid squares in a box (x0, x1, y0, y1), row by row.
fn grid_squares((x0, x1, y0, y1): (usize, usize, usize, usize)) -> impl Iterator<Item = usize> {
    (y0..=y1).flat_map(move |y| (x0..=x1).map(move |x| y * RAIL_GRID_SIZE + x))
}

/// What a segment u-v adds to the signature of each square it lies in.
fn seg_sig(u: u32, v: u32) -> i32 {
    if u < v {
        mix_bits(u as i32, v as i32)
    } else {
        mix_bits(v as i32, u as i32)
    }
}

impl PlanarRailGraphState<'_> {
    /// The box of track grid squares (x0, x1, y0, y1) the segment u-v lies in.
    #[inline]
    pub(crate) fn seg_box_cells(&self, u: u32, v: u32) -> (usize, usize, usize, usize) {
        let (bxu, bxv) = (self.nodes_xy.cell_bx[u as usize] as usize, self.nodes_xy.cell_bx[v as usize] as usize);
        let (byu, byv) = (self.nodes_xy.cell_by[u as usize] as usize, self.nodes_xy.cell_by[v as usize] as usize);
        (bxu.min(bxv), bxu.max(bxv), byu.min(byv), byu.max(byv))
    }

    /// Lays the track along `cell_path`.
    pub fn add_path(&mut self, cell_path: &[u32]) {
        for &c in cell_path {
            self.mark_on_track(c);
        }
        for w in cell_path.windows(2) {
            let (u, v) = (w[0], w[1]);
            if u == v || !self.edges.insert(edge_key(u, v)) {
                continue;
            }
            self.lay_segment(u, v);
            self.node_neighbors.add(u, v);
            self.node_neighbors.add(v, u);
        }
    }

    /// Marks cell `c` on track, and the rings one and two cells round it.
    fn mark_on_track(&mut self, c: u32) {
        let mesh = &self.state.mesh;
        if self.node_flag[c as usize] == 1 {
            return;
        }
        self.node_flag[c as usize] = 1;
        self.rail_ring_dist[c as usize] = 0;
        for &nb in mesh.neighbors(c) {
            let nb_ix = nb as usize;
            self.rail_ring_dist[nb_ix] = self.rail_ring_dist[nb_ix].min(1);
            if self.ring_spread[nb_ix] == 1 {
                continue;
            }
            self.ring_spread[nb_ix] = 1;
            for &nb2 in mesh.neighbors(nb) {
                self.rail_ring_dist[nb2 as usize] = self.rail_ring_dist[nb2 as usize].min(2);
            }
        }
    }

    /// Cells within two cells of `cell` (kept in the shared ring cache).
    pub fn ring_of(&self, cell: u32) -> Rc<[u32]> {
        if let Some(kept) = self.ring_cache.rings.borrow().get(&cell) {
            return kept.clone();
        }
        let mesh = &self.state.mesh;
        let mut out: Vec<u32> = vec![cell];
        let mut from = 0usize;
        for _hop in 0..2 {
            let to = out.len();
            for i in from..to {
                for &nb in mesh.neighbors(out[i]) {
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

    /// Marks the cells within two cells of station `cell`.
    pub fn mark_station(&mut self, cell: u32) {
        for &c in self.ring_of(cell).iter() {
            self.station_ring[c as usize] = 1;
        }
    }

    /// Sets the built flag of every half-edge from `u` to `v`.
    fn set_built_half_edges(&mut self, u: u32, v: u32, built: u8) {
        let mesh = &self.state.mesh;
        for he in mesh.half_edges(u) {
            if mesh.cell_neighbor_ids[he as usize] == v {
                self.built_half_edge[he as usize] = built;
            }
        }
    }

    /// Lays segment u-v on the track grid (its edge already in `edges`); returns its index.
    fn lay_segment(&mut self, u: u32, v: u32) -> u32 {
        self.set_built_half_edges(u, v, 1);
        self.set_built_half_edges(v, u, 1);
        let (ax, ay, bx, by) = (self.node_nx(u), self.node_ny(u), self.node_nx(v), self.node_ny(v));
        let seg_idx = self.segments.len();
        self.segments.push(RailSegmentMerc { u, v, ax, ay, bx, by });
        self.seg_epoch += 1;
        let ep = self.seg_epoch;
        if seg_idx >= self.seg_seen_tick.len() {
            let next = self.seg_seen_tick.len() * 2;
            self.seg_seen_tick.resize(next, 0);
        }
        let bseg = BucketSeg { seg_idx: seg_idx as u32, u, v, ax, ay, bx, by };
        let sig = seg_sig(u, v);
        for b in grid_squares(self.seg_box_cells(u, v)) {
            self.seg_buckets[b].push(bseg);
            self.bucket_sig[b] = self.bucket_sig[b].wrapping_add(sig);
            self.bucket_epoch[b] = ep;
        }
        seg_idx as u32
    }

    /// Whether mesh half-edge `he` (u -> v) would properly cross a built segment it does not share an
    /// end with. Answers are kept per grid-square epoch; squares read are recorded while asked to.
    pub fn would_cross_existing(&mut self, he: u32, u: u32, v: u32) -> bool {
        let h = he as usize;
        if self.built_half_edge[h] == 1 {
            return false;
        }
        let read = self.buckets_read.is_some();
        if !read && self.segments.is_empty() {
            return false;
        }
        let squares = self.seg_box_cells(u, v);
        let (x0, x1, y0, y1) = squares;
        if x0 == x1 && y0 == y1 {
            let b = y0 * RAIL_GRID_SIZE + x0;
            if read {
                let gen = self.bucket_read_gen;
                if self.bucket_read_stamp[b] != gen {
                    self.bucket_read_stamp[b] = gen;
                    self.buckets_read.as_mut().unwrap().push(b as u32);
                }
            }
            if self.seg_buckets[b].is_empty() {
                return false;
            }
            return self.cross_cached_for(h, self.bucket_epoch[b], squares, u, v);
        }
        let mut box_epoch = 0u32;
        let mut any_non_empty = false;
        let gen = self.bucket_read_gen;
        for y in y0..=y1 {
            let row = y * RAIL_GRID_SIZE;
            for x in x0..=x1 {
                let b = row + x;
                if read && self.bucket_read_stamp[b] != gen {
                    self.bucket_read_stamp[b] = gen;
                    self.buckets_read.as_mut().unwrap().push(b as u32);
                }
                if !self.seg_buckets[b].is_empty() {
                    any_non_empty = true;
                    box_epoch = box_epoch.max(self.bucket_epoch[b]);
                }
            }
        }
        if !any_non_empty {
            return false;
        }
        self.cross_cached_for(h, box_epoch, squares, u, v)
    }

    /// Records the grid squares spanned by edge `u - v` into `buckets_read` when recording is active.
    #[inline]
    pub fn record_edge_buckets(&mut self, u: u32, v: u32) {
        if self.buckets_read.is_none() {
            return;
        }
        let (x0, x1, y0, y1) = self.seg_box_cells(u, v);
        let gen = self.bucket_read_gen;
        let list = self.buckets_read.as_mut().unwrap();
        for y in y0..=y1 {
            let row = y * RAIL_GRID_SIZE;
            for x in x0..=x1 {
                let b = row + x;
                if self.bucket_read_stamp[b] != gen {
                    self.bucket_read_stamp[b] = gen;
                    list.push(b as u32);
                }
            }
        }
    }

    /// Reads or updates `cross_known[h]` against `box_epoch` (nonzero, since at least one square is non-empty).
    #[inline]
    fn cross_cached_for(&mut self, h: usize, box_epoch: u32, squares: (usize, usize, usize, usize), u: u32, v: u32) -> bool {
        let total = self.built_half_edge.len();
        let stamp_now = (box_epoch.wrapping_add(1)) << 1;
        let had = self.cross_known.get_or_insert_with(|| vec![0; total])[h];
        if (had >> 1) == (stamp_now >> 1) {
            return (had & 1) == 1;
        }
        let crossed = self.crosses_in(squares, u, v);
        self.cross_known.as_mut().unwrap()[h] = stamp_now | u32::from(crossed);
        crossed
    }

    /// Whether u -> v properly crosses a segment in the box `squares` that shares no end with it.
    fn crosses_in(&mut self, squares: (usize, usize, usize, usize), u: u32, v: u32) -> bool {
        let (ax, ay, bx, by) = (self.node_nx(u), self.node_ny(u), self.node_nx(v), self.node_ny(v));
        let crosses = |seg: &BucketSeg| {
            seg.u != u && seg.u != v && seg.v != u && seg.v != v && segments_properly_cross_2d([ax, ay], [bx, by], [seg.ax, seg.ay], [seg.bx, seg.by])
        };
        let (x0, x1, y0, y1) = squares;
        if x0 == x1 && y0 == y1 {
            return self.seg_buckets[y0 * RAIL_GRID_SIZE + x0].iter().any(crosses);
        }
        // A segment in several squares is tested once.
        self.check_tick = self.check_tick.wrapping_add(1);
        let tick = self.check_tick;
        for b in grid_squares(squares) {
            for seg in &self.seg_buckets[b] {
                let si = seg.seg_idx as usize;
                if self.seg_seen_tick[si] == tick {
                    continue;
                }
                self.seg_seen_tick[si] = tick;
                if crosses(seg) {
                    return true;
                }
            }
        }
        false
    }

    /// Rolled graphs: edge {u, v} laid as `add_path` lays a new one (neighbour lists aside); returns its segment.
    pub(crate) fn edge_on(&mut self, u: u32, v: u32) -> u32 {
        self.edges.insert(edge_key(u, v));
        self.lay_segment(u, v)
    }

    /// Rolled graphs: edge {u, v} (segment `seg_idx`) taken up again.
    pub(crate) fn edge_off(&mut self, u: u32, v: u32, seg_idx: u32) {
        self.edges.remove(&edge_key(u, v));
        self.set_built_half_edges(u, v, 0);
        self.set_built_half_edges(v, u, 0);
        self.seg_epoch += 1;
        let ep = self.seg_epoch;
        let sig = seg_sig(u, v);
        for b in grid_squares(self.seg_box_cells(u, v)) {
            let bucket = &mut self.seg_buckets[b];
            if let Some(i) = bucket.iter().position(|x| x.seg_idx == seg_idx) {
                bucket.swap_remove(i);
            }
            self.bucket_sig[b] = self.bucket_sig[b].wrapping_sub(sig);
            self.bucket_epoch[b] = ep;
        }
    }
}
