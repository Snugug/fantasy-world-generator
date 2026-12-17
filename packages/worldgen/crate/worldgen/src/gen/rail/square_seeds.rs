//! Ways out along track already at the first station (and a run on beyond it where the line ends
//! there), and likewise the ways in at the far station (the goals).

use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::{JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, TURN_COST_PER_RAD2};
use crate::gen::rail::plan_straighten::RUN_ON_SHARED_SHARE;
use crate::gen::rail::rules::COS_MAX_STATION;
use crate::gen::rail::square_path::SquareCtx;
use crate::gen::rail::square_search::SquareSearch;
use crate::gen::rail::square_segment::len_of;
use crate::math::{clamp_acos, dot};
use rustc_hash::FxHashMap;

/// The prefix (from `a`) of each seeded half-edge that leaves track.
pub struct SquareSeeds {
    pub sq_prefix: FxHashMap<u32, Vec<u32>>,
}

/// A goal cell on track at the far station: the way on from it, what that costs, the direction it
/// runs on in, and the least cosine a way may merge into it at.
#[derive(Clone, Debug)]
pub struct SqGoal {
    pub suffix: Vec<u32>,
    pub extra: f64,
    pub onward: [f64; 2],
    pub merge_cos: f64,
}

/// The far station's goals.
pub struct SquareGoals {
    /// Goal cells (lookup only; each cell's goals in the order added).
    pub sq_goal: FxHashMap<u32, Vec<SqGoal>>,
    /// The suffix a stretch reaching a goal cell by half-edge `he` runs on with (filled by the search run).
    pub sq_chosen: FxHashMap<u32, Vec<u32>>,
}

/// A seed of the search: track cell `j` reached along track in direction `tdir`, at `shared_cost`,
/// by way of `prefix` (from the station).
struct Seed<'s> {
    j: u32,
    tdir: [f64; 2],
    shared_cost: f64,
    /// Whether steps back into the first station are barred.
    skip_a: bool,
    prefix: &'s [u32],
}

/// The station's track neighbours, ascending.
fn sorted_tracks(g: &PlanarRailGraphState<'_>, st: u32) -> Vec<u32> {
    let mut v: Vec<u32> = g.node_neighbors.get(&st).map(|s| s.iter().copied().collect()).unwrap_or_default();
    v.sort_unstable();
    v
}

impl<'a> Plan<'a> {
    /// Cells along the track from `st` through its neighbour `t`, to the first station or junction
    /// (at most JUNCTION_MAX_SHARED_CELLS).
    pub fn sq_track_cells(&self, g: &PlanarRailGraphState<'a>, land: i32, st: u32, t: u32) -> Vec<u32> {
        let mut cells: Vec<u32> = Vec::new();
        let (mut prev, mut cur) = (st, t);
        for _k in 0..JUNCTION_MAX_SHARED_CELLS {
            if self.world.settlement_cells.contains(&cur) || self.world.land_comp[cur as usize] != land {
                break;
            }
            let Some(nbs) = g.node_neighbors.get(&cur).filter(|n| n.len() == 2) else { break };
            cells.push(cur);
            let Some(nx) = nbs.iter().copied().find(|&x| x != prev) else { break };
            (prev, cur) = (cur, nx);
        }
        cells
    }

    /// The track from `st` through `t` to the next station, where that station is the end of a
    /// line: (its plain cells, that station), or None.
    pub fn sq_run_to_end(&self, g: &PlanarRailGraphState<'a>, land: i32, st: u32, t: u32) -> Option<(Vec<u32>, u32)> {
        let mut cells: Vec<u32> = Vec::new();
        let (mut prev, mut cur) = (st, t);
        for _k in 0..64 {
            if self.world.settlement_cells.contains(&cur) {
                return (cur != st && g.node_neighbors.get(&cur).map_or(0, |s| s.len()) == 1).then_some((cells, cur));
            }
            let nbs = g.node_neighbors.get(&cur)?;
            if nbs.len() != 2 || self.world.land_comp[cur as usize] != land {
                return None;
            }
            cells.push(cur);
            let nx = nbs.iter().copied().find(|&x| x != prev)?;
            (prev, cur) = (cur, nx);
        }
        None
    }

    /// Whether a train coming in to `st` on its track from `t` carries on through it onto another of its tracks.
    pub fn sq_carries_through(&self, g: &PlanarRailGraphState<'a>, st: u32, t: u32) -> bool {
        g.node_neighbors.get(&st).is_some_and(|tracks| tracks.iter().any(|&o| o != t && dot(self.world.dir_of(t, st), self.world.dir_of(st, o)) >= *COS_MAX_STATION))
    }

    /// Whether a train through `st` (from `before`, or along its tracks) can run onto its track to `t`.
    pub fn sq_through_on(&self, g: &PlanarRailGraphState<'a>, st: u32, t: u32, before: i32) -> bool {
        if before >= 0 {
            return dot(self.world.dir_of(before as u32, st), self.world.dir_of(st, t)) >= *COS_MAX_STATION;
        }
        let side = g.side_of(st, t);
        let Some(tracks) = g.node_neighbors.get(&st) else { return false };
        tracks.iter().any(|&o| !(o == t || (side != 0 && g.side_of(st, o) == side)) && -dot(self.world.dir_of(st, o), self.world.dir_of(st, t)) >= g.start_cos)
    }

    /// Seeds the search with the half-edges leaving track at `seed.j`.
    fn sq_seed_from(&mut self, cx: &SquareCtx<'_, 'a>, search: &mut SquareSearch, g: &mut PlanarRailGraphState<'a>, sq_prefix: &mut FxHashMap<u32, Vec<u32>>, seed: &Seed<'_>) {
        let mesh = &{ self.args.state }.mesh;
        let (a, b, j) = (cx.st.a, cx.st.b, seed.j);
        let gen = self.straighten.sq_gen;
        for he in mesh.half_edges(j) {
            let w = mesh.cell_neighbor_ids[he as usize];
            if w == b || (seed.skip_a && w == a) || !self.sq_step_ok(cx, search, g, j, w, he) {
                continue;
            }
            let cos = dot(seed.tdir, self.world.dir_of(j, w));
            if cos < *COS_MAX_STATION {
                continue;
            }
            let c0 = self.sq_step_cost(cx.st, g, j, w, he);
            if !c0.is_finite() {
                continue;
            }
            let turn = clamp_acos(cos);
            let g0 = seed.shared_cost + c0 + turn * turn * TURN_COST_PER_RAD2 * self.world.cell_meters(j, w);
            let hu = he as usize;
            if self.straighten.sq_stamp[hu] == gen && self.straighten.sq_g[hu] <= g0 {
                continue;
            }
            self.straighten.sq_stamp[hu] = gen;
            self.straighten.sq_g[hu] = g0;
            self.straighten.sq_prev[hu] = -1;
            sq_prefix.insert(he, seed.prefix.to_vec());
            search.heap.push(he, g0 + self.world.cell_meters(w, b));
        }
    }

    /// Adds every neighbour of `j` to the end zone.
    fn sq_end_zone_around(&self, search: &mut SquareSearch, j: u32) {
        search.end_zone.extend(self.args.state.mesh.neighbors(j).iter().copied());
    }

    /// Ways out along track already at the first station, and a run on beyond it.
    pub fn square_seeds(&mut self, cx: &SquareCtx<'_, 'a>, search: &mut SquareSearch, g: &mut PlanarRailGraphState<'a>) -> SquareSeeds {
        let (given, line, a) = (cx.given, cx.given.line, cx.st.a);
        let mut sq_prefix: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        let starts_line = given.si == 0 && a == given.path[0];
        // Or run out on a track along the axis to a junction and branch off there.
        for t in sorted_tracks(g, a) {
            if !line.square_same_end(self, g, a, t, cx.watch.was_a) || !self.sq_through_on(g, a, t, cx.watch.into_start) {
                continue;
            }
            // Where the line may run on along this track to the end of a line, it does not join it to
            // turn back into this station.
            if starts_line && self.sq_run_to_end(g, line.land, a, t).is_some() {
                continue;
            }
            let along = self.sq_track_cells(g, line.land, a, t);
            for &j in &along {
                self.sq_end_zone_around(search, j);
            }
            let (mut shared, mut prev) = (0.0, a);
            for k in 0..along.len() {
                let j = along[k];
                shared += self.world.cell_meters(prev, j);
                let tdir = self.world.dir_of(prev, j);
                prev = j;
                let prefix: Vec<u32> = std::iter::once(a).chain(along[..k + 1].iter().copied()).collect();
                let seed = Seed { j, tdir, shared_cost: shared * JUNCTION_SHARED_COST_SHARE, skip_a: false, prefix: &prefix };
                self.sq_seed_from(cx, search, g, &mut sq_prefix, &seed);
            }
        }
        // A line that starts here may instead start at the far end of one of the station's tracks (the
        // end of a line), run in on it towards here and leave it at a junction before the station.
        if given.run_on && starts_line {
            for t in sorted_tracks(g, a) {
                let Some((along, far)) = self.sq_run_to_end(g, line.land, a, t) else { continue };
                if self.sq_carries_through(g, a, t) {
                    continue;
                }
                search.run_on_far.push(far);
                let inward: Vec<u32> = std::iter::once(far).chain(along.iter().rev().copied()).collect();
                for &j in &along {
                    let idx = inward.iter().position(|&c| c == j).expect("j is on the way in");
                    let pre0 = &inward[..idx + 1];
                    let tdir = self.world.dir_of(pre0[pre0.len() - 2], j);
                    let shared = len_of(self, pre0);
                    self.sq_end_zone_around(search, j);
                    let seed = Seed { j, tdir, shared_cost: shared * RUN_ON_SHARED_SHARE, skip_a: true, prefix: pre0 };
                    self.sq_seed_from(cx, search, g, &mut sq_prefix, &seed);
                }
            }
        }
        SquareSeeds { sq_prefix }
    }

    /// Ways in along track already at the far station, and a run on beyond it.
    pub fn square_goals(&mut self, cx: &SquareCtx<'_, 'a>, search: &mut SquareSearch, g: &PlanarRailGraphState<'a>) -> SquareGoals {
        let (given, line, b) = (cx.given, cx.given.line, cx.st.b);
        let mut sq_goal: FxHashMap<u32, Vec<SqGoal>> = FxHashMap::default();
        let ends_line = given.si == line.segs.len() - 1 && b == given.path[given.path.len() - 1];
        for t in sorted_tracks(g, b) {
            if !line.square_same_end(self, g, b, t, cx.watch.was_b) || (ends_line && self.sq_run_to_end(g, line.land, b, t).is_some()) {
                continue;
            }
            let next_after = cx.watch.next_after;
            let skip = if next_after >= 0 { dot(self.world.dir_of(t, b), self.world.dir_of(b, next_after as u32)) < *COS_MAX_STATION } else { !self.sq_through_on(g, b, t, -1) };
            if skip {
                continue;
            }
            let along = self.sq_track_cells(g, line.land, b, t);
            for &j in &along {
                self.sq_end_zone_around(search, j);
            }
            let (mut shared, mut prev) = (0.0, b);
            for k in 0..along.len() {
                let j = along[k];
                shared += self.world.cell_meters(prev, j);
                prev = j;
                let suffix: Vec<u32> = along[..k].iter().rev().copied().chain(std::iter::once(b)).collect();
                let onward = self.world.dir_of(j, suffix[0]);
                sq_goal.entry(j).or_default().push(SqGoal { suffix, extra: shared * JUNCTION_SHARED_COST_SHARE, onward, merge_cos: *COS_MAX_STATION });
            }
        }
        // A line that ends here may instead join one of the station's tracks facing away from it and
        // run on to the station at that track's far end, where that is the end of a line.
        if given.run_on && ends_line {
            self.sq_run_on_goals(cx, search, g, &mut sq_goal);
        }
        SquareGoals { sq_goal, sq_chosen: FxHashMap::default() }
    }

    /// The goals of a line running on past the far station to the end of one of its tracks: anywhere
    /// along it (the branch merges where it meets the track at a gentle angle).
    fn sq_run_on_goals(&mut self, cx: &SquareCtx<'_, 'a>, search: &mut SquareSearch, g: &PlanarRailGraphState<'a>, sq_goal: &mut FxHashMap<u32, Vec<SqGoal>>) {
        let b = cx.st.b;
        for t in sorted_tracks(g, b) {
            let Some((along, far)) = self.sq_run_to_end(g, cx.given.line.land, b, t) else { continue };
            if self.sq_carries_through(g, b, t) {
                continue;
            }
            search.run_on_far.push(far);
            for k in 0..along.len() {
                let j = along[k];
                let suffix: Vec<u32> = along[k + 1..].iter().copied().chain(std::iter::once(far)).collect();
                self.sq_end_zone_around(search, j);
                let whole: Vec<u32> = std::iter::once(j).chain(suffix.iter().copied()).collect();
                let extra = len_of(self, &whole) * RUN_ON_SHARED_SHARE;
                let onward = self.world.dir_of(j, suffix[0]);
                sq_goal.entry(j).or_default().push(SqGoal { suffix, extra, onward, merge_cos: *COS_MAX_STATION });
            }
        }
    }
}
