//! The search for a square way: the ground it may cross, what a step costs, its first steps out
//! of the station, and the run to the cheapest square arrival. The search's scratch (`sq_g`,
//! `sq_prev`, `sq_stamp`, `sq_gen`) is the straightening's (`self.straighten`).

use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::{PARALLEL_COST, TURN_COST_PER_RAD2};
use crate::gen::rail::plan_straighten::{ground_cost_of, RIVER_CELL_COST_M, SQUARE_COST_SHARE};
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, RAILWAY_ENGINEERING_RULES};
use crate::gen::rail::square_path::SquareCtx;
use crate::gen::rail::square_seeds::{SqGoal, SquareGoals};
use crate::gen::rail::square_segment::SquareStretch;
use crate::math::{clamp_acos, dot};
use rustc_hash::{FxHashMap, FxHashSet};

/// The search for one square way.
pub struct SquareSearch {
    pub budget: f64,
    /// Distance between the stretch's stations.
    pub direct: f64,
    /// Cells near the stretch's ends (and the junctions it may leave track at) where it may run beside track.
    pub end_zone: FxHashSet<u32>,
    pub heap: MinHeap,
    /// Far stations a line may run on to, whose way is searched too.
    pub run_on_far: Vec<u32>,
}

/// Where the search arrived: the last half-edge (-1: nowhere), and the suffix of the goal it joined.
pub struct SquareSearchRun {
    pub best_he: i32,
    pub best_suffix: Option<Vec<u32>>,
}

impl<'a> Plan<'a> {
    /// Whether cell `c` lies within the ellipse round the stretch's stations (or round a station the
    /// line may run on to).
    fn sq_in_ellipse(&self, st: &SquareStretch, search: &SquareSearch, c: u32) -> bool {
        let (a, b) = (st.a, st.b);
        let slack = 2.0 * self.calls.cell_km * 1000.0;
        if self.world.cell_meters(a, c) + self.world.cell_meters(c, b) <= 1.5 * search.direct + slack {
            return true;
        }
        search.run_on_far.iter().any(|&f| {
            let other = if f == a || self.world.cell_meters(f, a) > self.world.cell_meters(f, b) { a } else { b };
            self.world.cell_meters(other, c) + self.world.cell_meters(c, f) <= 1.5 * self.world.cell_meters(other, f) + slack
        })
    }

    /// Whether the square way may step from `u` to `v` by half-edge `he`.
    pub fn sq_step_ok(&mut self, cx: &SquareCtx<'_, 'a>, search: &SquareSearch, g: &mut PlanarRailGraphState<'a>, u: u32, v: u32, he: u32) -> bool {
        if self.world.land_comp[v as usize] != cx.given.line.land || self.world.he_metrics.ensure(he) != 1 || self.world.he_metrics.steep[he as usize] == 1 {
            return false;
        }
        if g.would_cross_existing(he, u, v) {
            return false;
        }
        if v == cx.st.b {
            return true;
        }
        if self.world.settlement_cells.contains(&v) || g.has_node(v) || cx.watch.own.contains(&v) || !self.sq_in_ellipse(cx.st, search, v) {
            return false;
        }
        // Beside other track only near the stretch's ends and junctions.
        if g.rail_ring_dist[v as usize] == 1 && g.station_ring[v as usize] != 1 && !search.end_zone.contains(&v) {
            return false;
        }
        let stations = &self.through_running.station_cells_all;
        !self.args.state.mesh.neighbors(v).iter().any(|nb| self.world.settlement_cells.contains(nb) && !stations.contains(nb))
    }

    /// What the step from `u` to `v` by half-edge `he` costs.
    pub fn sq_step_cost(&self, st: &SquareStretch, g: &PlanarRailGraphState<'a>, u: u32, v: u32, he: u32) -> f64 {
        let state = self.args.state;
        let base = if !is_dry_land_cell(state, u) || !is_dry_land_cell(state, v) {
            self.world.cell_meters(u, v) * RAILWAY_ENGINEERING_RULES.bridge_cost_factor
        } else {
            ground_cost_of(&self.world.he_metrics.half_edge_profile(he, u, v))
        };
        let parallel = if v != st.b && g.rail_ring_dist[v as usize] <= 2 && g.station_ring[v as usize] != 1 { PARALLEL_COST } else { 1.0 };
        let river = if v != st.b && v != st.a && self.straighten.river_of_cell[v as usize] >= 0 { RIVER_CELL_COST_M } else { 0.0 };
        base * parallel + river
    }

    /// Records `ng` as the best cost into half-edge `he` (from `prev`) unless one no dearer is known.
    fn sq_improve(&mut self, he: u32, ng: f64, prev: i32) -> bool {
        let (gen, h) = (self.straighten.sq_gen, he as usize);
        if self.straighten.sq_stamp[h] == gen && self.straighten.sq_g[h] <= ng {
            return false;
        }
        self.straighten.sq_stamp[h] = gen;
        self.straighten.sq_g[h] = ng;
        self.straighten.sq_prev[h] = prev;
        true
    }

    /// The search, seeded with the first steps out of `a`.
    pub fn square_search(&mut self, cx: &SquareCtx<'_, 'a>, g: &mut PlanarRailGraphState<'a>) -> SquareSearch {
        let mesh = &{ self.args.state }.mesh;
        let line = cx.given.line;
        let (a, b) = (cx.st.a, cx.st.b);
        let mut search = SquareSearch {
            budget: SQUARE_COST_SHARE * cx.watch.old_cost,
            direct: self.world.cell_meters(a, b),
            end_zone: FxHashSet::default(),
            heap: MinHeap::new(),
            run_on_far: Vec::new(),
        };
        for c0 in [a, b] {
            let mut front = vec![c0];
            search.end_zone.insert(c0);
            for _ring in 0..3 {
                front = front.iter().flat_map(|&c| mesh.neighbors(c)).copied().filter(|&nb| search.end_zone.insert(nb)).collect();
            }
        }
        self.straighten.sq_gen = self.straighten.sq_gen.wrapping_add(1);
        let gen = self.straighten.sq_gen;
        for he in mesh.half_edges(a) {
            let w = mesh.cell_neighbor_ids[he as usize];
            if !self.sq_step_ok(cx, &search, g, a, w, he) {
                continue;
            }
            let fits = if line.two_track(g, a) { line.through_own(self, g, a, w, cx.watch.into_start) } else { line.square_same_end(self, g, a, w, cx.watch.was_a) };
            if !fits || !self.leaves_station(a, w, cx.watch.into_start, g) {
                continue;
            }
            let c0 = self.sq_step_cost(cx.st, g, a, w, he);
            if !c0.is_finite() {
                continue;
            }
            self.straighten.sq_stamp[he as usize] = gen;
            self.straighten.sq_g[he as usize] = c0;
            self.straighten.sq_prev[he as usize] = -1;
            search.heap.push(he, c0 + self.world.cell_meters(w, b));
        }
        search
    }

    /// Runs the search to the cheapest square arrival at `b`, or at a goal on track at it.
    pub fn square_search_run(&mut self, cx: &SquareCtx<'_, 'a>, search: &mut SquareSearch, goals: &SquareGoals, g: &mut PlanarRailGraphState<'a>) -> SquareSearchRun {
        let mesh = &{ self.args.state }.mesh;
        let b = cx.st.b;
        let mut sq_chosen = goals.sq_chosen.clone();
        while let Some((he, key)) = search.heap.pop() {
            let gc = self.straighten.sq_g[he as usize];
            let v = mesh.cell_neighbor_ids[he as usize];
            if key - self.world.cell_meters(v, b) > gc + 1e-6 {
                continue;
            }
            if gc > search.budget {
                break;
            }
            if v == b {
                return SquareSearchRun { best_he: he as i32, best_suffix: None };
            }
            // A junction cell is only ever reached by a branch joining the track there.
            if let Some(chosen) = sq_chosen.get(&he).filter(|_| goals.sq_goal.contains_key(&v)) {
                return SquareSearchRun { best_he: he as i32, best_suffix: Some(chosen.clone()) };
            }
            let u = self.world.he_metrics.origin[he as usize];
            let din = self.world.dir_of(u, v);
            for h2 in mesh.half_edges(v) {
                let w = mesh.cell_neighbor_ids[h2 as usize];
                match goals.sq_goal.get(&w) {
                    Some(jgs) if w != b => self.sq_join_goals(cx, search, g, &mut sq_chosen, (he, gc, din), h2, jgs),
                    _ => self.sq_step_on(cx, search, g, (he, gc, din), u, h2),
                }
            }
        }
        SquareSearchRun { best_he: -1, best_suffix: None }
    }

    /// From the head `(he, gc, din)` of the search at cell v, joins the track at goal cell `w` (by
    /// half-edge `h2`) for each of its goals the way may merge into.
    #[allow(clippy::too_many_arguments)]
    fn sq_join_goals(
        &mut self,
        cx: &SquareCtx<'_, 'a>,
        search: &mut SquareSearch,
        g: &mut PlanarRailGraphState<'a>,
        sq_chosen: &mut FxHashMap<u32, Vec<u32>>,
        (he, gc, din): (u32, f64, [f64; 2]),
        h2: u32,
        jgs: &[SqGoal],
    ) {
        let mesh = &{ self.args.state }.mesh;
        let (v, w) = (mesh.cell_neighbor_ids[he as usize], mesh.cell_neighbor_ids[h2 as usize]);
        for jg in jgs {
            let cj = dot(self.world.dir_of(v, w), jg.onward);
            if cj < jg.merge_cos || g.would_cross_existing(h2, v, w) || dot(din, self.world.dir_of(v, w)) < *COS_MAX_RUNNING {
                continue;
            }
            let c1 = self.sq_step_cost(cx.st, g, v, w, h2);
            let tj = clamp_acos(cj);
            let ng = gc + c1 + jg.extra + tj * tj * TURN_COST_PER_RAD2 * self.world.cell_meters(v, w);
            if ng.is_finite() && self.sq_improve(h2, ng, he as i32) {
                sq_chosen.insert(h2, jg.suffix.clone());
                search.heap.push(h2, ng);
            }
        }
    }

    /// From the head `(he, gc, din)` of the search at cell v (entered from `u`), steps on by
    /// half-edge `h2`: running on within the turn limit, and into the far station square to it.
    fn sq_step_on(&mut self, cx: &SquareCtx<'_, 'a>, search: &mut SquareSearch, g: &mut PlanarRailGraphState<'a>, (he, gc, din): (u32, f64, [f64; 2]), u: u32, h2: u32) {
        let mesh = &{ self.args.state }.mesh;
        let (v, w, b) = (mesh.cell_neighbor_ids[he as usize], mesh.cell_neighbor_ids[h2 as usize], cx.st.b);
        if w == u || !self.sq_step_ok(cx, search, g, v, w, h2) {
            return;
        }
        let cos = dot(din, self.world.dir_of(v, w));
        if cos < *COS_MAX_RUNNING {
            return;
        }
        if w == b {
            // Into the far station: square to its axis, fitting its tracks, facing on to the next call.
            let (line, watch) = (cx.given.line, cx.watch);
            let fits = if line.two_track(g, b) { line.through_own(self, g, b, v, watch.next_after) } else { line.square_same_end(self, g, b, v, watch.was_b) };
            if !fits || !self.leaves_station(b, v, -1, g) {
                return;
            }
            if watch.next_after >= 0 && dot(self.world.dir_of(v, b), self.world.dir_of(b, watch.next_after as u32)) < *COS_MAX_STATION {
                return;
            }
        }
        let c1 = self.sq_step_cost(cx.st, g, v, w, h2);
        if !c1.is_finite() {
            return;
        }
        let turn = clamp_acos(cos);
        let ng = gc + c1 + turn * turn * TURN_COST_PER_RAD2 * self.world.cell_meters(v, w);
        if self.sq_improve(h2, ng, he as i32) {
            search.heap.push(h2, ng + self.world.cell_meters(w, b));
        }
    }
}
