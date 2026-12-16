//! The memo's structured keys (`LegMemoKey`, `LaidKey`) and the leg search's reusable scratch.

use crate::core::WorldState;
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
    pub after: i32,
    pub land: i32,
    pub max_states_bits: u64,
    pub start_cos_bits: u64,
    pub junctions_allowed: bool,
    pub in_dir_bits: Option<[u64; 2]>,
    pub goals: GoalsKey,
}

impl LegMemoKey {
    /// The key of `q` asked at `start_cos`, with or without junctions.
    pub fn new(q: &LegQuery<'_>, start_cos: f64, junctions_allowed: bool) -> Self {
        let goals = if q.goals.len() == 1 {
            let (&c, &e) = q.goals.iter().next().unwrap();
            GoalsKey::One(c, key_bits(e))
        } else {
            GoalsKey::Many(q.goals.iter().map(|(&c, &e)| (c, key_bits(e))).collect())
        };
        LegMemoKey {
            from: q.from,
            after: q.after,
            land: q.land,
            max_states_bits: key_bits(q.max_states.unwrap_or(0.0)),
            start_cos_bits: key_bits(start_cos),
            junctions_allowed,
            in_dir_bits: q.in_dir.map(|d| [key_bits(d[0]), key_bits(d[1])]),
            goals,
        }
    }
}

/// The leg search's arrays, by half-edge and by cell, kept from one plan to the next. Stamps say
/// which search wrote an entry.
#[derive(Default)]
pub struct LegScratch {
    /// Cost so far, the half-edge before, and the stamp, of each half-edge reached.
    pub g: Vec<f64>,
    pub prev: Vec<i32>,
    pub stamp: Vec<u32>,
    /// Each half-edge's heading (x NaN: not yet worked out).
    pub he_dir_x: Vec<f64>,
    pub he_dir_y: Vec<f64>,
    pub dry_flag: Vec<u8>,
    /// The estimate of what is left from each cell.
    pub heur_of: Vec<f64>,
    pub heur_stamp: Vec<u32>,
    pub touch_stamp: Vec<u32>,
    /// The search's goal cells (and their extra cost), the junctions it may end at, and the cells near its ends.
    pub goal_stamp: Vec<u32>,
    pub goal_extra: Vec<f64>,
    pub junction_stamp: Vec<u32>,
    pub end_zone_stamp: Vec<u32>,
    pub heap: IndexedHeap,
    pub distinct_stamp: Vec<u32>,
    /// Where the turns from each half-edge start in `turn_of`, and the turns (NaN: not yet worked out).
    pub turn_base: Vec<u32>,
    pub turn_of: Vec<f64>,
}

impl LegScratch {
    /// The scratch kept in `slot` (its stamps cleared), or a new one.
    pub fn take_or_init(slot: &mut Option<Self>, state: &WorldState) -> Self {
        let total = state.mesh.cell_neighbor_ids.len();
        let cell_count = state.mesh.cell_count as usize;
        let mut sc = slot.take().filter(|s| s.g.len() == total && s.dry_flag.len() == cell_count).unwrap_or_else(|| Self::new(state));
        for stamps in [&mut sc.stamp, &mut sc.heur_stamp, &mut sc.touch_stamp, &mut sc.goal_stamp, &mut sc.junction_stamp, &mut sc.end_zone_stamp, &mut sc.distinct_stamp] {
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
            g: vec![0.0; total],
            prev: vec![0; total],
            stamp: vec![0; total],
            he_dir_x: vec![f64::NAN; total],
            he_dir_y: vec![0.0; total],
            dry_flag: (0..cell_count).map(|c| u8::from(is_dry_land_cell(state, c as u32))).collect(),
            heur_of: vec![0.0; cell_count],
            heur_stamp: vec![0; cell_count],
            touch_stamp: vec![0; cell_count],
            goal_stamp: vec![0; cell_count],
            goal_extra: vec![0.0; cell_count],
            junction_stamp: vec![0; cell_count],
            end_zone_stamp: vec![0; cell_count],
            heap: IndexedHeap::new(),
            distinct_stamp: vec![0; cell_count],
            turn_of: vec![f64::NAN; turn_base[total] as usize],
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

impl LaidKey {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        cells_in: &[u32],
        start: [f64; 2],
        end: [f64; 2],
        start_out: Option<[f64; 2]>,
        end_out: Option<[f64; 2]>,
        h: bool,
        t: bool,
        throat_meters: f64,
        smooth: bool,
    ) -> Self {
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
