//! How a leg search reaches on from a settled half-edge: a step onto each dry neighbour, or a
//! bridge across a wet one to the cells beyond.

use crate::gen::rail::plan_leg_search::{clamp_acos, LegSearch};
use crate::gen::rail::plan_legs::{PARALLEL_COST, TURN_COST_PER_RAD2};
use crate::gen::rail::plan_memo_keys::HeState;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, RAILWAY_ENGINEERING_RULES};
use crate::math::dot;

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

impl LegSearch<'_, '_> {
    /// Reaches on from half-edge `he` (from `u` into `v` at cost `g`) to each neighbour of `v`, or
    /// across water to the cells beyond a wet neighbour.
    pub(super) fn expand(&mut self, he: u32, g: f64, u: u32, v: u32) {
        let state = self.state;
        let mesh = &state.mesh;
        let h = he as usize;
        if self.legs.scratch.he_dir[h][0].is_nan() {
            self.fill_he_dir(he, u, v);
        }
        let at_settlement = self.legs.settlement_cell_flag[v as usize] == 1;
        let s0 = mesh.cell_neighbor_offsets[v as usize];
        let at = At {
            he,
            g,
            u,
            v,
            inward: self.legs.scratch.he_dir[h],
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
    #[inline]
    pub(super) fn reach(&mut self, he: u32, g: f64, prev: i32, w: u32) -> bool {
        if g >= self.best_cost {
            return false;
        }
        let hw = self.heur(w);
        if g + hw >= self.best_cost {
            return false;
        }
        let sc = &mut self.legs.scratch;
        let st = &mut sc.he_state[he as usize];
        if st.stamp == self.gen && st.g <= g {
            return false;
        }
        *st = HeState { g, stamp: self.gen, prev };
        self.legs.scratch.heap.push_min(he, g + hw);
        true
    }

    /// A step from `at.v` onto dry neighbour `w` by half-edge `he2`.
    #[inline]
    fn step_to(&mut self, at: &At, he2: u32, w: u32) {
        let h2 = he2 as usize;
        let wu = w as usize;
        let gen = self.gen;
        let rail = &self.world.rail_graph;
        let ring_w = rail.rail_ring_dist[wu];
        let cs = self.legs.scratch.cell_stamps[wu];
        if ring_w == 0 && cs.goal != gen && cs.junction != gen {
            return;
        }
        if ring_w == 1 && rail.station_ring[wu] != 1 && cs.end_zone != gen {
            return;
        }
        if self.legs.scratch.he_dir[h2][0].is_nan() {
            self.fill_he_dir(he2, at.v, w);
        }
        let cos = dot(at.inward, self.legs.scratch.he_dir[h2]);
        if cos < at.limit {
            return;
        }
        let mut c = self.corridor.plain_step_costs[h2];
        if c.is_nan() {
            c = self.corridor.plain_step_cost(self.world, he2, w);
        }
        if !c.is_finite() {
            return;
        }
        let st_h2 = self.legs.scratch.he_state[h2];
        let already_reached = st_h2.stamp == gen;
        if already_reached {
            if at.g + c >= st_h2.g {
                return;
            }
        } else if self.world.rail_graph.would_cross_existing(he2, at.v, w) {
            return;
        }
        let ti = (at.turn_at + he2 as i64) as usize;
        let tc = self.legs.scratch.turn_cost_of[ti];
        let turn_cost = if tc.is_nan() {
            let turn = clamp_acos(cos);
            let computed = turn * turn * TURN_COST_PER_RAD2 * self.world.he_metrics.dist_meters[h2] as f64;
            self.legs.scratch.turn_cost_of[ti] = computed;
            computed
        } else {
            tc
        };
        c += turn_cost;
        if ring_w <= 2 && self.world.rail_graph.station_ring[wu] != 1 && cs.goal != gen {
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
            let xu = x as usize;
            let cs = self.legs.scratch.cell_stamps[xu];
            if x == v || x == u || !self.cell_ok(x) || self.legs.scratch.dry_flag[xu] != 1 {
                continue;
            }
            if self.world.rail_graph.has_node(x) && cs.goal != gen && cs.junction != gen {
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
                + (elev[xu] as f64 - elev[v as usize] as f64).abs() * r.climb_cost_meters_per_meter
                + turn * turn * TURN_COST_PER_RAD2 * span.meters;
            let hx = hwx as usize;
            let st_x = self.legs.scratch.he_state[hx];
            if st_x.stamp == gen && st_x.g <= ng {
                continue;
            }
            let h2 = he2 as usize;
            let st_2 = &mut self.legs.scratch.he_state[h2];
            if st_2.stamp != gen || st_2.g > at.g {
                *st_2 = HeState { g: at.g, stamp: gen, prev: at.he as i32 };
            }
            self.reach(hwx, ng, he2 as i32, x);
        }
    }
}
