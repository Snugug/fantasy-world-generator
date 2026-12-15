//! Port of packages/generator/src/rail/graph.ts.
//!
//! The planar rail graph: the track laid so far, what it bars, and the axis of each station.

use super::dry_land::unit_vec;
use super::graph_axis::settle_station_axis;
use super::graph_nodes::BucketSeg;
use super::plan_memo::RailNodes;
use super::rules::{COS_MIN_CAPITAL_SECTOR, COS_MIN_STATION_SECTOR, STATION_START_COS_TIERS};
use super::search_types::REFUSED;
use crate::core::WorldState;
use crate::gen::terrain_ground::TerrainGround;
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashSet;
use std::rc::Rc;

pub use super::graph_nodes::{NbSet, NodeNbs, RailSegmentMerc, RingCache};

pub(crate) const RAIL_GRID_SIZE: usize = 64;

/// `PlanarRailGraphState`.
pub struct PlanarRailGraphState<'a> {
    pub(crate) tg: &'a TerrainGround,
    pub(crate) state: &'a WorldState,
    /// `nodeNx` / `nodeNy` (memo.nodes, shared): read with `node_nx(c)` / `node_ny(c)`.
    pub nodes_xy: Rc<RailNodes>,
    pub(crate) capital_cells: Rc<FxHashSet<u32>>,
    pub(crate) ring_cache: Rc<RingCache>,
    pub edges: FxHashSet<u64>,
    /// Cells on track (`nodes.has`): only `add_path` sets it.
    pub(crate) node_flag: Vec<u8>,
    pub near_rail_cell: Vec<u8>,
    pub rail_ring_dist: Vec<u8>,
    pub near_rail_node_count: Vec<u8>,
    /// 1 for every mesh half-edge (u -> v) whose edge {u, v} is in `edges`.
    pub built_half_edge: Vec<u8>,
    pub segments: Vec<RailSegmentMerc>,
    /// 1 within two cells of a station or a search's end station.
    pub station_ring: Vec<u8>,
    pub(crate) ring_spread: Vec<u8>,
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
    pub(crate) seg_buckets: Vec<Vec<BucketSeg>>,
    pub(crate) seg_seen_tick: Vec<u32>,
    pub(crate) check_tick: u32,
    /// Bumped whenever the set of segments changes (`cross_known` answers are good while it stands).
    pub(crate) seg_epoch: u32,
    /// For each half-edge asked about, `2 * (segments then + 1) + (1 if it crossed)`.
    pub(crate) cross_known: Option<Vec<i32>>,
    /// For each square of the track grid, a sum over the segments it holds.
    pub bucket_sig: Vec<i32>,
    /// While set, every square `would_cross_existing` reads is added to it (once).
    pub buckets_read: Option<Vec<u32>>,
    pub(crate) bucket_read_stamp: Vec<u32>,
    pub(crate) bucket_read_gen: u32,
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
            seg_buckets: vec![Vec::new(); RAIL_GRID_SIZE * RAIL_GRID_SIZE],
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

    /// Resets per-plan graph state while preserving all large heap buffers for reuse across replans.
    pub fn reset_for_plan(&mut self, capital_cells: Rc<FxHashSet<u32>>) {
        self.capital_cells = capital_cells;
        self.edges.clear();
        self.node_flag.fill(0);
        self.near_rail_cell.fill(0);
        self.rail_ring_dist.fill(255);
        self.near_rail_node_count.fill(0);
        self.built_half_edge.fill(0);
        self.segments.clear();
        self.station_ring.fill(0);
        self.ring_spread.fill(0);
        self.node_neighbors.clear();
        self.station_axis.clear();
        self.planned_axis.clear();
        self.planned_partner.clear();
        self.pinned_tangent.clear();
        self.start_cos = STATION_START_COS_TIERS[0];
        self.head_on.clear();
        for b in &mut self.seg_buckets {
            b.clear();
        }
        self.seg_seen_tick.fill(0);
        self.check_tick = 0;
        self.seg_epoch = 0;
        if let Some(ck) = self.cross_known.as_mut() {
            ck.fill(0);
        }
        self.bucket_sig.fill(0);
        self.buckets_read = None;
        self.bucket_read_stamp.fill(0);
        self.bucket_read_gen = 0;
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

    /// Starts recording the squares `would_cross_existing` reads into `into` (None stops it).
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

    /// `dirFrom(station, nb)`.
    #[inline]
    pub fn dir_from(&self, station: u32, nb: u32) -> [f64; 2] {
        unit_vec(self.node_nx(nb) - self.node_nx(station), self.node_ny(nb) - self.node_ny(station))
    }

    /// Which end of the station's axis a track towards `nb` leaves from: +1, -1, or 0 before the station has an axis.
    pub fn side_of(&self, station: u32, nb: u32) -> i32 {
        let Some(axis) = self.station_axis.get(&station) else { return 0 };
        let d = self.dir_from(station, nb);
        if d[0] * axis[0] + d[1] * axis[1] >= 0.0 { 1 } else { -1 }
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

    /// Rolled graphs (plan_built's `LineGraphs`): a cell's node and ring marks as `add_path` leaves them.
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

    /// Fixes the axis of a station once it has two tracks (graph-axis.rs).
    pub fn settle_axis(&mut self, station: u32) {
        settle_station_axis(self, station);
    }
}
