//! One leg searched anew: an A* over half-edges from the leg's start (or a junction on the track
//! out of it) to its goals (or a junction on the track into them).

use rustc_hash::FxHashMap;

use crate::core::{MeshGraph, WorldState};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_corridor::PlanCorridor;
use crate::gen::rail::plan_legs::{LegQuery, PlanLegs, TURN_COST_PER_RAD2};
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::rules::{COS_MAX_STATION, DEG_TO_RAD};
use crate::gen::rail::search_types::REFUSED;
use crate::math::dot;

/// Most half-edges a leg search settles.
const MAX_STATES: u64 = 120_000;

/// Half-edges settled before checking bidirectional cell reachability (zero memo pollution when reachable).
const REACH_CHECK_AT: u64 = 250;

/// Half-edges settled before upgrading the heuristic via backward cell-level Dijkstra.
const BWD_POTENTIAL_AT: u64 = 800;

/// `acos`, its argument clamped to [-1, 1].
#[inline]
pub(super) fn clamp_acos(x: f64) -> f64 {
    f64::acos(f64::max(-1.0, f64::min(1.0, x)))
}

/// Returns the directed half-edge from `u` to `v`, if `v` is a neighbor of `u`.
#[inline]
pub(super) fn half_edge_between(mesh: &MeshGraph, u: u32, v: u32) -> Option<u32> {
    let (lo, hi) = (mesh.cell_neighbor_offsets[u as usize], mesh.cell_neighbor_offsets[u as usize + 1]);
    (lo..hi).find(|&he| mesh.cell_neighbor_ids[he as usize] == v)
}

/// One leg search under way: what it reads, and the best end it has found.
pub(super) struct LegSearch<'s, 'a> {
    pub state: &'a WorldState,
    pub world: &'s mut PlanWorld<'a>,
    pub legs: &'s mut PlanLegs,
    pub corridor: &'s mut PlanCorridor<'a>,
    pub q: &'s LegQuery<'s>,
    /// The search's stamp.
    pub gen: u32,
    /// The one goal's lon/lat, when there is one goal.
    pub single_goal: Option<(f64, f64)>,
    pub cos_lat: f64,
    /// Metres per degree of the estimate (a share of the true scale, so it never overestimates).
    pub heur_scale: f64,
    /// Active stamp for `heur_stamp` / `heur_of`.
    pub heur_gen: u32,
    /// Whether on-demand backward cell-Dijkstra lower bounds are active.
    pub bwd_active: bool,
    /// Admissible lower bound for any cell not yet settled by backward cell-Dijkstra.
    pub bwd_floor: f64,
    pub leg_starts: u32,
    /// The cells along the track out of the start before each seeded junction step, by that step's half-edge.
    pub seed_prefix: FxHashMap<u32, Vec<u32>>,
    /// The cells on to the goal from each junction on the track into it, and the extra cost of ending there.
    pub junction_goal: FxHashMap<u32, (Vec<u32>, f64)>,
    pub best_cost: f64,
    pub best_end: Option<u32>,
    pub best_suffix: Option<Vec<u32>>,
    pub refused: u32,
    /// The cells the search starts on (read by the reach check).
    pub start_cells: Vec<u32>,
}


/// Advances per-search generation stamps, zeroing scratch arrays only on `u32` wrap-around.
fn advance_search_stamps(legs: &mut PlanLegs) -> (u32, u32) {
    legs.gen = legs.gen.wrapping_add(1);
    if legs.gen == u32::MAX {
        let sc = &mut legs.scratch;
        for s in &mut sc.he_state {
            s.stamp = 0;
        }
        sc.cell_stamps.fill(Default::default());
        for stamps in [
            &mut sc.heur_stamp,
            &mut sc.flood_stamp,
            &mut sc.bwd_flood_stamp,
            &mut sc.start_cell_stamp,
            &mut sc.bwd_dist_stamp,
            &mut sc.bwd_settled_stamp,
            &mut sc.frontier_stamp,
        ] {
            stamps.fill(0);
        }
        legs.gen = 1;
    }
    legs.heur_gen = legs.heur_gen.wrapping_add(1);
    if legs.heur_gen == u32::MAX || legs.heur_gen == 0 {
        legs.scratch.heur_stamp.fill(0);
        legs.heur_gen = 1;
    }
    (legs.gen, legs.heur_gen)
}

impl<'s, 'a> LegSearch<'s, 'a> {
    fn new(world: &'s mut PlanWorld<'a>, legs: &'s mut PlanLegs, corridor: &'s mut PlanCorridor<'a>, q: &'s LegQuery<'s>, km_per_deg: f64) -> Self {
        let state = world.state;
        let mesh = &state.mesh;
        let (gen, heur_gen) = advance_search_stamps(legs);
        for &(goal, extra) in q.goals {
            legs.scratch.cell_stamps[goal as usize].goal = gen;
            legs.scratch.goal_extra[goal as usize] = extra;
        }
        legs.touch(q.from);
        for &(goal, _) in q.goals {
            legs.touch(goal);
        }
        legs.scratch.heap.reset(mesh.cell_neighbor_ids.len());
        let single_goal = match q.goals {
            &[(goal, _)] => Some((mesh.cell_lon[goal as usize] as f64, mesh.cell_lat[goal as usize] as f64)),
            _ => None,
        };
        LegSearch {
            state,
            world,
            legs,
            corridor,
            q,
            gen,
            single_goal,
            cos_lat: f64::cos(mesh.cell_lat[q.from as usize] as f64 * DEG_TO_RAD),
            heur_scale: km_per_deg * 1000.0 * 1.15,
            heur_gen,
            bwd_active: false,
            bwd_floor: 0.0,
            leg_starts: 0,
            seed_prefix: FxHashMap::default(),
            junction_goal: FxHashMap::default(),
            best_cost: f64::INFINITY,
            best_end: None,
            best_suffix: None,
            refused: 0,
            start_cells: Vec::new(),
        }
    }

    /// Settles half-edges cheapest first until the best end can no longer be beaten (or the cap is
    /// reached): how many were settled, and the nearest estimate to the goals reached.
    fn run(&mut self) -> (u64, f64) {
        let (mut settled, mut closest) = (0u64, f64::INFINITY);
        let has_junction_goals = !self.junction_goal.is_empty();
        while let Some((he, top_key)) = self.legs.scratch.heap.pop() {
            let h = he as usize;
            let g = self.legs.scratch.he_state[h].g;
            let v = self.state.mesh.cell_neighbor_ids[h];
            let hv = self.legs.scratch.heur_of[v as usize];
            if top_key - hv > g + 1e-6 {
                continue;
            }
            if top_key >= self.best_cost {
                break;
            }
            settled += 1;
            if settled > MAX_STATES {
                break;
            }
            let u = self.world.he_metrics.origin[h];
            closest = closest.min(hv);
            let cs = self.legs.scratch.cell_stamps[v as usize];
            if cs.goal == self.gen {
                self.arrive_at_goal(he, g, u, v);
            } else if !(has_junction_goals && cs.junction == self.gen && self.arrive_at_junction(he, g, u, v))
                && self.world.rail_graph.rail_ring_dist[v as usize] != 0
            {
                self.expand(he, g, u, v);
            }
            if settled == REACH_CHECK_AT && self.best_end.is_none() && !self.an_end_is_reachable() {
                break;
            }
            if settled == BWD_POTENTIAL_AT && self.best_end.is_none() && !self.compute_backward_potential() {
                break;
            }
        }
        (settled, closest)
    }

    /// Squared distance from `c` to `q.from` for greedy backward flood ordering.
    #[inline]
    pub(super) fn dist_sq_to_from(&self, c: u32) -> f64 {
        let mesh = &self.state.mesh;
        let (cu, fu) = (c as usize, self.q.from as usize);
        let dx = (mesh.cell_lon[cu] as f64 - mesh.cell_lon[fu] as f64) * self.cos_lat;
        let dy = mesh.cell_lat[cu] as f64 - mesh.cell_lat[fu] as f64;
        dx * dx + dy * dy
    }

    /// The cosine of the turn at `at` from `from` onto the way to the cell after the goal, if there is one.
    pub(super) fn onward_cos(&self, from: u32, at: u32) -> Option<f64> {
        let after = self.q.after.filter(|&a| a != at)?;
        Some(dot(self.world.dir_of(from, at), self.world.dir_of(at, after)))
    }

    /// Whether arriving at junction `v` from `u` is allowed by turn and onward-heading rules.
    pub(super) fn can_arrive_at_junction(&self, u: u32, v: u32) -> bool {
        let Some((suffix, _)) = self.junction_goal.get(&v) else { return false };
        let cos = dot(self.world.dir_of(u, v), self.world.dir_of(v, suffix[0]));
        if cos < *COS_MAX_STATION {
            return false;
        }
        let last_from = if suffix.len() >= 2 { suffix[suffix.len() - 2] } else { v };
        let goal = suffix[suffix.len() - 1];
        !self.onward_cos(last_from, goal).is_some_and(|c| c < 0.0)
    }

    /// Notes an end at cost `cost` by half-edge `he` if it beats the best so far.
    fn offer_end(&mut self, cost: f64, he: u32, suffix_of: Option<u32>) {
        if cost < self.best_cost {
            self.best_cost = cost;
            self.best_end = Some(he);
            self.best_suffix = suffix_of.map(|j| self.junction_goal[&j].0.clone());
        }
    }

    /// How well goal `v`'s station takes the track from its neighbour `u` (see `admit`), or None
    /// where it refuses it or the line would double back. It does not depend on the way to `u`.
    pub(super) fn arrival(&self, u: u32, v: u32) -> Option<f64> {
        let ok = self.world.admit(&self.world.rail_graph, v, u);
        (ok != REFUSED && !self.onward_cos(u, v).is_some_and(|c| c < 0.0)).then_some(ok)
    }

    /// Whether every goal refuses the track from each of its neighbours: no path ends at a goal then.
    fn every_arrival_refused(&self) -> bool {
        let mesh = &self.state.mesh;
        self.q.goals.iter().all(|&(goal, _)| {
            let (lo, hi) = (mesh.cell_neighbor_offsets[goal as usize], mesh.cell_neighbor_offsets[goal as usize + 1]);
            (lo..hi).all(|he| self.arrival(mesh.cell_neighbor_ids[he as usize], goal).is_none())
        })
    }

    /// Arriving at goal `v` from `u`: an end, unless the station refuses the track or the line would double back.
    fn arrive_at_goal(&mut self, he: u32, g: f64, u: u32, v: u32) {
        let Some(ok) = self.arrival(u, v) else {
            self.refused += 1;
            return;
        };
        let onward = self.onward_cos(u, v);
        let mut extra = self.legs.scratch.goal_extra[v as usize] + (if ok < *COS_MAX_STATION { 30_000.0 } else { 0.0 });
        if let Some(c) = onward {
            let turn = clamp_acos(c);
            extra += turn * turn * 20_000.0;
        }
        self.offer_end(g + extra, he, None);
    }

    /// Arriving at junction `v` from `u`: an end that runs on along the track to a goal, if the
    /// junction is one and the turns allow. Whether `v` was a junction.
    fn arrive_at_junction(&mut self, he: u32, g: f64, u: u32, v: u32) -> bool {
        let Some((suffix, j_extra)) = self.junction_goal.get(&v) else { return false };
        let j_extra = *j_extra;
        let cos = dot(self.world.dir_of(u, v), self.world.dir_of(v, suffix[0]));
        let last_from = if suffix.len() >= 2 { suffix[suffix.len() - 2] } else { v };
        let goal = suffix[suffix.len() - 1];
        let ok = cos >= *COS_MAX_STATION;
        let onward = if ok { self.onward_cos(last_from, goal) } else { None };
        if !ok || onward.is_some_and(|c| c < 0.0) {
            self.refused += 1;
            return true;
        }
        let turn = clamp_acos(cos);
        let mut extra = j_extra + turn * turn * TURN_COST_PER_RAD2 * self.world.cell_meters(u, v);
        if let Some(c) = onward {
            let t2 = clamp_acos(c);
            extra += t2 * t2 * 20_000.0;
        }
        self.offer_end(g + extra, he, Some(v));
        true
    }

    /// The leg's cells from the start to the best end, or None when it would visit a cell twice.
    fn trace(&mut self, end: u32) -> Option<Vec<u32>> {
        let state = self.state;
        let ids = &state.mesh.cell_neighbor_ids;
        let mut out: Vec<u32> = Vec::with_capacity(64);
        let (mut first, mut he) = (end, end as i64);
        while he >= 0 {
            out.push(ids[he as usize]);
            first = he as u32;
            he = self.legs.scratch.he_state[he as usize].prev as i64;
        }
        match self.seed_prefix.get(&first) {
            Some(prefix) => out.extend(prefix.iter().rev()),
            None => out.push(self.q.from),
        }
        out.reverse();
        if let Some(suffix) = self.best_suffix.take() {
            out.extend_from_slice(&suffix);
        }
        // A leg visits no cell twice.
        let legs = &mut *self.legs;
        legs.distinct_gen = legs.distinct_gen.wrapping_add(1);
        if legs.distinct_gen == 0 {
            legs.scratch.distinct_stamp.fill(0);
            legs.distinct_gen = 1;
        }
        let stamp = &mut legs.scratch.distinct_stamp;
        for &c in &out {
            if stamp[c as usize] == legs.distinct_gen {
                return None;
            }
            stamp[c as usize] = legs.distinct_gen;
        }
        Some(out)
    }
}

impl<'a> Plan<'a> {
    /// The cheapest leg within the rules, searched anew (`legs.leg_stats` says why when there is none).
    /// Also returns whether any junction start or junction goal was available for this search.
    pub fn search_leg_anew(&mut self, q: &LegQuery<'_>) -> (Option<Vec<u32>>, bool) {
        let Plan { world, legs, corridor, calls, .. } = self;
        let mut search = LegSearch::new(world, legs, corridor, q, calls.km_per_deg);
        search.seed();
        let used_junctions = !search.seed_prefix.is_empty() || !search.junction_goal.is_empty();
        // Ending only at a goal, the search cannot succeed where each goal refuses every way in.
        if search.junction_goal.is_empty() && search.every_arrival_refused() {
            search.legs.leg_stats = "every way into the goal refused".to_string();
            return (None, used_junctions);
        }
        let (settled, closest) = search.run();
        if let Some(end) = search.best_end {
            return (search.trace(end), used_junctions);
        }
        search.legs.leg_stats = format!(
            "settled {settled}{}, starts {}, arrivals refused {}, closest {} km",
            if settled > MAX_STATES { " (cap)" } else { "" },
            search.leg_starts,
            search.refused,
            (closest / 750.0).round() as i64,
        );
        (None, used_junctions)
    }
}
