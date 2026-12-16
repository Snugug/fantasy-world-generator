//! Port of packages/generator/src/rail/square-search.ts.
//!
//! The search for a square way: the ground it may cross, what a step costs, its first steps out
//! of the station, and the run to the cheapest square arrival. The search's scratch (`sqG`,
//! `sqPrev`, `sqStamp`, `sqGen`) is planStraighten's (`self.straighten`).

use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::is_dry_land_cell;
use crate::gen::rail::graph::PlanarRailGraphState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::{PARALLEL_COST, TURN_COST_PER_RAD2};
use crate::math::dot;
use crate::gen::rail::plan_straighten::{ground_cost_of, RIVER_CELL_COST_M, SQUARE_COST_SHARE};
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, RAILWAY_ENGINEERING_RULES};
use crate::gen::rail::square_seeds::SquareGoals;
use crate::gen::rail::square_segment::{SquareStretch, SquareWatch};
use crate::gen::rail::square_segment_args::SquareSegmentArgs;
use rustc_hash::FxHashSet;

/// `squareSearch`'s result (its closures `inEllipse`, `stepOk`, `stepCost` are `Plan` methods
/// taking it).
pub struct SquareSearch {
    pub budget: f64,
    /// `cellMeters(a, b)`.
    pub direct: f64,
    /// Cells near the stretch's ends (and the junctions it may leave track at) where it may run beside track.
    pub end_zone: FxHashSet<u32>,
    pub heap: MinHeap,
    /// Far stations a line may run on to, whose way is searched too.
    pub run_on_far: Vec<u32>,
}

/// `squareSearchRun`'s result.
pub struct SquareSearchRun {
    /// `bestHe.now`.
    pub best_he: i32,
    /// `bestSuffix.now`.
    pub best_suffix: Option<Vec<u32>>,
}

impl<'a> Plan<'a> {
    /// `inEllipse(c)`.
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

    /// `stepOk(u, v, he)`.
    #[allow(clippy::too_many_arguments)]
    pub fn sq_step_ok(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        search: &SquareSearch,
        g: &mut PlanarRailGraphState<'a>,
        u: u32,
        v: u32,
        he: u32,
    ) -> bool {
        let state = self.args.state;
        let mesh = &state.mesh;
        if self.world.land_comp[v as usize] != given.line.land
            || self.world.he_metrics.ensure(he) != 1
            || self.world.he_metrics.steep[he as usize] == 1
        {
            return false;
        }
        if g.would_cross_existing(he, u, v) {
            return false;
        }
        if v == st.b {
            return true;
        }
        if self.world.settlement_cells.contains(&v) || g.has_node(v) || watch.own.contains(&v) || !self.sq_in_ellipse(st, search, v) {
            return false;
        }
        // Beside other track only near the stretch's ends and junctions.
        if g.rail_ring_dist[v as usize] == 1 && g.station_ring[v as usize] != 1 && !search.end_zone.contains(&v) {
            return false;
        }
        let s = mesh.cell_neighbor_offsets[v as usize] as usize;
        let e = mesh.cell_neighbor_offsets[v as usize + 1] as usize;
        for h2 in s..e {
            let nb = mesh.cell_neighbor_ids[h2];
            if self.world.settlement_cells.contains(&nb) && !self.through_running.station_cells_all.contains(&nb) {
                return false;
            }
        }
        true
    }

    /// `stepCost(u, v, he)`.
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

    /// `squareSearch(given, stretchPart, watchPart)`: the search, seeded with the first steps out of `a`.
    pub fn square_search(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        g: &mut PlanarRailGraphState<'a>,
    ) -> SquareSearch {
        let state = self.args.state;
        let mesh = &state.mesh;
        let line = given.line;
        let (a, b) = (st.a, st.b);
        let mut search = SquareSearch {
            budget: SQUARE_COST_SHARE * watch.old_cost,
            direct: self.world.cell_meters(a, b),
            end_zone: FxHashSet::default(),
            heap: MinHeap::new(),
            run_on_far: Vec::new(),
        };
        for c0 in [a, b] {
            let mut front = vec![c0];
            search.end_zone.insert(c0);
            for _ring in 0..3 {
                let mut next: Vec<u32> = Vec::new();
                for &c in &front {
                    let s = mesh.cell_neighbor_offsets[c as usize] as usize;
                    let e = mesh.cell_neighbor_offsets[c as usize + 1] as usize;
                    for k in s..e {
                        let nb = mesh.cell_neighbor_ids[k];
                        if search.end_zone.insert(nb) {
                            next.push(nb);
                        }
                    }
                }
                front = next;
            }
        }
        self.straighten.sq_gen = self.straighten.sq_gen.wrapping_add(1);
        let gen = self.straighten.sq_gen;
        let s = mesh.cell_neighbor_offsets[a as usize];
        let e = mesh.cell_neighbor_offsets[a as usize + 1];
        for he in s..e {
            let w = mesh.cell_neighbor_ids[he as usize];
            if !self.sq_step_ok(given, st, watch, &search, g, a, w, he) {
                continue;
            }
            let fits = if line.two_track(g, a) {
                line.through_own(self, g, a, w, watch.into_start)
            } else {
                line.square_same_end(self, g, a, w, watch.was_a)
            };
            if !fits || !self.leaves_station(a, w, watch.into_start, g) {
                continue;
            }
            let c0 = self.sq_step_cost(st, g, a, w, he);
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

    /// `squareSearchRun(...)`: runs the search to the cheapest square arrival.
    #[allow(clippy::too_many_arguments)]
    pub fn square_search_run(
        &mut self,
        given: &SquareSegmentArgs<'_, '_>,
        st: &SquareStretch,
        watch: &SquareWatch<'a>,
        search: &mut SquareSearch,
        goals: &SquareGoals,
        g: &mut PlanarRailGraphState<'a>,
    ) -> SquareSearchRun {
        let state = self.args.state;
        let mesh = &state.mesh;
        let line = given.line;
        let b = st.b;
        let gen = self.straighten.sq_gen;
        let mut sq_chosen = goals.sq_chosen.clone();
        let mut best_suffix: Option<Vec<u32>> = None;
        let mut best_he: i32 = -1;
        while search.heap.size() > 0 {
            let (he, key) = search.heap.pop().unwrap();
            let gc = self.straighten.sq_g[he as usize];
            if key - self.world.cell_meters(mesh.cell_neighbor_ids[he as usize], b) > gc + 1e-6 {
                continue;
            }
            if gc > search.budget {
                break;
            }
            let v = mesh.cell_neighbor_ids[he as usize];
            if v == b {
                best_he = he as i32;
                break;
            }
            // A junction cell is only ever reached by a branch joining the track there.
            if goals.sq_goal.contains_key(&v) {
                if let Some(chosen) = sq_chosen.get(&he) {
                    best_he = he as i32;
                    best_suffix = Some(chosen.clone());
                    break;
                }
            }
            let u = self.world.he_metrics.origin[he as usize];
            let din = self.world.dir_of(u, v);
            let s = mesh.cell_neighbor_offsets[v as usize];
            let e = mesh.cell_neighbor_offsets[v as usize + 1];
            for h2 in s..e {
                let w = mesh.cell_neighbor_ids[h2 as usize];
                if let Some(jgs) = goals.sq_goal.get(&w) {
                    if w != b {
                        for jg in jgs {
                            let dvw = self.world.dir_of(v, w);
                            let cj = dot(dvw, jg.onward);
                            if cj < jg.merge_cos || g.would_cross_existing(h2, v, w) || dot(din, self.world.dir_of(v, w)) < *COS_MAX_RUNNING {
                                continue;
                            }
                            let c1 = self.sq_step_cost(st, g, v, w, h2);
                            let tj = f64::acos(f64::max(-1.0, f64::min(1.0, cj)));
                            let ng = gc + c1 + jg.extra + tj * tj * TURN_COST_PER_RAD2 * self.world.cell_meters(v, w);
                            let h2u = h2 as usize;
                            if ng.is_finite() && (self.straighten.sq_stamp[h2u] != gen || self.straighten.sq_g[h2u] > ng) {
                                self.straighten.sq_stamp[h2u] = gen;
                                self.straighten.sq_g[h2u] = ng;
                                self.straighten.sq_prev[h2u] = he as i32;
                                sq_chosen.insert(h2, jg.suffix.clone());
                                search.heap.push(h2, ng);
                            }
                        }
                        continue;
                    }
                }
                if w == u || !self.sq_step_ok(given, st, watch, search, g, v, w, h2) {
                    continue;
                }
                let cos = dot(din, self.world.dir_of(v, w));
                if cos < *COS_MAX_RUNNING {
                    continue;
                }
                if w == b {
                    // Into the far station: square to its axis, fitting its tracks, facing on to the next call.
                    let fits = if line.two_track(g, b) {
                        line.through_own(self, g, b, v, watch.next_after)
                    } else {
                        line.square_same_end(self, g, b, v, watch.was_b)
                    };
                    if !fits || !self.leaves_station(b, v, -1, g) {
                        continue;
                    }
                    if watch.next_after >= 0 && dot(self.world.dir_of(v, b), self.world.dir_of(b, watch.next_after as u32)) < *COS_MAX_STATION {
                        continue;
                    }
                }
                let c1 = self.sq_step_cost(st, g, v, w, h2);
                if !c1.is_finite() {
                    continue;
                }
                let turn = f64::acos(f64::max(-1.0, f64::min(1.0, cos)));
                let ng = gc + c1 + turn * turn * TURN_COST_PER_RAD2 * self.world.cell_meters(v, w);
                let h2u = h2 as usize;
                if self.straighten.sq_stamp[h2u] == gen && self.straighten.sq_g[h2u] <= ng {
                    continue;
                }
                self.straighten.sq_stamp[h2u] = gen;
                self.straighten.sq_g[h2u] = ng;
                self.straighten.sq_prev[h2u] = he as i32;
                search.heap.push(h2, ng + self.world.cell_meters(w, b));
            }
        }
        SquareSearchRun { best_he, best_suffix }
    }
}
