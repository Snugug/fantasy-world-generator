//! One leg searched anew: an A* over half-edges from the leg's start (or a junction on the track
//! out of it) to its goals (or a junction on the track into them).

use rustc_hash::FxHashMap;

use crate::core::WorldState;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_corridor::PlanCorridor;
use crate::gen::rail::plan_legs::{LegQuery, PlanLegs, PARALLEL_COST, TURN_COST_PER_RAD2};
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, DEG_TO_RAD, RAILWAY_ENGINEERING_RULES};
use crate::gen::rail::search_types::REFUSED;
use crate::math::dot;

/// `acos`, its argument clamped to [-1, 1].
#[inline]
pub(super) fn clamp_acos(x: f64) -> f64 {
    f64::acos(f64::max(-1.0, f64::min(1.0, x)))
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
    pub goal_cells: Vec<u32>,
    /// The one goal's lon/lat, when there is one goal.
    pub single_goal: Option<(f64, f64)>,
    pub cos_lat: f64,
    /// Metres per degree of the estimate (a share of the true scale, so it never overestimates).
    pub heur_scale: f64,
    pub leg_starts: u32,
    /// The cells along the track out of the start before each seeded junction step, by that step's half-edge.
    pub seed_prefix: FxHashMap<u32, Vec<u32>>,
    /// The cells on to the goal from each junction on the track into it, and the extra cost of ending there.
    pub junction_goal: FxHashMap<u32, (Vec<u32>, f64)>,
    best_cost: f64,
    best_end: Option<u32>,
    best_suffix: Option<Vec<u32>>,
    refused: u32,
}

/// Where the search stands on popping a half-edge: from `u` into `v` at cost `g`.
#[derive(Clone, Copy)]
struct At {
    he: u32,
    g: f64,
    u: u32,
    v: u32,
    inward: [f64; 2],
    limit: f64,
    turn_at: i64,
}

impl<'s, 'a> LegSearch<'s, 'a> {
    fn new(world: &'s mut PlanWorld<'a>, legs: &'s mut PlanLegs, corridor: &'s mut PlanCorridor<'a>, q: &'s LegQuery<'s>, km_per_deg: f64) -> Self {
        let state = world.state;
        let mesh = &state.mesh;
        legs.gen = legs.gen.wrapping_add(1);
        if legs.gen == u32::MAX {
            let sc = &mut legs.scratch;
            for stamps in [&mut sc.stamp, &mut sc.touch_stamp, &mut sc.heur_stamp, &mut sc.goal_stamp, &mut sc.junction_stamp, &mut sc.end_zone_stamp] {
                stamps.fill(0);
            }
            legs.gen = 1;
        }
        let gen = legs.gen;
        for (&goal, &extra) in q.goals.iter() {
            legs.scratch.goal_stamp[goal as usize] = gen;
            legs.scratch.goal_extra[goal as usize] = extra;
        }
        legs.touch(q.from);
        for &goal in q.goals.keys() {
            legs.touch(goal);
        }
        legs.scratch.heap.reset(mesh.cell_neighbor_ids.len());
        let goal_cells: Vec<u32> = q.goals.keys().copied().collect();
        let single_goal = (goal_cells.len() == 1).then(|| (mesh.cell_lon[goal_cells[0] as usize] as f64, mesh.cell_lat[goal_cells[0] as usize] as f64));
        LegSearch {
            state,
            world,
            legs,
            corridor,
            q,
            gen,
            goal_cells,
            single_goal,
            cos_lat: f64::cos(mesh.cell_lat[q.from as usize] as f64 * DEG_TO_RAD),
            heur_scale: km_per_deg * 1000.0 * 0.75,
            leg_starts: 0,
            seed_prefix: FxHashMap::default(),
            junction_goal: FxHashMap::default(),
            best_cost: f64::INFINITY,
            best_end: None,
            best_suffix: None,
            refused: 0,
        }
    }

    /// Settles half-edges cheapest first until the best end can no longer be beaten (or the cap is
    /// reached): how many were settled, and the nearest estimate to the goals reached.
    fn run(&mut self) -> (u64, f64) {
        let max_states = self.q.max_states.unwrap_or(120_000.0);
        let (mut settled, mut closest) = (0u64, f64::INFINITY);
        let has_junction_goals = !self.junction_goal.is_empty();
        while let Some((he, top_key)) = self.legs.scratch.heap.pop() {
            let h = he as usize;
            let g = self.legs.scratch.g[h];
            let v = self.state.mesh.cell_neighbor_ids[h];
            let hv = self.heur(v);
            if top_key - hv > g + 1e-6 {
                continue;
            }
            if g >= self.best_cost {
                break;
            }
            settled += 1;
            if settled as f64 > max_states {
                break;
            }
            let u = self.world.he_metrics.origin[h];
            closest = closest.min(hv);
            if self.legs.scratch.goal_stamp[v as usize] == self.gen {
                self.arrive_at_goal(he, g, u, v);
            } else if !(has_junction_goals && self.legs.scratch.junction_stamp[v as usize] == self.gen && self.arrive_at_junction(he, g, u, v))
                && self.world.rail_graph.rail_ring_dist[v as usize] != 0
            {
                self.expand(he, g, u, v);
            }
        }
        (settled, closest)
    }

    /// The cosine of the turn at `at` from `from` onto the way to the cell after the goal, if there is one.
    fn onward_cos(&self, from: u32, at: u32) -> Option<f64> {
        let after = self.q.after;
        (after >= 0 && after as u32 != at).then(|| dot(self.world.dir_of(from, at), self.world.dir_of(at, after as u32)))
    }

    /// Notes an end at cost `cost` by half-edge `he` if it beats the best so far.
    fn offer_end(&mut self, cost: f64, he: u32, suffix_of: Option<u32>) {
        if cost < self.best_cost {
            self.best_cost = cost;
            self.best_end = Some(he);
            self.best_suffix = suffix_of.map(|j| self.junction_goal[&j].0.clone());
        }
    }

    /// Arriving at goal `v` from `u`: an end, unless the station refuses the track or the line would double back.
    fn arrive_at_goal(&mut self, he: u32, g: f64, u: u32, v: u32) {
        let mut ok = self.world.admit(&self.world.rail_graph, v, u);
        let onward = self.onward_cos(u, v);
        if ok != REFUSED && onward.is_some_and(|c| c < 0.0) {
            ok = REFUSED;
        }
        if ok == REFUSED {
            self.refused += 1;
            return;
        }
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

    /// Reaches on from half-edge `he` (from `u` into `v` at cost `g`) to each neighbour of `v`, or
    /// across water to the cells beyond a wet neighbour.
    fn expand(&mut self, he: u32, g: f64, u: u32, v: u32) {
        let state = self.state;
        let mesh = &state.mesh;
        let h = he as usize;
        if self.legs.scratch.he_dir_x[h].is_nan() {
            self.fill_he_dir(he, u, v);
        }
        let at_settlement = self.legs.settlement_cell_flag[v as usize] == 1;
        let s0 = mesh.cell_neighbor_offsets[v as usize];
        let at = At {
            he,
            g,
            u,
            v,
            inward: [self.legs.scratch.he_dir_x[h], self.legs.scratch.he_dir_y[h]],
            limit: if at_settlement { *COS_MAX_STATION } else { *COS_MAX_RUNNING },
            turn_at: self.legs.scratch.turn_base[h] as i64 - s0 as i64,
        };
        for he2 in s0..mesh.cell_neighbor_offsets[v as usize + 1] {
            let w = mesh.cell_neighbor_ids[he2 as usize];
            self.legs.touch(w);
            if w != u && self.legs.scratch.dry_flag[w as usize] != 1 && !at_settlement {
                self.bridge_over(&at, he2, w);
            } else if w != u && self.cell_ok(w) {
                self.step_to(&at, he2, w);
            }
        }
    }

    /// Notes half-edge `he` (from `u` to `v`) reached at cost `g` by way of `prev`, if that is cheaper.
    pub(super) fn reach(&mut self, he: u32, g: f64, prev: i32, w: u32) -> bool {
        let sc = &mut self.legs.scratch;
        let h = he as usize;
        if sc.stamp[h] == self.gen && sc.g[h] <= g {
            return false;
        }
        sc.stamp[h] = self.gen;
        sc.g[h] = g;
        sc.prev[h] = prev;
        let hw = self.heur(w);
        self.legs.scratch.heap.push_min(he, g + hw);
        true
    }

    /// A step from `at.v` onto dry neighbour `w` by half-edge `he2`.
    fn step_to(&mut self, at: &At, he2: u32, w: u32) {
        let h2 = he2 as usize;
        let gen = self.gen;
        let rail = &self.world.rail_graph;
        let ring_w = rail.rail_ring_dist[w as usize];
        let sc = &self.legs.scratch;
        if ring_w == 0 && sc.goal_stamp[w as usize] != gen && sc.junction_stamp[w as usize] != gen {
            return;
        }
        if ring_w == 1 && rail.station_ring[w as usize] != 1 && sc.end_zone_stamp[w as usize] != gen {
            return;
        }
        if self.legs.scratch.he_dir_x[h2].is_nan() {
            self.fill_he_dir(he2, at.v, w);
        }
        let cos = dot(at.inward, [self.legs.scratch.he_dir_x[h2], self.legs.scratch.he_dir_y[h2]]);
        if cos < at.limit {
            return;
        }
        let mut c = self.corridor.plain_step_cost(self.world, he2, w);
        if !c.is_finite() || self.world.rail_graph.would_cross_existing(he2, at.v, w) {
            return;
        }
        let ti = (at.turn_at + he2 as i64) as usize;
        let sc = &mut self.legs.scratch;
        if sc.turn_of[ti].is_nan() {
            sc.turn_of[ti] = clamp_acos(cos);
        }
        let turn = sc.turn_of[ti];
        c += turn * turn * TURN_COST_PER_RAD2 * self.world.he_metrics.dist_meters[h2] as f64;
        let rail = &self.world.rail_graph;
        if ring_w <= 2 && rail.station_ring[w as usize] != 1 && sc.goal_stamp[w as usize] != gen {
            c *= PARALLEL_COST;
        }
        self.reach(he2, at.g + c, at.he as i32, w);
    }

    /// A bridge from `at.v` across wet neighbour `w` (by half-edge `he2`) to each dry cell beyond it.
    fn bridge_over(&mut self, at: &At, he2: u32, w: u32) {
        let state = self.state;
        let (mesh, elev) = (&state.mesh, &state.cells.elevation_meters);
        let (u, v, gen) = (at.u, at.v, self.gen);
        for hwx in mesh.cell_neighbor_offsets[w as usize]..mesh.cell_neighbor_offsets[w as usize + 1] {
            let x = mesh.cell_neighbor_ids[hwx as usize];
            self.legs.touch(x);
            let sc = &self.legs.scratch;
            if x == v || x == u || !self.cell_ok(x) || sc.dry_flag[x as usize] != 1 {
                continue;
            }
            if self.world.rail_graph.has_node(x) && sc.goal_stamp[x as usize] != gen && sc.junction_stamp[x as usize] != gen {
                continue;
            }
            let cos_b = dot(at.inward, self.world.dir_of(v, x));
            if cos_b < at.limit {
                continue;
            }
            let Some(span) = self.corridor.bridge_span(self.world, v, x) else { continue };
            if self.world.rail_graph.would_cross_existing(he2, v, w) || self.world.rail_graph.would_cross_existing(hwx, w, x) {
                continue;
            }
            let turn = clamp_acos(cos_b);
            let r = &RAILWAY_ENGINEERING_RULES;
            let ng = at.g
                + span.meters * r.bridge_cost_factor
                + (elev[x as usize] as f64 - elev[v as usize] as f64).abs() * r.climb_cost_meters_per_meter
                + turn * turn * TURN_COST_PER_RAD2 * span.meters;
            let sc = &mut self.legs.scratch;
            let hx = hwx as usize;
            if sc.stamp[hx] == gen && sc.g[hx] <= ng {
                continue;
            }
            let h2 = he2 as usize;
            if sc.stamp[h2] != gen || sc.g[h2] > at.g {
                sc.stamp[h2] = gen;
                sc.g[h2] = at.g;
                sc.prev[h2] = at.he as i32;
            }
            self.reach(hwx, ng, he2 as i32, x);
        }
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
            he = self.legs.scratch.prev[he as usize] as i64;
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
    pub fn search_leg_anew(&mut self, q: &LegQuery<'_>) -> Option<Vec<u32>> {
        let Plan { world, legs, corridor, calls, .. } = self;
        let mut search = LegSearch::new(world, legs, corridor, q, calls.km_per_deg);
        search.seed();
        let (settled, closest) = search.run();
        if let Some(end) = search.best_end {
            return search.trace(end);
        }
        let max_states = q.max_states.unwrap_or(120_000.0);
        search.legs.leg_stats = format!(
            "settled {settled}{}, starts {}, arrivals refused {}, closest {} km",
            if settled as f64 > max_states { " (cap)" } else { "" },
            search.leg_starts,
            search.refused,
            crate::num_str((closest / 750.0).round()),
        );
        None
    }
}
