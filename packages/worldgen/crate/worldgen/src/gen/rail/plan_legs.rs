//! What a leg search is asked and what it is signed with, so the same question on unchanged ground
//! is answered from memory.

use std::sync::LazyLock;

use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_corridor::PlannedLine;
use crate::gen::rail::plan_memo::{mix_bits, mix_float, LegScratch};
use crate::gen::rail::report::{PlannedLine as ReportPlannedLine, RailLineKind};
use crate::gen::rail::rules::DEG_TO_RAD;
use std::collections::BTreeSet;

/// What a turn costs per radian squared, as a share of the step's metres.
pub const TURN_COST_PER_RAD2: f64 = 0.9;
/// Most cells a leg runs on a track already laid before leaving it at a junction (or after joining it).
pub const JUNCTION_MAX_SHARED_CELLS: usize = 3;
/// Price of a metre of track run on out to a junction, in metres of new line.
pub const JUNCTION_SHARED_COST_SHARE: f64 = 1.0 / 3.0;
/// What a step costs times this where it runs within two cells of other track.
pub const PARALLEL_COST: f64 = 2.5;
/// A new track at a station must take a cell of its own: it leaves at least this far from any other.
pub static COS_OWN_CELL: LazyLock<f64> = LazyLock::new(|| f64::cos(22.0 * DEG_TO_RAD));

/// What a leg search is asked.
#[derive(Clone, Copy)]
pub struct LegQuery<'q> {
    pub from: u32,
    /// Heading the leg must carry on from at `from` (unit, mercator), or None.
    pub in_dir: Option<[f64; 2]>,
    /// Goal cells (each once) and an extra cost for ending there.
    pub goals: &'q [(u32, f64)],
    /// Where the line goes after the goal.
    pub after: Option<u32>,
    pub band: Option<&'q [u8]>,
    pub forbid: Option<&'q [u8]>,
    pub land: i32,
}

/// The leg searches' part: the lands rail is planned on, the rules the searches run under now, and
/// the searches' scratch.
#[derive(Default)]
pub struct PlanLegs {
    pub lands: Vec<i32>,
    /// Head-on termini still to be had.
    pub head_on_left: u32,
    /// Why the last search found no leg.
    pub leg_stats: String,
    pub junctions_allowed: bool,
    pub villages_passed_as_last_resort: bool,
    pub villages_to_pass: BTreeSet<u32>,
    /// The arrays kept between plans (in the memo).
    pub(crate) scratch: LegScratch,
    /// The stamp of the search under way.
    pub(crate) gen: u32,
    pub(crate) settlement_cell_flag: Vec<u8>,
    /// The cells the search under way read the track, the barred steps or its band at.
    pub(crate) touched: Vec<u32>,
    /// Barred steps, summed per cell they leave.
    pub(crate) barred_sig: Vec<i32>,
    pub(crate) bfs_a: Vec<u32>,
    pub(crate) bfs_b: Vec<u32>,
    pub(crate) distinct_gen: u32,
}

impl PlanLegs {
    /// The search under way reads the track, the barred steps or its band at cell `c`.
    #[inline]
    pub fn touch(&mut self, c: u32) {
        if self.scratch.touch_stamp[c as usize] != self.gen {
            self.scratch.touch_stamp[c as usize] = self.gen;
            self.touched.push(c);
        }
    }

    /// The signature of what a search reads of the track at `cells_read` and `buckets_read`.
    pub fn sign_leg(&self, g: &PlanarRailGraphState<'_>, q: &LegQuery<'_>, cells_read: &[u32], buckets_read: &[u32]) -> (i32, i32) {
        let (mut a, mut b) = (0i32, 0i32);
        let mask_bits = |m: Option<&[u8]>, cu: usize| m.map_or(2, |m| i32::from(m[cu] == 1));
        for &c in cells_read {
            let cu = c as usize;
            let ring = g.rail_ring_dist[cu] as i32;
            let mut v: i32 = ring | ((g.station_ring[cu] as i32) << 8) | (mask_bits(q.band, cu) << 9) | (mask_bits(q.forbid, cu) << 11);
            if self.barred_sig[cu] != 0 {
                v = mix_bits(v, self.barred_sig[cu]);
            }
            if ring == 0 {
                // A cell of track: its tracks, and its station's layout.
                let acc = g.node_neighbors.get(&c).map_or(0, |nbs| nbs.iter().fold(0i32, |acc, &t| acc.wrapping_add(mix_bits(t as i32, 0x2545f491))));
                v = mix_bits(v, acc);
                if let Some(axis) = g.station_axis.get(&c) {
                    v = mix_float(mix_float(v, axis[0]), axis[1]);
                }
                if g.head_on.contains(&c) {
                    v = mix_bits(v, 0x68bc21eb);
                }
            }
            a = a.wrapping_add(mix_bits(c as i32, v));
            b ^= mix_bits(v ^ 0x5bd1e995, c as i32);
        }
        for &k in buckets_read {
            let sig = g.bucket_sig[k as usize];
            a = a.wrapping_add(mix_bits((k as i32) ^ 0x40000000, sig));
            b ^= mix_bits(sig, (k as i32).wrapping_add(461_845_907));
        }
        (a, b)
    }
}

impl<'a> Plan<'a> {
    /// The leg searches' part: the lands with paved road, the head-on termini allowed, and the scratch.
    pub fn plan_legs(&mut self) {
        let state = self.args.state;
        let cell_count = state.mesh.cell_count as usize;
        // In land order (the map is ordered by land).
        let lands: Vec<i32> = self.calls.paved_on_land.iter().filter(|&(&l, &km)| l >= 0 && km > 0.0).map(|(&l, _)| l).collect();
        // Head-on termini the world may have: one capital in six (of those with paved road), rounded up.
        let n_paved = self.world.capitals.iter().filter(|c| self.has_paved(c.polity_id, self.world.land_comp[c.cell_id as usize])).count();
        let mut settlement_cell_flag = vec![0u8; cell_count];
        for &c in &self.world.settlement_cells {
            settlement_cell_flag[c as usize] = 1;
        }
        let mut barred_sig = vec![0i32; cell_count];
        for &he in self.args.barred.iter() {
            let o = self.world.he_metrics.origin[he as usize] as usize;
            barred_sig[o] = barred_sig[o].wrapping_add(mix_bits(he as i32, 0x3c6ef372));
        }
        self.legs = PlanLegs {
            lands,
            head_on_left: n_paved.div_ceil(6) as u32,
            junctions_allowed: true,
            scratch: LegScratch::take_or_init(&mut self.args.memo.legs_scratch, state),
            settlement_cell_flag,
            barred_sig,
            bfs_a: Vec::with_capacity(64),
            bfs_b: Vec::with_capacity(64),
            ..Default::default()
        };
    }

    /// Lays a planned line of `kind` along `path`, counting its new track against its landmass.
    pub fn lay_planned(&mut self, path: Vec<u32>, kind: RailLineKind) {
        let land = self.world.land_comp[path[0] as usize];
        // Only new track counts against the landmass's rail.
        let mut new_meters = 0.0;
        for w in path.windows(2) {
            if !self.world.rail_graph.edges.contains(&edge_key(w[0], w[1])) {
                new_meters += self.world.cell_meters(w[0], w[1]);
            }
        }
        *self.corridor.km_on_land.entry(land).or_insert(0.0) += new_meters / 1000.0;
        let station_ids: Vec<u32> = path.iter().filter_map(|c| self.world.settlement_by_cell.get(c)).map(|s| s.id).collect();
        let km = self.world.path_meters(&path) / 1000.0;
        self.report.planned.push(ReportPlannedLine { kind, station_ids, km });
        self.world.commit(&path);
        self.corridor.planned.push(PlannedLine { kind, path });
    }
}
