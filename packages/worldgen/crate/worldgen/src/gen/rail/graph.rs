//! Port of packages/generator/src/rail/graph.ts.
//!
//! The planar rail graph: the track laid so far, what it bars, and the axis of each station.

use super::dry_land::{edge_key, rail_deep_dry, unit_vec};
use super::graph_axis::settle_station_axis;
use super::plan_memo::{mix_bits, RailNodes};
use super::rules::{COS_MIN_CAPITAL_SECTOR, COS_MIN_STATION_SECTOR, STATION_START_COS_TIERS};
use super::search_types::REFUSED;
use super::step_ground::segments_properly_cross_2d;
use crate::core::WorldState;
use crate::gen::det_geo::lon_lat_to_mercator_normalized;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::{JsMap, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};
use std::cell::{OnceCell, RefCell};
use std::rc::Rc;

/// `RailSegmentMerc`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RailSegmentMerc {
    pub u: u32,
    pub v: u32,
    pub ax: f64,
    pub ay: f64,
    pub bx: f64,
    pub by: f64,
}


/// The neighbours of one track node, in the order they were first added (the TS `Set<number>`).
/// Up to `NB_INLINE` are held inline, more spill to a `Vec`; insertion order is kept either way.
#[derive(Clone, Debug, Default)]
pub struct NbSet {
    len: u32,
    inline: [u32; NB_INLINE],
    more: Vec<u32>,
}

const NB_INLINE: usize = 6;

impl NbSet {
    #[inline]
    pub fn len(&self) -> usize {
        self.len as usize
    }
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
    #[inline]
    fn as_parts(&self) -> (&[u32], &[u32]) {
        let n = (self.len as usize).min(NB_INLINE);
        (&self.inline[..n], &self.more[..])
    }
    /// The neighbours in insertion order.
    #[inline]
    pub fn iter(&self) -> std::iter::Chain<std::slice::Iter<'_, u32>, std::slice::Iter<'_, u32>> {
        let (a, b) = self.as_parts();
        a.iter().chain(b.iter())
    }
    /// The first neighbour added.
    #[inline]
    pub fn first(&self) -> Option<&u32> {
        self.iter().next()
    }
    #[inline]
    pub fn contains(&self, x: &u32) -> bool {
        let (a, b) = self.as_parts();
        a.contains(x) || b.contains(x)
    }
    /// `set.add(x)`: appended when absent.
    #[inline]
    pub fn insert(&mut self, x: u32) -> bool {
        if self.contains(&x) {
            return false;
        }
        if (self.len as usize) < NB_INLINE {
            self.inline[self.len as usize] = x;
        } else {
            self.more.push(x);
        }
        self.len += 1;
        true
    }
}

impl<'s> IntoIterator for &'s NbSet {
    type Item = &'s u32;
    type IntoIter = std::iter::Chain<std::slice::Iter<'s, u32>, std::slice::Iter<'s, u32>>;
    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

/// `nodeNeighbors: Map<number, Set<number>>`: node -> neighbours, nodes in first-insertion order.
/// Lookups go through a per-cell slot (no hashing, no per-node allocation).
#[derive(Clone, Debug, Default)]
pub struct NodeNbs {
    slot: Vec<u32>,
    keys: Vec<u32>,
    sets: Vec<NbSet>,
    /// Set once `replace` has been used: lookups stay exact, the Map's node order is lost.
    order_lost: bool,
}

const NO_SLOT: u32 = u32::MAX;

impl NodeNbs {
    pub fn with_cells(n: usize) -> Self {
        NodeNbs { slot: vec![NO_SLOT; n], keys: Vec::new(), sets: Vec::new(), order_lost: false }
    }
    #[inline]
    pub fn get(&self, c: &u32) -> Option<&NbSet> {
        match self.slot.get(*c as usize) {
            Some(&s) if s != NO_SLOT => Some(&self.sets[s as usize]),
            _ => None,
        }
    }
    #[inline]
    pub fn contains_key(&self, c: &u32) -> bool {
        self.get(c).is_some()
    }
    #[inline]
    pub fn len(&self) -> usize {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.len()
    }
    #[inline]
    pub fn is_empty(&self) -> bool {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.is_empty()
    }
    /// `(node, neighbours)` in the Map's order.
    pub fn iter(&self) -> impl Iterator<Item = (&u32, &NbSet)> + '_ {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.iter().zip(self.sets.iter())
    }
    pub fn keys(&self) -> impl Iterator<Item = &u32> + '_ {
        assert!(!self.order_lost, "node order of a rolled graph");
        self.keys.iter()
    }
    /// Sets node `c`'s neighbours to `list` (in that order; none: `c` leaves the Map). Lookups
    /// stay exact; the order of the Map's nodes is no longer kept (`iter`/`keys`/`len` panic).
    pub fn replace(&mut self, c: u32, list: &[u32]) {
        self.order_lost = true;
        let s = self.slot[c as usize];
        if list.is_empty() {
            self.slot[c as usize] = NO_SLOT;
            return;
        }
        let mut set = NbSet::default();
        for &x in list {
            set.insert(x);
        }
        if s == NO_SLOT {
            self.slot[c as usize] = self.sets.len() as u32;
            self.keys.push(c);
            self.sets.push(set);
        } else {
            self.sets[s as usize] = set;
        }
    }
    /// `(map.get(u) ?? map.set(u, new Set()).get(u)).add(v)`.
    #[inline]
    pub fn add(&mut self, u: u32, v: u32) {
        let s = self.slot[u as usize];
        let i = if s == NO_SLOT {
            let i = self.keys.len();
            self.slot[u as usize] = i as u32;
            self.keys.push(u);
            self.sets.push(NbSet::default());
            i
        } else {
            s as usize
        };
        self.sets[i].insert(v);
    }
}

impl std::ops::Index<&u32> for NodeNbs {
    type Output = NbSet;
    fn index(&self, c: &u32) -> &NbSet {
        self.get(c).expect("node on track")
    }
}

const RAIL_GRID_SIZE: usize = 64;

/// What the graphs of one planning share: the TS `ringCache` constructor argument (memo.rings,
/// `ringOf` by cell; the lists are only read) and the TS `railDryCacheMap` WeakMap entry of the
/// world (`getRailDeepDry`, read by graph-axis). Both pure caches.
#[derive(Debug, Default)]
pub struct RingCache {
    rings: RefCell<FxHashMap<u32, Rc<[u32]>>>,
    deep_dry: OnceCell<Vec<u8>>,
}

impl RingCache {
    /// `getRailDeepDry(state)`.
    pub fn deep_dry(&self, state: &WorldState) -> &[u8] {
        self.deep_dry.get_or_init(|| rail_deep_dry(state))
    }
}

/// `PlanarRailGraphState`.
pub struct PlanarRailGraphState<'a> {
    pub(crate) tg: &'a TerrainGround,
    pub(crate) state: &'a WorldState,
    /// `nodeNx` / `nodeNy` (memo.nodes, shared): read with `node_nx(c)` / `node_ny(c)`.
    pub nodes_xy: Rc<RailNodes>,
    capital_cells: Rc<FxHashSet<u32>>,
    pub(crate) ring_cache: Rc<RingCache>,
    pub edges: FxHashSet<u64>,
    /// Cells on track (`nodes.has`): only `add_path` sets it.
    node_flag: Vec<u8>,
    pub near_rail_cell: Vec<u8>,
    pub rail_ring_dist: Vec<u8>,
    pub near_rail_node_count: Vec<u8>,
    /// 1 for every mesh half-edge (u -> v) whose edge {u, v} is in `edges`.
    pub built_half_edge: Vec<u8>,
    pub segments: Vec<RailSegmentMerc>,
    /// 1 within two cells of a station or a search's end station.
    pub station_ring: Vec<u8>,
    ring_spread: Vec<u8>,
    pub node_neighbors: NodeNbs,
    /// Axis of a station with two or more tracks.
    pub station_axis: JsMap<u32, [f64; 2]>,
    /// The way a seed station without track yet should lie to serve its destinations.
    pub planned_axis: JsMap<u32, [f64; 2]>,
    /// For a station laid out with `planned_axis`, the neighbour direction at the other end of that axis.
    pub planned_partner: JsMap<u32, [f64; 2]>,
    /// Tangent a pinned route's geometry has at a station; it is that station's axis.
    pub pinned_tangent: JsMap<u32, [f64; 2]>,
    /// Cosine of the most new track may turn from the station track it carries on from.
    pub start_cos: f64,
    /// Capitals laid out as head-on termini.
    pub head_on: JsSet<u32>,
    seg_buckets: Vec<Option<Vec<u32>>>,
    min_nx: f64,
    min_ny: f64,
    inv_span_nx: f64,
    inv_span_ny: f64,
    seg_seen_tick: Vec<u32>,
    check_tick: u32,
    /// Bumped whenever the set of segments changes (with `add_path` alone it equals `segments.len()`):
    /// `cross_known` answers are good while it stands.
    seg_epoch: u32,
    /// For each half-edge asked about, `2 * (segments then + 1) + (1 if it crossed)`.
    cross_known: Option<Vec<i32>>,
    /// For each square of the track grid, a sum over the segments it holds.
    pub bucket_sig: Vec<i32>,
    /// While set, every square `would_cross_existing` reads is added to it (once).
    pub buckets_read: Option<Vec<u32>>,
    bucket_read_stamp: Vec<u32>,
    bucket_read_gen: u32,
}

impl<'a> PlanarRailGraphState<'a> {
    /// `new PlanarRailGraphState(state, nodeNx, nodeNy, capitalCells, ringCache)`; `tg` is the world's ground.
    pub fn new(
        tg: &'a TerrainGround,
        state: &'a WorldState,
        nodes_xy: Rc<RailNodes>,
        capital_cells: Rc<FxHashSet<u32>>,
        ring_cache: Rc<RingCache>,
    ) -> Self {
        let n = state.mesh.cell_count as usize;
        let total = state.mesh.cell_neighbor_ids.len();
        let bounds = &state.meta.bounds;
        let [nx0, ny0] = lon_lat_to_mercator_normalized(bounds.min_lon, bounds.min_lat);
        let [nx1, ny1] = lon_lat_to_mercator_normalized(bounds.max_lon, bounds.max_lat);
        let grid = RAIL_GRID_SIZE as f64;
        PlanarRailGraphState {
            tg,
            state,
            nodes_xy,
            capital_cells,
            ring_cache,
            edges: FxHashSet::default(),
            node_flag: vec![0; n],
            near_rail_cell: vec![0; n],
            rail_ring_dist: vec![255; n],
            near_rail_node_count: vec![0; n],
            built_half_edge: vec![0; total],
            segments: Vec::new(),
            station_ring: vec![0; n],
            ring_spread: vec![0; n],
            node_neighbors: NodeNbs::with_cells(n),
            station_axis: JsMap::default(),
            planned_axis: JsMap::default(),
            planned_partner: JsMap::default(),
            pinned_tangent: JsMap::default(),
            start_cos: STATION_START_COS_TIERS[0],
            head_on: JsSet::default(),
            seg_buckets: vec![None; RAIL_GRID_SIZE * RAIL_GRID_SIZE],
            min_nx: fmg_js::min(nx0, nx1),
            min_ny: fmg_js::min(ny0, ny1),
            inv_span_nx: grid / fmg_js::max(1e-6, (nx1 - nx0).abs()),
            inv_span_ny: grid / fmg_js::max(1e-6, (ny1 - ny0).abs()),
            seg_seen_tick: vec![0; 256],
            check_tick: 0,
            seg_epoch: 0,
            cross_known: None,
            bucket_sig: vec![0; RAIL_GRID_SIZE * RAIL_GRID_SIZE],
            buckets_read: None,
            bucket_read_stamp: vec![0; RAIL_GRID_SIZE * RAIL_GRID_SIZE],
            bucket_read_gen: 0,
        }
    }

    /// `nodeNx[c]`.
    #[inline]
    pub fn node_nx(&self, c: u32) -> f64 {
        self.nodes_xy.nx[c as usize]
    }

    /// `nodeNy[c]`.
    #[inline]
    pub fn node_ny(&self, c: u32) -> f64 {
        self.nodes_xy.ny[c as usize]
    }

    /// `nodes.has(c)`.
    #[inline]
    pub fn has_node(&self, c: u32) -> bool {
        self.node_flag[c as usize] == 1
    }

    /// Starts recording the squares `would_cross_existing` reads into `into` (None stops it). Take
    /// the squares read back with `buckets_read.take()` before stopping.
    pub fn record_buckets(&mut self, into: Option<Vec<u32>>) {
        let recording = into.is_some();
        self.buckets_read = into;
        if !recording {
            return;
        }
        self.bucket_read_gen = self.bucket_read_gen.wrapping_add(1);
        if self.bucket_read_gen == 0xffffffff {
            self.bucket_read_stamp.fill(0);
            self.bucket_read_gen = 1;
        }
    }

    #[inline]
    fn bucket_x(&self, nx: f64) -> usize {
        let bx = ((nx - self.min_nx) * self.inv_span_nx).floor();
        if bx < 0.0 {
            0
        } else if bx >= RAIL_GRID_SIZE as f64 {
            RAIL_GRID_SIZE - 1
        } else {
            bx as usize
        }
    }

    #[inline]
    fn bucket_y(&self, ny: f64) -> usize {
        let by = ((ny - self.min_ny) * self.inv_span_ny).floor();
        if by < 0.0 {
            0
        } else if by >= RAIL_GRID_SIZE as f64 {
            RAIL_GRID_SIZE - 1
        } else {
            by as usize
        }
    }

    /// `addPath(cellPath)`.
    pub fn add_path(&mut self, cell_path: &[u32]) {
        let state = self.state;
        let mesh = &state.mesh;
        for &c in cell_path {
            // A cell already on track marked everything round it when it was first laid.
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
                // The cells round `nb` are marked the first time it stands next to track.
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
            let x0 = self.bucket_x(if ax < bx { ax } else { bx });
            let x1 = self.bucket_x(if ax > bx { ax } else { bx });
            let y0 = self.bucket_y(if ay < by { ay } else { by });
            let y1 = self.bucket_y(if ay > by { ay } else { by });
            let sig = if u < v { mix_bits(u as i32, v as i32) } else { mix_bits(v as i32, u as i32) };
            for by_cell in y0..=y1 {
                let row_offset = by_cell * RAIL_GRID_SIZE;
                for bx_cell in x0..=x1 {
                    let b = row_offset + bx_cell;
                    match &mut self.seg_buckets[b] {
                        Some(bucket) => bucket.push(seg_idx as u32),
                        slot => *slot = Some(vec![seg_idx as u32]),
                    }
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
        // `seen` holds exactly the cells of `out` (a short list): membership by scan.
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

    fn mark_built_half_edges(&mut self, u: u32, v: u32) {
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
        if self.cross_known.is_none() {
            self.cross_known = Some(vec![0; self.built_half_edge.len()]);
        }
        let stamp_now = ((self.seg_epoch as i32).wrapping_add(1)) << 1;
        let had = self.cross_known.as_ref().unwrap()[h];
        let is_known = had >> 1 == stamp_now >> 1;
        if !read && is_known {
            return (had & 1) == 1;
        }
        let ax = self.node_nx(u);
        let ay = self.node_ny(u);
        let bx = self.node_nx(v);
        let by = self.node_ny(v);
        let x0 = self.bucket_x(if ax < bx { ax } else { bx });
        let x1 = self.bucket_x(if ax > bx { ax } else { bx });
        let y0 = self.bucket_y(if ay < by { ay } else { by });
        let y1 = self.bucket_y(if ay > by { ay } else { by });
        if read {
            let gen = self.bucket_read_gen;
            let list = self.buckets_read.as_mut().unwrap();
            for by_cell in y0..=y1 {
                for bx_cell in x0..=x1 {
                    let b = by_cell * RAIL_GRID_SIZE + bx_cell;
                    if self.bucket_read_stamp[b] != gen {
                        self.bucket_read_stamp[b] = gen;
                        list.push(b as u32);
                    }
                }
            }
            if is_known {
                return (had & 1) == 1;
            }
        }
        self.check_tick = self.check_tick.wrapping_add(1);
        let tick = self.check_tick;
        for by_cell in y0..=y1 {
            let row_offset = by_cell * RAIL_GRID_SIZE;
            for bx_cell in x0..=x1 {
                let Some(bucket) = &self.seg_buckets[row_offset + bx_cell] else { continue };
                for &seg_idx in bucket {
                    let si = seg_idx as usize;
                    if self.seg_seen_tick[si] == tick {
                        continue;
                    }
                    self.seg_seen_tick[si] = tick;
                    let seg = &self.segments[si];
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

    /// `dirFrom(station, nb)`.
    #[inline]
    pub fn dir_from(&self, station: u32, nb: u32) -> [f64; 2] {
        unit_vec(self.node_nx(nb) - self.node_nx(station), self.node_ny(nb) - self.node_ny(station))
    }

    /// Which end of the station's axis a track towards `nb` leaves from: +1, -1, or 0 before the station has an axis.
    pub fn side_of(&self, station: u32, nb: u32) -> i32 {
        let Some(axis) = self.station_axis.get(&station) else { return 0 };
        let d = self.dir_from(station, nb);
        if d[0] * axis[0] + d[1] * axis[1] >= 0.0 {
            1
        } else {
            -1
        }
    }

    /// `admitNewTrack(station, nb, partners?)`: the cosine of the new track's deflection from the
    /// partner's straight-on, or REFUSED.
    pub fn admit_new_track(&self, station: u32, nb: u32, partners: Option<&FxHashSet<u32>>) -> f64 {
        let existing = self.node_neighbors.get(&station);
        if existing.is_some_and(|e| e.contains(&nb)) {
            return 1.0;
        }
        let d = self.dir_from(station, nb);
        let existing = match existing {
            Some(e) if !e.is_empty() => e,
            _ => {
                // A station laid out for its destinations takes its first tracks along that layout.
                let Some(planned) = self.planned_axis.get(&station) else { return 1.0 };
                if let Some(partner) = self.planned_partner.get(&station) {
                    return if d[0] * planned[0] + d[1] * planned[1] >= 0.999 || d[0] * partner[0] + d[1] * partner[1] >= 0.999 {
                        1.0
                    } else {
                        REFUSED
                    };
                }
                return if (d[0] * planned[0] + d[1] * planned[1]).abs() >= self.start_cos { 1.0 } else { REFUSED };
            }
        };
        let min_separation_cos = if self.capital_cells.contains(&station) { *COS_MIN_CAPITAL_SECTOR } else { *COS_MIN_STATION_SECTOR };
        if self.head_on.contains(&station) {
            if existing.len() >= 2 {
                return REFUSED;
            }
            for &t in existing {
                let e = self.dir_from(station, t);
                if d[0] * e[0] + d[1] * e[1] > min_separation_cos {
                    return REFUSED;
                }
            }
            return 1.0;
        }
        let side = self.side_of(station, nb);
        let mut best = REFUSED;
        for &t in existing {
            let e = self.dir_from(station, t);
            let cos = d[0] * e[0] + d[1] * e[1];
            if cos > min_separation_cos {
                return REFUSED;
            }
            if partners.is_some_and(|p| !p.contains(&t)) {
                continue;
            }
            if side != 0 && self.side_of(station, t) == side {
                continue;
            }
            if -cos >= self.start_cos && -cos > best {
                best = -cos;
            }
        }
        best
    }

    /// Rolled graphs (plan_built's `LineGraphs`): a cell's node and ring marks as `add_path` leaves
    /// them, from its counts: `on` (on track), `c1` (track cells it neighbours, with repeats),
    /// `c2` (cells next to track that it neighbours, with repeats).
    pub(crate) fn set_ring_marks(&mut self, c: u32, on: bool, c1: u32, c2: u32) {
        let c = c as usize;
        self.node_flag[c] = u8::from(on);
        self.near_rail_cell[c] = u8::from(on || c1 > 0);
        self.rail_ring_dist[c] = if on {
            0
        } else if c1 > 0 {
            1
        } else if c2 > 0 {
            2
        } else {
            255
        };
        self.near_rail_node_count[c] = c1.min(255) as u8;
        self.ring_spread[c] = u8::from(c1 > 0);
    }

    /// Rolled graphs: whether `c` stands within two cells of a marked station.
    pub(crate) fn set_station_ring(&mut self, c: u32, on: bool) {
        self.station_ring[c as usize] = u8::from(on);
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
        let sig = if u < v { mix_bits(u as i32, v as i32) } else { mix_bits(v as i32, u as i32) };
        let (x0, x1, y0, y1) = self.seg_box(ax, ay, bx, by);
        for by_cell in y0..=y1 {
            for bx_cell in x0..=x1 {
                let b = by_cell * RAIL_GRID_SIZE + bx_cell;
                match &mut self.seg_buckets[b] {
                    Some(bucket) => bucket.push(seg_idx as u32),
                    slot => *slot = Some(vec![seg_idx as u32]),
                }
                self.bucket_sig[b] = self.bucket_sig[b].wrapping_add(sig);
            }
        }
        seg_idx as u32
    }

    /// Rolled graphs: edge {u, v} (segment `seg_idx`) taken up again. Its segment leaves the
    /// squares it was in (whether a step crosses track reads no order among them).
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
        let seg = self.segments[seg_idx as usize];
        let sig = if u < v { mix_bits(u as i32, v as i32) } else { mix_bits(v as i32, u as i32) };
        let (x0, x1, y0, y1) = self.seg_box(seg.ax, seg.ay, seg.bx, seg.by);
        for by_cell in y0..=y1 {
            for bx_cell in x0..=x1 {
                let b = by_cell * RAIL_GRID_SIZE + bx_cell;
                if let Some(bucket) = &mut self.seg_buckets[b] {
                    if let Some(i) = bucket.iter().position(|&x| x == seg_idx) {
                        bucket.swap_remove(i);
                    }
                }
                self.bucket_sig[b] = self.bucket_sig[b].wrapping_sub(sig);
            }
        }
    }

    #[inline]
    fn seg_box(&self, ax: f64, ay: f64, bx: f64, by: f64) -> (usize, usize, usize, usize) {
        let x0 = self.bucket_x(if ax < bx { ax } else { bx });
        let x1 = self.bucket_x(if ax > bx { ax } else { bx });
        let y0 = self.bucket_y(if ay < by { ay } else { by });
        let y1 = self.bucket_y(if ay > by { ay } else { by });
        (x0, x1, y0, y1)
    }


    /// Fixes the axis of a station once it has two tracks (graph-axis.rs).
    pub fn settle_axis(&mut self, station: u32) {
        settle_station_axis(self, station);
    }
}
