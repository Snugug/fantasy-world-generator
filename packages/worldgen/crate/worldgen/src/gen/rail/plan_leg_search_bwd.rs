//! On-demand backward cell-level Dijkstra heuristic triggered when a leg search grows large
//! (`BWD_POTENTIAL_AT` settled states). Computes exact lower-bound remaining terrain, crossing,
//! and parallel costs from the open frontier to all goals/junction-goals, re-keys the open heap,
//! and aborts immediately when no goal is reachable from any frontier state.

use crate::gen::rail::plan_leg_search::{half_edge_between, LegSearch};
use crate::gen::rail::plan_legs::PARALLEL_COST;
use crate::gen::rail::rules::RAILWAY_ENGINEERING_RULES;

impl LegSearch<'_, '_> {
    /// Whether `u` can precede a dry step or bridge in the backward cell-level search.
    #[inline]
    fn can_precede_bwd(&self, u: u32) -> bool {
        let uu = u as usize;
        self.legs.scratch.frontier_stamp[uu] == self.gen
            || (self.legs.scratch.dry_flag[uu] == 1 && self.cell_ok(u) && !self.world.rail_graph.has_node(u))
    }

    /// Computes a cell-level `plain_step_cost` on demand (cached in `corridor.plain_step_costs`).
    #[inline]
    fn bwd_step_cost(&mut self, he: u32, target: u32) -> f64 {
        let c = self.corridor.plain_step_costs[he as usize];
        if c.is_nan() {
            self.corridor.plain_step_cost(self.world, he, target)
        } else {
            c
        }
    }

    /// Lower-bound cost of bridging from dry cell `u` to dry cell `w` (omitting turn cost).
    #[inline]
    fn bwd_bridge_cost(&mut self, u: u32, w: u32) -> Option<f64> {
        let span = self.corridor.bridge_span(self.world, u, w)?;
        let elev = &self.state.cells.elevation_meters;
        let r = &RAILWAY_ENGINEERING_RULES;
        Some(span.meters * r.bridge_cost_factor + (elev[w as usize] as f64 - elev[u as usize] as f64).abs() * r.climb_cost_meters_per_meter)
    }

    /// Relaxes backward distance to cell `c` if `nd` improves it.
    #[inline]
    fn bwd_relax(&mut self, c: u32, nd: f64) {
        let cu = c as usize;
        let sc = &mut self.legs.scratch;
        if sc.bwd_settled_stamp[cu] == self.gen {
            return;
        }
        if sc.bwd_dist_stamp[cu] != self.gen || nd < sc.bwd_dist[cu] {
            sc.bwd_dist_stamp[cu] = self.gen;
            sc.bwd_dist[cu] = nd;
            sc.bwd_flood_heap.push(c, nd);
        }
    }

    /// Computes exact backward cell-level terrain lower bounds for the active forward frontier
    /// and re-keys the forward open heap. Returns `false` if no goal is reachable from any
    /// frontier cell (so the caller can terminate immediately).
    pub(super) fn compute_backward_potential(&mut self) -> bool {
        let gen = self.gen;
        let mesh = &self.state.mesh;
        let mut unreached_frontier = self.collect_open_frontier(mesh, gen);
        if unreached_frontier == 0 {
            return false;
        }
        self.legs.scratch.bwd_flood_heap.clear();
        self.seed_bwd_potential_ends(&mut unreached_frontier);
        const MAX_BWD_POPS: u32 = 6_000;
        let mut reached_any = self.legs.scratch.frontier_buf.len() > unreached_frontier;
        let mut last_pop = 0.0f64;
        let mut heap_emptied = false;
        let mut pops = 0u32;

        while unreached_frontier > 0 && pops < MAX_BWD_POPS {
            let Some((w, d)) = self.legs.scratch.bwd_flood_heap.pop() else {
                heap_emptied = true;
                break;
            };
            let wu = w as usize;
            if self.legs.scratch.bwd_settled_stamp[wu] == gen {
                continue;
            }
            self.legs.scratch.bwd_settled_stamp[wu] = gen;
            self.legs.scratch.bwd_dist[wu] = d;
            last_pop = d;
            pops += 1;
            if self.legs.scratch.frontier_stamp[wu] == gen {
                reached_any = true;
                break;
            }
            self.expand_bwd_predecessors(w, d);
        }
        if !reached_any && heap_emptied {
            return false;
        }
        self.bwd_active = true;
        self.bwd_floor = if heap_emptied { f64::INFINITY } else { last_pop };
        self.bump_heur_gen();
        self.rekey_open_heap();
        true
    }

    /// Marks every destination cell currently in the forward open heap in `frontier_buf`.
    fn collect_open_frontier(&mut self, mesh: &crate::core::MeshGraph, gen: u32) -> usize {
        let sc = &mut self.legs.scratch;
        sc.frontier_buf.clear();
        for &he in sc.heap.ids() {
            let v = mesh.cell_neighbor_ids[he as usize];
            if sc.frontier_stamp[v as usize] != gen {
                sc.frontier_stamp[v as usize] = gen;
                sc.frontier_buf.push(v);
            }
        }
        sc.frontier_buf.len()
    }

    /// Seeds backward cell-Dijkstra with all goal cells, junction-goal cells, and their valid predecessors.
    fn seed_bwd_potential_ends(&mut self, unreached_frontier: &mut usize) {
        let gen = self.gen;
        for &(g, extra) in self.q.goals {
            self.legs.touch(g);
            let gu = g as usize;
            if self.legs.scratch.bwd_settled_stamp[gu] != gen {
                self.legs.scratch.bwd_settled_stamp[gu] = gen;
                self.legs.scratch.bwd_dist_stamp[gu] = gen;
                self.legs.scratch.bwd_dist[gu] = 0.0;
                if self.legs.scratch.frontier_stamp[gu] == gen {
                    *unreached_frontier -= 1;
                }
            }
            self.seed_bwd_predecessors_of_goal(g, extra.max(0.0));
        }
        let jkeys: Vec<(u32, f64)> = self.junction_goal.iter().map(|(&j, &(_, ex))| (j, ex.max(0.0))).collect();
        for (j, j_extra) in jkeys {
            self.legs.touch(j);
            let ju = j as usize;
            if self.legs.scratch.bwd_settled_stamp[ju] != gen {
                self.legs.scratch.bwd_settled_stamp[ju] = gen;
                self.legs.scratch.bwd_dist_stamp[ju] = gen;
                self.legs.scratch.bwd_dist[ju] = 0.0;
                if self.legs.scratch.frontier_stamp[ju] == gen {
                    *unreached_frontier -= 1;
                }
            }
            self.seed_bwd_predecessors_of_junction(j, j_extra);
        }
    }

    fn seed_bwd_predecessors_of_goal(&mut self, g: u32, extra: f64) {
        let mesh = &self.state.mesh;
        for h in mesh.cell_neighbor_offsets[g as usize]..mesh.cell_neighbor_offsets[g as usize + 1] {
            let nb = mesh.cell_neighbor_ids[h as usize];
            self.legs.touch(nb);
            if self.arrival(nb, g).is_none() {
                continue;
            }
            if self.legs.scratch.dry_flag[nb as usize] == 1 {
                if self.can_precede_bwd(nb) {
                    if let Some(he) = half_edge_between(mesh, nb, g) {
                        let c = self.bwd_step_cost(he, g);
                        if c.is_finite() && !self.world.rail_graph.would_cross_existing(he, nb, g) {
                            self.bwd_relax(nb, extra + c);
                        }
                    }
                }
            } else if half_edge_between(mesh, nb, g).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, nb, g)) {
                self.relax_bwd_bridges_into(nb, g, extra);
            }
        }
    }

    fn seed_bwd_predecessors_of_junction(&mut self, j: u32, j_extra: f64) {
        let mesh = &self.state.mesh;
        let step_ok = self.may_step_into(j);
        let bridge_ok = self.legs.scratch.dry_flag[j as usize] == 1 && self.cell_ok(j);
        if !step_ok && !bridge_ok {
            return;
        }
        let rail = &self.world.rail_graph;
        let ju = j as usize;
        let par = if rail.rail_ring_dist[ju] <= 2 && rail.station_ring[ju] != 1 { PARALLEL_COST } else { 1.0 };
        for h in mesh.cell_neighbor_offsets[ju]..mesh.cell_neighbor_offsets[ju + 1] {
            let nb = mesh.cell_neighbor_ids[h as usize];
            self.legs.touch(nb);
            if !self.can_arrive_at_junction(nb, j) {
                continue;
            }
            if step_ok && self.legs.scratch.dry_flag[nb as usize] == 1 {
                if self.can_precede_bwd(nb) {
                    if let Some(he) = half_edge_between(mesh, nb, j) {
                        let c = self.bwd_step_cost(he, j);
                        if c.is_finite() && !self.world.rail_graph.would_cross_existing(he, nb, j) {
                            self.bwd_relax(nb, j_extra + c * par);
                        }
                    }
                }
            } else if bridge_ok
                && self.legs.scratch.dry_flag[nb as usize] != 1
                && half_edge_between(mesh, nb, j).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, nb, j))
            {
                self.relax_bwd_bridges_into(nb, j, j_extra);
            }
        }
    }

    fn expand_bwd_predecessors(&mut self, w: u32, d: f64) {
        let mesh = &self.state.mesh;
        let wu = w as usize;
        self.legs.touch(w);
        let step_in = self.may_step_into(w);
        let bridge_in = self.legs.scratch.dry_flag[wu] == 1 && self.cell_ok(w) && !self.world.rail_graph.has_node(w);
        let rail = &self.world.rail_graph;
        let par = if rail.rail_ring_dist[wu] <= 2
            && rail.station_ring[wu] != 1
            && self.legs.scratch.cell_stamps[wu].goal != self.gen
        {
            PARALLEL_COST
        } else {
            1.0
        };
        for h in mesh.cell_neighbor_offsets[wu]..mesh.cell_neighbor_offsets[wu + 1] {
            let nb = mesh.cell_neighbor_ids[h as usize];
            self.legs.touch(nb);
            if step_in && self.legs.scratch.dry_flag[nb as usize] == 1 {
                if self.can_precede_bwd(nb) {
                    if let Some(he) = half_edge_between(mesh, nb, w) {
                        let c = self.bwd_step_cost(he, w);
                        if c.is_finite() && !self.world.rail_graph.would_cross_existing(he, nb, w) {
                            self.bwd_relax(nb, d + c * par);
                        }
                    }
                }
            } else if bridge_in
                && self.legs.scratch.dry_flag[nb as usize] != 1
                && half_edge_between(mesh, nb, w).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, nb, w))
            {
                self.relax_bwd_bridges_into(nb, w, d);
            }
        }
    }

    fn relax_bwd_bridges_into(&mut self, wet: u32, target: u32, d: f64) {
        let mesh = &self.state.mesh;
        for h in mesh.cell_neighbor_offsets[wet as usize]..mesh.cell_neighbor_offsets[wet as usize + 1] {
            let u = mesh.cell_neighbor_ids[h as usize];
            self.legs.touch(u);
            if u == target || self.legs.settlement_cell_flag[u as usize] == 1 || !self.can_precede_bwd(u) {
                continue;
            }
            if let Some(bw) = self.bwd_bridge_cost(u, target) {
                if half_edge_between(mesh, u, wet).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, u, wet)) {
                    self.bwd_relax(u, d + bw);
                }
            }
        }
    }

    /// Recomputes `heur(v)` for every open frontier cell and re-keys / prunes the forward open heap.
    fn rekey_open_heap(&mut self) {
        let frontier = std::mem::take(&mut self.legs.scratch.frontier_buf);
        for &v in &frontier {
            let _ = self.heur(v);
        }
        self.legs.scratch.frontier_buf = frontier;
        let ids = &self.state.mesh.cell_neighbor_ids;
        let sc = &mut self.legs.scratch;
        let he_state = &sc.he_state;
        let heur_of = &sc.heur_of;
        sc.heap.rekey_and_prune(|he| {
            let v = ids[he as usize] as usize;
            let hv = heur_of[v];
            if !hv.is_finite() {
                return None;
            }
            Some(he_state[he as usize].g + hv)
        });
    }
}
