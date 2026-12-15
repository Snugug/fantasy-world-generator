//! Port of packages/generator/src/rail/plan-legs.ts.
//!
//! What a leg search is asked and what it is signed with, so the same question on unchanged ground
//! is answered from memory.

use std::sync::LazyLock;

use crate::gen::det_math::det_cos;
use crate::indexed_heap::IndexedHeap;
use crate::gen::rail::dry_land::{edge_key, unit_vec};
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_memo::{mix_bits, mix_float};
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::report::{PlannedLine as ReportPlannedLine, RailLineKind};
use crate::gen::rail::plan_corridor::PlannedLine;
use crate::gen::rail::rules::DEG_TO_RAD;
use crate::gen::rail::search_types::REFUSED;
use fmg_js::{JsMap, JsSet};

/// `TURN_COST_PER_RAD2`.
pub const TURN_COST_PER_RAD2: f64 = 0.9;
/// Most cells a leg runs on a track already laid before leaving it at a junction (or after joining it).
pub const JUNCTION_MAX_SHARED_CELLS: usize = 3;
/// Price of a metre of track run on out to a junction, in metres of new line.
pub const JUNCTION_SHARED_COST_SHARE: f64 = 1.0 / 3.0;
/// `PARALLEL_COST`.
pub const PARALLEL_COST: f64 = 2.5;
/// `COS_OWN_CELL`: a new track at a station must take a cell of its own.
pub static COS_OWN_CELL: LazyLock<f64> = LazyLock::new(|| det_cos(22.0 * DEG_TO_RAD));
// MAX_TURN_COS = *COS_MAX_RUNNING, MAX_STATION_TURN_COS = *COS_MAX_STATION (rules.rs).

/// `dot(p, q)`.
#[inline]
pub fn dot(p: [f64; 2], q: [f64; 2]) -> f64 {
    p[0] * q[0] + p[1] * q[1]
}

/// `LegQuery`.
#[derive(Clone, Copy)]
pub struct LegQuery<'q> {
    pub from: u32,
    /// Heading the leg must carry on from at `from` (unit, mercator), or None.
    pub in_dir: Option<[f64; 2]>,
    /// Goal cells and an extra cost for ending there.
    pub goals: &'q JsMap<u32, f64>,
    /// Where the line goes after the goal, or -1.
    pub after: i32,
    pub band: Option<&'q [u8]>,
    pub forbid: Option<&'q [u8]>,
    pub land: i32,
    pub max_states: Option<f64>,
}

/// `planLegs`'s part.
#[derive(Default)]
pub struct PlanLegs {
    pub lands: Vec<i32>,
    /// `headOnLeft.now`.
    pub head_on_left: f64,
    pub(crate) leg_scratch_g: Vec<f64>,
    pub(crate) leg_scratch_prev: Vec<i32>,
    pub(crate) leg_scratch_stamp: Vec<u32>,
    pub(crate) leg_gen: u32,
    /// `legStats.now`.
    pub leg_stats: String,
    pub(crate) he_dir_x: Vec<f64>,
    pub(crate) he_dir_y: Vec<f64>,
    /// `memo.turnBase` / `memo.turnOf` (moved out of the memo for the plan, put back at the end).
    pub turn_base: Vec<u32>,
    pub turn_of: Vec<f64>,
    pub(crate) settlement_cell_flag: Vec<u8>,
    pub(crate) dry_flag: Vec<u8>,
    pub(crate) heur_of: Vec<f64>,
    pub(crate) heur_stamp: Vec<u32>,
    /// `junctionsAllowed.now`.
    pub junctions_allowed: bool,
    /// `villagesPassedAsLastResort.now`.
    pub villages_passed_as_last_resort: bool,
    pub villages_to_pass: JsSet<u32>,
    pub(crate) leg_touch_stamp: Vec<u32>,
    /// For the search under way (stamped with `leg_gen`): its goal cells (and their extra cost),
    /// the junctions it may end at, and the cells near its ends (the TS map/set lookups as flags).
    pub(crate) goal_stamp: Vec<u32>,
    pub(crate) goal_extra: Vec<f64>,
    pub(crate) junction_stamp: Vec<u32>,
    pub(crate) end_zone_stamp: Vec<u32>,
    pub(crate) leg_touched: Vec<u32>,
    pub(crate) barred_sig: Vec<i32>,
    pub(crate) leg_sig_a: i32,
    pub(crate) leg_sig_b: i32,
    pub(crate) leg_heap: IndexedHeap,
    pub(crate) leg_bfs_a: Vec<u32>,
    pub(crate) leg_bfs_b: Vec<u32>,
    pub(crate) leg_distinct_stamp: Vec<u32>,
    pub(crate) leg_distinct_gen: u32,
}

impl PlanLegs {
    /// `touch(c)`: the search under way reads the track, the barred steps or its band at cell `c`.
    #[inline]
    pub fn touch(&mut self, c: u32) {
        if self.leg_touch_stamp[c as usize] != self.leg_gen {
            self.leg_touch_stamp[c as usize] = self.leg_gen;
            self.leg_touched.push(c);
        }
    }

    /// `fillHeDir(he, u, v)`.
    #[inline]
    pub(crate) fn fill_he_dir(&mut self, world: &PlanWorld<'_>, he: u32, u: u32, v: u32) {
        let d = dir_of(world, u, v);
        self.he_dir_x[he as usize] = d[0];
        self.he_dir_y[he as usize] = d[1];
    }

    /// `signLeg(q, cellsRead, bucketsRead)`: sums into legSigA/legSigB what a search reads of the track.
    pub fn sign_leg(&mut self, g: &PlanarRailGraphState<'_>, q: &LegQuery<'_>, cells_read: &[u32], buckets_read: &[u32]) {
        let mut a: i32 = 0;
        let mut b: i32 = 0;
        for &c in cells_read {
            let cu = c as usize;
            let ring = g.rail_ring_dist[cu] as i32;
            let band_bits = match q.band {
                None => 2,
                Some(band) => {
                    if band[cu] == 1 {
                        1
                    } else {
                        0
                    }
                }
            };
            let forbid_bits = match q.forbid {
                None => 2,
                Some(f) => {
                    if f[cu] == 1 {
                        1
                    } else {
                        0
                    }
                }
            };
            let mut v: i32 = ring | ((g.station_ring[cu] as i32) << 8) | (band_bits << 9) | (forbid_bits << 11);
            let bs = self.barred_sig[cu];
            if bs != 0 {
                v = mix_bits(v, bs);
            }
            if ring == 0 {
                // A cell of track: its tracks, and its station's layout.
                let mut acc: i32 = 0;
                if let Some(nbs) = g.node_neighbors.get(&c) {
                    for &t in nbs {
                        acc = acc.wrapping_add(mix_bits(t as i32, 0x2545f491));
                    }
                }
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
            b ^= mix_bits(sig, fmg_js::to_int32(k as f64 + 461845907.0));
        }
        self.leg_sig_a = a;
        self.leg_sig_b = b;
    }
}

/// `dirOf(a, b)` on the world's nodes.
#[inline]
pub fn dir_of(world: &PlanWorld<'_>, a: u32, b: u32) -> [f64; 2] {
    let nx = &world.nodes.nx;
    let ny = &world.nodes.ny;
    unit_vec(nx[b as usize] - nx[a as usize], ny[b as usize] - ny[a as usize])
}

/// `admit(station, nb, g)`; `now_start_cos` is `railGraph.now.startCos` (the TS reads it whatever `g`).
pub fn admit_with(world: &PlanWorld<'_>, g: &PlanarRailGraphState<'_>, now_start_cos: f64, station: u32, nb: u32) -> f64 {
    let Some(existing) = g.node_neighbors.get(&station) else { return 1.0 };
    if existing.is_empty() {
        return 1.0;
    }
    if existing.contains(&nb) {
        return REFUSED;
    }
    let d = dir_of(world, station, nb);
    if g.head_on.contains(&station) {
        if existing.len() >= 2 {
            return REFUSED;
        }
        for &t in existing {
            if dot(d, dir_of(world, station, t)) > *COS_OWN_CELL {
                return REFUSED;
            }
        }
        return 1.0;
    }
    let side = g.side_of(station, nb);
    let mut best = REFUSED;
    for &t in existing {
        let cos = dot(d, dir_of(world, station, t));
        if cos > *COS_OWN_CELL {
            return REFUSED;
        }
        if side != 0 && g.side_of(station, t) == side {
            continue;
        }
        if -cos >= now_start_cos && -cos > best {
            best = -cos;
        }
    }
    best
}

impl<'a> Plan<'a> {
    /// `planLegs(args, reportPart, worldPart, pathsPart, defectsPart, economyPart, callsPart, corridorPart)`.
    pub fn plan_legs(&mut self) {
        let state = self.args.state;
        let mesh = &state.mesh;
        let total = mesh.cell_neighbor_ids.len();
        let cell_count = mesh.cell_count as usize;
        let mut lands: Vec<i32> = self.calls.paved_on_land.keys().copied().filter(|&l| l >= 0 && self.calls.paved_on_land[&l] > 0.0).collect();
        fmg_js::sort::v8_sort_copy(&mut lands, |x, y| x as f64 - y as f64);
        // Head-on termini the world may have: one capital in six (of those with paved road), rounded up.
        let n_paved = self.world.capitals.iter().filter(|c| self.has_paved(c.polity_id, self.world.land_comp[c.cell_id as usize])).count();
        let head_on_left = (n_paved as f64 / 6.0).ceil();
        let memo = &mut self.args.memo;
        if memo.turn_base.is_none() {
            let mut base = vec![0u32; total + 1];
            for he in 0..total {
                let v = mesh.cell_neighbor_ids[he] as usize;
                base[he + 1] = base[he] + (mesh.cell_neighbor_offsets[v + 1] - mesh.cell_neighbor_offsets[v]);
            }
            memo.turn_of = Some(vec![f64::NAN; base[total] as usize]);
            memo.turn_base = Some(base);
        }
        let turn_base = memo.turn_base.take().unwrap();
        let turn_of = memo.turn_of.take().unwrap();
        let sc = super::plan_memo::PlanLegsScratch::take_or_init(&mut memo.legs_scratch, state, total, cell_count);
        let mut settlement_cell_flag = vec![0u8; cell_count];
        for &c in &self.world.settlement_cells {
            settlement_cell_flag[c as usize] = 1;
        }
        // Barred steps, summed per cell they leave.
        let mut barred_sig = vec![0i32; cell_count];
        for &he in self.args.barred.iter() {
            let o = self.world.he_metrics.origin[he as usize] as usize;
            barred_sig[o] = barred_sig[o].wrapping_add(mix_bits(he as i32, 0x3c6ef372));
        }
        self.legs = PlanLegs {
            lands,
            head_on_left,
            leg_scratch_g: sc.leg_scratch_g,
            leg_scratch_prev: sc.leg_scratch_prev,
            leg_scratch_stamp: sc.leg_scratch_stamp,
            leg_gen: 0,
            leg_stats: String::new(),
            he_dir_x: sc.he_dir_x,
            he_dir_y: sc.he_dir_y,
            turn_base,
            turn_of,
            settlement_cell_flag,
            dry_flag: sc.dry_flag,
            heur_of: sc.heur_of,
            heur_stamp: sc.heur_stamp,
            junctions_allowed: true,
            villages_passed_as_last_resort: false,
            villages_to_pass: JsSet::default(),
            leg_touch_stamp: sc.leg_touch_stamp,
            goal_stamp: sc.goal_stamp,
            goal_extra: sc.goal_extra,
            junction_stamp: sc.junction_stamp,
            end_zone_stamp: sc.end_zone_stamp,
            leg_touched: Vec::new(),
            barred_sig,
            leg_sig_a: 0,
            leg_sig_b: 0,
            leg_heap: sc.leg_heap,
            leg_bfs_a: Vec::with_capacity(64),
            leg_bfs_b: Vec::with_capacity(64),
            leg_distinct_stamp: sc.leg_distinct_stamp,
            leg_distinct_gen: 0,
        };
    }

    /// `layPlanned(path, kind)`.
    pub fn lay_planned(&mut self, path: Vec<u32>, kind: RailLineKind) {
        let land = self.world.land_comp[path[0] as usize];
        // Only new track counts against the landmass's rail.
        let mut new_meters = 0.0;
        for i in 0..path.len().saturating_sub(1) {
            if !self.world.rail_graph.edges.contains(&edge_key(path[i], path[i + 1])) {
                new_meters += self.cell_meters(path[i], path[i + 1]);
            }
        }
        let prev = self.corridor.km_on_land.get(&land).copied().unwrap_or(0.0);
        self.corridor.km_on_land.insert(land, prev + new_meters / 1000.0);
        let station_ids: Vec<u32> = path
            .iter()
            .filter(|c| self.world.settlement_cells.contains(c))
            .map(|c| self.world.settlement_by_cell[c].id)
            .collect();
        let km = self.path_meters(&path) / 1000.0;
        self.corridor.planned.push(PlannedLine { kind, path: path.clone() });
        self.report.report.planned.push(ReportPlannedLine { kind, station_ids, km });
        self.commit(&path);
    }

    /// `dirOf(a, b)`.
    #[inline]
    pub fn dir_of(&self, a: u32, b: u32) -> [f64; 2] {
        dir_of(&self.world, a, b)
    }

    /// `admit(station, nb)` on `railGraph.now`.
    pub fn admit(&self, station: u32, nb: u32) -> f64 {
        admit_with(&self.world, &self.world.rail_graph, self.world.rail_graph.start_cos, station, nb)
    }

    /// `admit(station, nb, g)`.
    pub fn admit_in(&self, g: &PlanarRailGraphState<'_>, station: u32, nb: u32) -> f64 {
        admit_with(&self.world, g, self.world.rail_graph.start_cos, station, nb)
    }
}
