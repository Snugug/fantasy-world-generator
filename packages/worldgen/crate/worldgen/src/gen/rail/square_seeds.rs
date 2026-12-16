//! Port of packages/generator/src/rail/square-seeds.ts.
//!
//! Ways out along track already at the first station (and a run on beyond it where the line ends
//! there), and likewise the ways in at the far station (`squareGoals`).

use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::{JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, TURN_COST_PER_RAD2};
use crate::math::dot;
use crate::gen::rail::plan_straighten::RUN_ON_SHARED_SHARE;
use crate::gen::rail::rules::COS_MAX_STATION;
use crate::gen::rail::square_search::SquareSearch;
use crate::gen::rail::square_segment::{len_of, SquareStretch, SquareWatch};
use crate::gen::rail::square_segment_args::SquareSegmentArgs;
use rustc_hash::FxHashMap;

/// `squareSeeds`' result: the prefix (from `a`) of each seeded half-edge that leaves track.
pub struct SquareSeeds {
    pub sq_prefix: FxHashMap<u32, Vec<u32>>,
}

/// `SqGoal`: a goal cell on track at the far station.
#[derive(Clone, Debug)]
pub struct SqGoal {
    pub suffix: Vec<u32>,
    pub extra: f64,
    pub onward: [f64; 2],
    pub merge_cos: f64,
}

/// `squareGoals`' result.
pub struct SquareGoals {
    /// Goal cells (lookup only; each cell's goals in the order added).
    pub sq_goal: FxHashMap<u32, Vec<SqGoal>>,
    /// The suffix a stretch reaching a goal cell by half-edge `he` runs on with (filled by the search run).
    pub sq_chosen: FxHashMap<u32, Vec<u32>>,
}

/// The station's track neighbours, sorted ascending (`[...(g.nodeNeighbors.get(st) ?? [])].sort((x, y) => x - y)`).
fn sorted_tracks(g: &PlanarRailGraphState<'_>, st: u32) -> Vec<u32> {
    let mut v: Vec<u32> = g.node_neighbors.get(&st).map(|s| s.iter().copied().collect()).unwrap_or_default();
    v.sort_by(|&x, &y| crate::ord(x as f64 - y as f64));
    v
}

impl<'a> Plan<'a> {
    /// `trackCells(st, t)`: cells along the track from `st` through its neighbour `t`, to the first
    /// station or junction (at most JUNCTION_MAX_SHARED_CELLS).
    pub fn sq_track_cells(&self, g: &PlanarRailGraphState<'a>, land: i32, st: u32, t: u32) -> Vec<u32> {
        let mut cells: Vec<u32> = Vec::new();
        let mut prev = st;
        let mut cur = t;
        for _k in 0..JUNCTION_MAX_SHARED_CELLS {
            if self.world.settlement_cells.contains(&cur) || self.world.land_comp[cur as usize] != land {
                break;
            }
            let Some(nbs) = g.node_neighbors.get(&cur) else { break };
            if nbs.len() != 2 {
                break;
            }
            cells.push(cur);
            let Some(nx) = nbs.iter().copied().find(|&x| x != prev) else { break };
            prev = cur;
            cur = nx;
        }
        cells
    }

    /// `runToEnd(st, t)`: the track from `st` through `t` to the next station, where that station is
    /// the end of a line: (its plain cells, that station), or None.
    pub fn sq_run_to_end(&self, g: &PlanarRailGraphState<'a>, land: i32, st: u32, t: u32) -> Option<(Vec<u32>, u32)> {
        let mut cells: Vec<u32> = Vec::new();
        let mut prev = st;
        let mut cur = t;
        for _k in 0..64 {
            if self.world.settlement_cells.contains(&cur) {
                return if cur != st && g.node_neighbors.get(&cur).map_or(0, |s| s.len()) == 1 { Some((cells, cur)) } else { None };
            }
            let nbs = g.node_neighbors.get(&cur)?;
            if nbs.len() != 2 || self.world.land_comp[cur as usize] != land {
                return None;
            }
            cells.push(cur);
            let nx = nbs.iter().copied().find(|&x| x != prev)?;
            prev = cur;
            cur = nx;
        }
        None
    }

    /// `carriesThrough(st, t)`: a train coming in to `st` on its track from `t` carries on through it onto another of its tracks.
    pub fn sq_carries_through(&self, g: &PlanarRailGraphState<'a>, st: u32, t: u32) -> bool {
        if let Some(tracks) = g.node_neighbors.get(&st) {
            for &o in tracks.iter() {
                if o != t && dot(self.world.dir_of(t, st), self.world.dir_of(st, o)) >= *COS_MAX_STATION {
                    return true;
                }
            }
        }
        false
    }

    /// `throughOn(st, t, before)`: a train through `st` can run onto its track to `t`.
    pub fn sq_through_on(&self, g: &PlanarRailGraphState<'a>, st: u32, t: u32, before: i32) -> bool {
        if before >= 0 {
            return dot(self.world.dir_of(before as u32, st), self.world.dir_of(st, t)) >= *COS_MAX_STATION;
        }
        let side = g.side_of(st, t);
        if let Some(tracks) = g.node_neighbors.get(&st) {
            for &o in tracks.iter() {
                if o == t || (side != 0 && g.side_of(st, o) == side) {
                    continue;
                }
                if -dot(self.world.dir_of(st, o), self.world.dir_of(st, t)) >= g.start_cos {
                    return true;
                }
            }
        }
        false
    }

    /// Seeds the search from half-edges leaving track cell `j` (both seed loops of squareSeeds).
    #[allow(clippy::too_many_arguments)]
    fn sq_seed_from(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        search: &mut SquareSearch,
        g: &mut PlanarRailGraphState<'a>,
        sq_prefix: &mut FxHashMap<u32, Vec<u32>>,
        j: u32,
        tdir: [f64; 2],
        shared_cost: f64,
        skip_a: bool,
        prefix: &[u32],
    ) {
        let state = self.args.state;
        let mesh = &state.mesh;
        let (a, b) = (st.a, st.b);
        let gen = self.straighten.sq_gen;
        let s = mesh.cell_neighbor_offsets[j as usize];
        let e = mesh.cell_neighbor_offsets[j as usize + 1];
        for he in s..e {
            let w = mesh.cell_neighbor_ids[he as usize];
            if w == b || (skip_a && w == a) || !self.sq_step_ok(given, st, watch, search, g, j, w, he) {
                continue;
            }
            let cos = dot(tdir, self.world.dir_of(j, w));
            if cos < *COS_MAX_STATION {
                continue;
            }
            let c0 = self.sq_step_cost(st, g, j, w, he);
            if !c0.is_finite() {
                continue;
            }
            let turn = f64::acos(f64::max(-1.0, f64::min(1.0, cos)));
            let g0 = shared_cost + c0 + turn * turn * TURN_COST_PER_RAD2 * self.world.cell_meters(j, w);
            let hu = he as usize;
            if self.straighten.sq_stamp[hu] == gen && self.straighten.sq_g[hu] <= g0 {
                continue;
            }
            self.straighten.sq_stamp[hu] = gen;
            self.straighten.sq_g[hu] = g0;
            self.straighten.sq_prev[hu] = -1;
            sq_prefix.insert(he, prefix.to_vec());
            search.heap.push(he, g0 + self.world.cell_meters(w, b));
        }
    }

    /// Adds every neighbour of `j` to the end zone.
    fn sq_end_zone_around(&self, search: &mut SquareSearch, j: u32) {
        let mesh = &self.args.state.mesh;
        let s = mesh.cell_neighbor_offsets[j as usize] as usize;
        let e = mesh.cell_neighbor_offsets[j as usize + 1] as usize;
        for k in s..e {
            search.end_zone.insert(mesh.cell_neighbor_ids[k]);
        }
    }

    /// `squareSeeds(...)`: ways out along track already at the first station, and a run on beyond it.
    pub fn square_seeds(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        search: &mut SquareSearch,
        g: &mut PlanarRailGraphState<'a>,
    ) -> SquareSeeds {
        let line = given.line;
        let land = line.land;
        let a = st.a;
        let mut sq_prefix: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        // Or run out on a track along the axis to a junction and branch off there.
        for t in sorted_tracks(g, a) {
            if !line.square_same_end(self, g, a, t, watch.was_a) || !self.sq_through_on(g, a, t, watch.into_start) {
                continue;
            }
            // Where the line may run on along this track to the end of a line, it does not join it to
            // turn back into this station.
            if given.si == 0 && a == given.path[0] && self.sq_run_to_end(g, land, a, t).is_some() {
                continue;
            }
            let along = self.sq_track_cells(g, land, a, t);
            for &j in &along {
                self.sq_end_zone_around(search, j);
            }
            let mut shared = 0.0;
            let mut prev = a;
            for k in 0..along.len() {
                let j = along[k];
                shared += self.world.cell_meters(prev, j);
                let tdir = self.world.dir_of(prev, j);
                prev = j;
                let mut prefix: Vec<u32> = vec![a];
                prefix.extend_from_slice(&along[..k + 1]);
                self.sq_seed_from(given, st, watch, search, g, &mut sq_prefix, j, tdir, shared * JUNCTION_SHARED_COST_SHARE, false, &prefix);
            }
        }
        // A line that starts here may instead start at the far end of one of the station's tracks (the
        // end of a line), run in on it towards here and leave it at a junction before the station.
        if given.run_on && given.si == 0 && a == given.path[0] {
            for t in sorted_tracks(g, a) {
                let Some((along, far)) = self.sq_run_to_end(g, land, a, t) else { continue };
                if self.sq_carries_through(g, a, t) {
                    continue;
                }
                search.run_on_far.push(far);
                let mut inward: Vec<u32> = vec![far];
                inward.extend(along.iter().rev().copied());
                for k in 0..along.len() {
                    let j = along[k];
                    let idx = inward.iter().position(|&c| c == j).map_or(-1i64, |i| i as i64);
                    // (`inward.slice(0, idx + 1)`: idx is found, j is on it.)
                    let pre0: Vec<u32> = inward[..(idx + 1) as usize].to_vec();
                    let tdir = self.world.dir_of(pre0[pre0.len() - 2], j);
                    let shared = len_of(self, &pre0);
                    self.sq_end_zone_around(search, j);
                    self.sq_seed_from(given, st, watch, search, g, &mut sq_prefix, j, tdir, shared * RUN_ON_SHARED_SHARE, true, &pre0);
                }
            }
        }
        SquareSeeds { sq_prefix }
    }

    /// `squareGoals(...)`: ways in along track already at the far station, and a run on beyond it.
    pub fn square_goals(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        search: &mut SquareSearch,
        g: &PlanarRailGraphState<'a>,
    ) -> SquareGoals {
        let line = given.line;
        let land = line.land;
        let segs = &line.segs;
        let path = given.path;
        let b = st.b;
        let mut sq_goal: FxHashMap<u32, Vec<SqGoal>> = FxHashMap::default();
        let last_seg = given.si == segs.len() - 1;
        for t in sorted_tracks(g, b) {
            if !line.square_same_end(self, g, b, t, watch.was_b) {
                continue;
            }
            if last_seg && b == path[path.len() - 1] && self.sq_run_to_end(g, land, b, t).is_some() {
                continue;
            }
            let skip = if watch.next_after >= 0 {
                dot(self.world.dir_of(t, b), self.world.dir_of(b, watch.next_after as u32)) < *COS_MAX_STATION
            } else {
                !self.sq_through_on(g, b, t, -1)
            };
            if skip {
                continue;
            }
            let along = self.sq_track_cells(g, land, b, t);
            for &j in &along {
                self.sq_end_zone_around(search, j);
            }
            let mut shared = 0.0;
            let mut prev = b;
            for k in 0..along.len() {
                let j = along[k];
                shared += self.world.cell_meters(prev, j);
                prev = j;
                let mut suffix: Vec<u32> = along[..k].iter().rev().copied().collect();
                suffix.push(b);
                let onward = self.world.dir_of(j, suffix[0]);
                sq_goal.entry(j).or_default().push(SqGoal {
                    suffix,
                    extra: shared * JUNCTION_SHARED_COST_SHARE,
                    onward,
                    merge_cos: *COS_MAX_STATION,
                });
            }
        }
        // A line that ends here may instead join one of the station's tracks facing away from it and
        // run on to the station at that track's far end, where that is the end of a line.
        if given.run_on && last_seg && b == path[path.len() - 1] {
            for t in sorted_tracks(g, b) {
                let Some((along, far)) = self.sq_run_to_end(g, land, b, t) else { continue };
                if self.sq_carries_through(g, b, t) {
                    continue;
                }
                search.run_on_far.push(far);
                // Anywhere along it: the branch merges where it meets the track at a gentle angle.
                for k in 0..along.len() {
                    let j = along[k];
                    let mut suffix: Vec<u32> = along[k + 1..].to_vec();
                    suffix.push(far);
                    self.sq_end_zone_around(search, j);
                    let mut whole: Vec<u32> = vec![j];
                    whole.extend_from_slice(&suffix);
                    let extra = len_of(self, &whole) * RUN_ON_SHARED_SHARE;
                    let onward = self.world.dir_of(j, suffix[0]);
                    sq_goal.entry(j).or_default().push(SqGoal { suffix, extra, onward, merge_cos: *COS_MAX_STATION });
                }
            }
        }
        SquareGoals { sq_goal, sq_chosen: FxHashMap::default() }
    }
}
