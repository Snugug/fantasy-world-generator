//! The memo's structured keys (`LegMemoKey`, `LaidKey`) and the leg search's reusable scratch.

use crate::core::WorldState;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::plan_legs::LegQuery;
use crate::indexed_heap::IndexedHeap;

/// The bits of `x` as a key (both zeros alike).
#[inline]
pub fn key_bits(x: f64) -> u64 {
    if x == 0.0 {
        0
    } else {
        x.to_bits()
    }
}

/// A leg search's goals as a key: one goal inline (nearly every leg), or several.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum GoalsKey {
    One(u32, u64),
    Many(Vec<(u32, u64)>),
}

/// What a leg search was asked (`memo.legs`' key).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct LegMemoKey {
    pub from: u32,
    pub after: Option<u32>,
    pub land: i32,
    pub start_cos_bits: u64,
    pub junctions_allowed: bool,
    pub in_dir_bits: Option<[u64; 2]>,
    pub goals: GoalsKey,
}

impl LegMemoKey {
    /// The key of `q` asked at `start_cos`, with or without junctions.
    pub fn new(q: &LegQuery<'_>, start_cos: f64, junctions_allowed: bool) -> Self {
        let goals = match q.goals {
            &[(c, e)] => GoalsKey::One(c, key_bits(e)),
            many => GoalsKey::Many(many.iter().map(|&(c, e)| (c, key_bits(e))).collect()),
        };
        LegMemoKey {
            from: q.from,
            after: q.after,
            land: q.land,
            start_cos_bits: key_bits(start_cos),
            junctions_allowed,
            in_dir_bits: q.in_dir.map(|d| [key_bits(d[0]), key_bits(d[1])]),
            goals,
        }
    }
}

/// Per-half-edge search state packed into one 16-byte cache-aligned record (replaces three separate arrays).
#[derive(Clone, Copy, Debug, Default)]
pub struct HeState {
    pub g: f64,
    pub stamp: u32,
    pub prev: i32,
}

/// Per-cell search stamps packed into one 16-byte record (replaces four separate stamp arrays).
#[derive(Clone, Copy, Debug, Default)]
pub struct CellStamps {
    pub touch: u32,
    pub goal: u32,
    pub junction: u32,
    pub end_zone: u32,
}

/// The leg search's arrays, by half-edge and by cell, kept from one plan to the next. Stamps say
/// which search wrote an entry.
#[derive(Default)]
pub struct LegScratch {
    /// Cost so far, stamp, and previous half-edge of each half-edge reached.
    pub he_state: Vec<HeState>,
    /// Each half-edge's unit Mercator heading (`[NaN, 0.0]`: not yet worked out).
    pub he_dir: Vec<[f64; 2]>,
    pub dry_flag: Vec<u8>,
    /// The estimate of what is left from each cell.
    pub heur_of: Vec<f64>,
    pub heur_stamp: Vec<u32>,
    /// Touch, goal, junction, and end-zone stamps per cell.
    pub cell_stamps: Vec<CellStamps>,
    /// Extra cost for ending at each goal cell.
    pub goal_extra: Vec<f64>,
    pub heap: IndexedHeap,
    pub distinct_stamp: Vec<u32>,
    /// The cells the cell reach check has flooded (forward & backward).
    pub flood_stamp: Vec<u32>,
    pub bwd_flood_stamp: Vec<u32>,
    pub start_cell_stamp: Vec<u32>,
    pub flood_heap: MinHeap,
    pub flood_buf: Vec<u32>,
    pub bwd_flood_heap: MinHeap,
    pub bwd_flood_buf: Vec<u32>,
    /// On-demand backward cell-Dijkstra lower-bound distances and stamps.
    pub bwd_dist: Vec<f64>,
    pub bwd_dist_stamp: Vec<u32>,
    pub bwd_settled_stamp: Vec<u32>,
    pub frontier_stamp: Vec<u32>,
    pub frontier_buf: Vec<u32>,
    /// Start offset into `turn_cost_of` for each half-edge, and cached turn cost (NaN: uncomputed).
    pub turn_base: Vec<u32>,
    pub turn_cost_of: Vec<f64>,
}

impl LegScratch {
    /// The scratch kept in `slot` (its stamps cleared), or a new one.
    pub fn take_or_init(slot: &mut Option<Self>, state: &WorldState) -> Self {
        let total = state.mesh.cell_neighbor_ids.len();
        let cell_count = state.mesh.cell_count as usize;
        let mut sc = slot.take().filter(|s| s.he_state.len() == total && s.dry_flag.len() == cell_count).unwrap_or_else(|| Self::new(state));
        for s in &mut sc.he_state {
            s.stamp = 0;
        }
        sc.cell_stamps.fill(CellStamps::default());
        for stamps in [
            &mut sc.heur_stamp,
            &mut sc.distinct_stamp,
            &mut sc.flood_stamp,
            &mut sc.bwd_flood_stamp,
            &mut sc.start_cell_stamp,
            &mut sc.bwd_dist_stamp,
            &mut sc.bwd_settled_stamp,
            &mut sc.frontier_stamp,
        ] {
            stamps.fill(0);
        }
        sc
    }

    fn new(state: &WorldState) -> Self {
        let mesh = &state.mesh;
        let total = mesh.cell_neighbor_ids.len();
        let cell_count = mesh.cell_count as usize;
        let mut turn_base = vec![0u32; total + 1];
        for he in 0..total {
            let v = mesh.cell_neighbor_ids[he] as usize;
            turn_base[he + 1] = turn_base[he] + (mesh.cell_neighbor_offsets[v + 1] - mesh.cell_neighbor_offsets[v]);
        }
        Self {
            he_state: vec![HeState::default(); total],
            he_dir: vec![[f64::NAN, 0.0]; total],
            dry_flag: (0..cell_count).map(|c| u8::from(is_dry_land_cell(state, c as u32))).collect(),
            heur_of: vec![0.0; cell_count],
            heur_stamp: vec![0; cell_count],
            cell_stamps: vec![CellStamps::default(); cell_count],
            goal_extra: vec![0.0; cell_count],
            heap: IndexedHeap::new(),
            distinct_stamp: vec![0; cell_count],
            flood_stamp: vec![0; cell_count],
            bwd_flood_stamp: vec![0; cell_count],
            start_cell_stamp: vec![0; cell_count],
            flood_heap: MinHeap::new(),
            flood_buf: Vec::new(),
            bwd_flood_heap: MinHeap::new(),
            bwd_flood_buf: Vec::new(),
            bwd_dist: vec![0.0; cell_count],
            bwd_dist_stamp: vec![0; cell_count],
            bwd_settled_stamp: vec![0; cell_count],
            frontier_stamp: vec![0; cell_count],
            frontier_buf: Vec::new(),
            turn_cost_of: vec![f64::NAN; turn_base[total] as usize],
            turn_base,
        }
    }
}

/// What a laid stretch was asked (`memo.laid`'s key).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct LaidKey {
    pub cells: Vec<u32>,
    pub start: [u64; 2],
    pub end: [u64; 2],
    pub start_out: Option<[u64; 2]>,
    pub end_out: Option<[u64; 2]>,
    pub flags: u8,
    pub throat_bits: u64,
}

/// Where a stretch to lay starts and ends, and the way it leaves each end where that is held.
pub type LaidEnds = ([f64; 2], [f64; 2], Option<[f64; 2]>, Option<[f64; 2]>);

impl LaidKey {
    /// The key of the stretch over `cells_in` between `ends`, leaving a trunk at its head (`h`)
    /// or tail (`t`) with a throat of `throat_meters`, smoothed or not.
    pub fn new(cells_in: &[u32], (start, end, start_out, end_out): LaidEnds, (h, t): (bool, bool), throat_meters: f64, smooth: bool) -> Self {
        let pair = |d: [f64; 2]| [key_bits(d[0]), key_bits(d[1])];
        Self {
            cells: cells_in.to_vec(),
            start: pair(start),
            end: pair(end),
            start_out: start_out.map(pair),
            end_out: end_out.map(pair),
            flags: u8::from(h) | (u8::from(t) << 1) | (u8::from(smooth) << 2),
            throat_bits: key_bits(throat_meters),
        }
    }
}
