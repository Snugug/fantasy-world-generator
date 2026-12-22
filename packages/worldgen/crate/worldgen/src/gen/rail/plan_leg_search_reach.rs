//! Whether a leg search can still end: a bidirectional greedy cell-level flood using only
//! already-known step/bridge statuses so it never triggers cold terrain sampling or pollutes
//! `buckets_read`. When unreachable, only the smaller cut component is touched for memo soundness.

use crate::core::MeshGraph;
use crate::gen::rail::plan_leg_search::LegSearch;

/// Returns the directed half-edge from `u` to `v`, if `v` is a neighbor of `u`.
#[inline]
fn half_edge_between(mesh: &MeshGraph, u: u32, v: u32) -> Option<u32> {
    let (lo, hi) = (mesh.cell_neighbor_offsets[u as usize], mesh.cell_neighbor_offsets[u as usize + 1]);
    (lo..hi).find(|&he| mesh.cell_neighbor_ids[he as usize] == v)
}

impl LegSearch<'_, '_> {
    /// Whether the search may end at `c`: a goal, or a junction on the track into one.
    #[inline]
    fn is_end(&self, c: u32) -> bool {
        let cs = self.legs.scratch.cell_stamps[c as usize];
        cs.goal == self.gen || cs.junction == self.gen
    }

    /// Whether a plain step may enter `c`: on the leg's ground, no track unless the search may end
    /// there, and right beside track only at a station or near the leg's ends.
    #[inline]
    fn may_step_into(&self, c: u32) -> bool {
        let rail = &self.world.rail_graph;
        let cu = c as usize;
        let cs = self.legs.scratch.cell_stamps[cu];
        self.cell_ok(c)
            && match rail.rail_ring_dist[cu] {
                0 => cs.goal == self.gen || cs.junction == self.gen,
                1 => rail.station_ring[cu] == 1 || cs.end_zone == self.gen,
                _ => true,
            }
    }

    /// Whether `u` could appear as an interior (or start) dry cell of a forward flood path.
    #[inline]
    fn can_precede(&self, u: u32) -> bool {
        let uu = u as usize;
        self.legs.scratch.start_cell_stamp[uu] == self.gen
            || (self.legs.scratch.dry_flag[uu] == 1 && self.cell_ok(u) && !self.world.rail_graph.has_node(u))
    }

    /// True unless half-edge `he` is ALREADY known unbuildable (never triggers cold terrain sampling).
    #[inline]
    fn step_not_known_blocked(&self, he: u32) -> bool {
        let c = self.corridor.plain_step_costs[he as usize];
        c.is_nan() || c.is_finite()
    }

    /// True unless bridge `a - b` is ALREADY known unbuildable (never triggers cold terrain sampling).
    #[inline]
    fn bridge_not_known_blocked(&self, a: u32, b: u32) -> bool {
        let key = if a < b { (a, b) } else { (b, a) };
        self.corridor.bridge_spans.get(&key).is_none_or(|opt| opt.is_some())
    }

    /// Squared distance from `c` to `q.from` for greedy backward flood ordering.
    #[inline]
    fn dist_sq_to_from(&self, c: u32) -> f64 {
        let mesh = &self.state.mesh;
        let (cu, fu) = (c as usize, self.q.from as usize);
        let dx = (mesh.cell_lon[cu] as f64 - mesh.cell_lon[fu] as f64) * self.cos_lat;
        let dy = mesh.cell_lat[cu] as f64 - mesh.cell_lat[fu] as f64;
        dx * dx + dy * dy
    }

    /// Marks `c` reached by the forward flood and pushes it to the forward heap; returns true if it
    /// already met the backward flood.
    #[inline]
    fn push_fwd(&mut self, c: u32) -> bool {
        let cu = c as usize;
        if self.legs.scratch.bwd_flood_stamp[cu] == self.gen {
            return true;
        }
        if self.legs.scratch.flood_stamp[cu] != self.gen {
            self.legs.scratch.flood_stamp[cu] = self.gen;
            let h = self.heur(c);
            self.legs.scratch.flood_heap.push(c, h);
            self.legs.scratch.flood_buf.push(c);
        }
        false
    }

    /// Marks `c` reached by the backward flood and pushes it to the backward heap; returns true if
    /// it already met the forward flood.
    #[inline]
    fn push_bwd(&mut self, c: u32) -> bool {
        let cu = c as usize;
        if self.legs.scratch.flood_stamp[cu] == self.gen {
            return true;
        }
        if self.legs.scratch.bwd_flood_stamp[cu] != self.gen {
            self.legs.scratch.bwd_flood_stamp[cu] = self.gen;
            let d = self.dist_sq_to_from(c);
            self.legs.scratch.bwd_flood_heap.push(c, d);
            self.legs.scratch.bwd_flood_buf.push(c);
        }
        false
    }

    /// Marks every flooded cell, its neighbours (and 2-hop neighbours across wet bridge cells),
    /// and their crossing grid squares as read for memo soundness.
    fn touch_flooded(&mut self, flooded: &[u32], include_ends: bool) {
        let mesh = &self.state.mesh;
        for &c in flooded {
            self.touch_flood_cell(mesh, c);
        }
        if include_ends {
            for &(g, _) in self.q.goals {
                self.touch_flood_cell(mesh, g);
            }
            let jkeys: Vec<u32> = self.junction_goal.keys().copied().collect();
            for j in jkeys {
                self.touch_flood_cell(mesh, j);
            }
        }
    }

    fn touch_flood_cell(&mut self, mesh: &MeshGraph, c: u32) {
        self.legs.touch(c);
        for he in mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1] {
            let w = mesh.cell_neighbor_ids[he as usize];
            self.legs.touch(w);
            self.world.rail_graph.record_edge_buckets(c, w);
            if self.legs.scratch.dry_flag[w as usize] != 1 {
                for hx in mesh.cell_neighbor_offsets[w as usize]..mesh.cell_neighbor_offsets[w as usize + 1] {
                    let x = mesh.cell_neighbor_ids[hx as usize];
                    self.legs.touch(x);
                    self.world.rail_graph.record_edge_buckets(w, x);
                }
            }
        }
    }

    /// Whether any end can be reached from the search's starts ignoring turning angles.
    pub(super) fn an_end_is_reachable(&mut self) -> bool {
        let saved_buckets = self.world.rail_graph.buckets_read.take();
        let (ok, bwd_emptied) = self.bidir_flood_reaches_end();
        self.world.rail_graph.buckets_read = saved_buckets;
        if !ok {
            if bwd_emptied {
                let flooded = std::mem::take(&mut self.legs.scratch.bwd_flood_buf);
                self.touch_flooded(&flooded, true);
                self.legs.scratch.bwd_flood_buf = flooded;
            } else {
                let flooded = std::mem::take(&mut self.legs.scratch.flood_buf);
                self.touch_flooded(&flooded, false);
                self.legs.scratch.flood_buf = flooded;
            }
        }
        ok
    }

    fn bidir_flood_reaches_end(&mut self) -> (bool, bool) {
        let starts = std::mem::take(&mut self.start_cells);
        if starts.iter().any(|&c| self.is_end(c)) {
            return (true, false);
        }
        let sc = &mut self.legs.scratch;
        sc.flood_heap.clear();
        sc.flood_buf.clear();
        sc.bwd_flood_heap.clear();
        sc.bwd_flood_buf.clear();
        for c in starts {
            self.legs.scratch.start_cell_stamp[c as usize] = self.gen;
            self.push_fwd(c);
        }
        if self.legs.scratch.flood_heap.size() == 0 {
            return (false, false);
        }
        if self.seed_bwd_goals() || self.seed_bwd_junctions() {
            return (true, false);
        }
        if self.legs.scratch.bwd_flood_heap.size() == 0 {
            return (false, true);
        }
        while self.legs.scratch.flood_heap.size() > 0 && self.legs.scratch.bwd_flood_heap.size() > 0 {
            if self.legs.scratch.flood_buf.len() <= self.legs.scratch.bwd_flood_buf.len() {
                if self.step_forward_flood() {
                    return (true, false);
                }
            } else if self.step_backward_flood() {
                return (true, false);
            }
        }
        (false, self.legs.scratch.bwd_flood_heap.size() == 0)
    }

    fn seed_bwd_goals(&mut self) -> bool {
        let mesh = &self.state.mesh;
        for &(g, _) in self.q.goals {
            let (lo, hi) = (mesh.cell_neighbor_offsets[g as usize], mesh.cell_neighbor_offsets[g as usize + 1]);
            for h in lo..hi {
                let nb = mesh.cell_neighbor_ids[h as usize];
                if self.can_precede(nb)
                    && self.arrival(nb, g).is_some()
                    && half_edge_between(mesh, nb, g).is_some_and(|he| {
                        self.step_not_known_blocked(he) && !self.world.rail_graph.would_cross_existing(he, nb, g)
                    })
                    && self.push_bwd(nb)
                {
                    return true;
                }
                if self.legs.scratch.dry_flag[nb as usize] != 1
                    && self.arrival(nb, g).is_some()
                    && half_edge_between(mesh, nb, g).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, nb, g))
                    && self.seed_bwd_bridge_into(nb, g)
                {
                    return true;
                }
            }
        }
        false
    }

    fn seed_bwd_junctions(&mut self) -> bool {
        let mesh = &self.state.mesh;
        let jkeys: Vec<u32> = self.junction_goal.keys().copied().collect();
        for j in jkeys {
            let step_ok = self.may_step_into(j);
            let bridge_ok = self.legs.scratch.dry_flag[j as usize] == 1 && self.cell_ok(j);
            if !step_ok && !bridge_ok {
                continue;
            }
            for h in mesh.cell_neighbor_offsets[j as usize]..mesh.cell_neighbor_offsets[j as usize + 1] {
                let nb = mesh.cell_neighbor_ids[h as usize];
                if step_ok
                    && self.can_precede(nb)
                    && self.can_arrive_at_junction(nb, j)
                    && half_edge_between(mesh, nb, j).is_some_and(|he| {
                        self.step_not_known_blocked(he) && !self.world.rail_graph.would_cross_existing(he, nb, j)
                    })
                    && self.push_bwd(nb)
                {
                    return true;
                }
                if bridge_ok
                    && self.legs.scratch.dry_flag[nb as usize] != 1
                    && self.can_arrive_at_junction(nb, j)
                    && half_edge_between(mesh, nb, j).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, nb, j))
                    && self.seed_bwd_bridge_into(nb, j)
                {
                    return true;
                }
            }
        }
        false
    }

    fn seed_bwd_bridge_into(&mut self, w: u32, target: u32) -> bool {
        let mesh = &self.state.mesh;
        for h in mesh.cell_neighbor_offsets[w as usize]..mesh.cell_neighbor_offsets[w as usize + 1] {
            let c = mesh.cell_neighbor_ids[h as usize];
            if c == target || self.legs.settlement_cell_flag[c as usize] == 1 || !self.can_precede(c) {
                continue;
            }
            if self.bridge_not_known_blocked(c, target)
                && half_edge_between(mesh, c, w).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, c, w))
                && self.push_bwd(c)
            {
                return true;
            }
        }
        false
    }

    fn step_forward_flood(&mut self) -> bool {
        let Some((c, _)) = self.legs.scratch.flood_heap.pop() else { return false };
        let mesh = &self.state.mesh;
        let at_settlement = self.legs.settlement_cell_flag[c as usize] == 1;
        for he in mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1] {
            let w = mesh.cell_neighbor_ids[he as usize];
            if self.legs.scratch.dry_flag[w as usize] == 1 {
                if self.may_step_into(w)
                    && !self.is_end(w)
                    && self.step_not_known_blocked(he)
                    && !self.world.rail_graph.would_cross_existing(he, c, w)
                    && self.push_fwd(w)
                {
                    return true;
                }
            } else if !at_settlement && self.flood_bridges_fwd(c, he, w) {
                return true;
            }
        }
        false
    }

    fn flood_bridges_fwd(&mut self, c: u32, he: u32, w: u32) -> bool {
        if self.world.rail_graph.would_cross_existing(he, c, w) {
            return false;
        }
        let mesh = &self.state.mesh;
        for hx in mesh.cell_neighbor_offsets[w as usize]..mesh.cell_neighbor_offsets[w as usize + 1] {
            let x = mesh.cell_neighbor_ids[hx as usize];
            if self.legs.scratch.dry_flag[x as usize] != 1
                || !self.cell_ok(x)
                || self.world.rail_graph.has_node(x)
                || self.is_end(x)
                || !self.bridge_not_known_blocked(c, x)
                || self.world.rail_graph.would_cross_existing(hx, w, x)
            {
                continue;
            }
            if self.push_fwd(x) {
                return true;
            }
        }
        false
    }

    fn step_backward_flood(&mut self) -> bool {
        let Some((v, _)) = self.legs.scratch.bwd_flood_heap.pop() else { return false };
        let mesh = &self.state.mesh;
        let step_in = self.may_step_into(v);
        let bridge_in = self.legs.scratch.dry_flag[v as usize] == 1 && self.cell_ok(v) && !self.world.rail_graph.has_node(v);
        for h in mesh.cell_neighbor_offsets[v as usize]..mesh.cell_neighbor_offsets[v as usize + 1] {
            let nb = mesh.cell_neighbor_ids[h as usize];
            if step_in
                && self.can_precede(nb)
                && half_edge_between(mesh, nb, v).is_some_and(|he| {
                    self.step_not_known_blocked(he) && !self.world.rail_graph.would_cross_existing(he, nb, v)
                })
                && self.push_bwd(nb)
            {
                return true;
            }
            if bridge_in
                && self.legs.scratch.dry_flag[nb as usize] != 1
                && half_edge_between(mesh, nb, v).is_some_and(|he| !self.world.rail_graph.would_cross_existing(he, nb, v))
                && self.seed_bwd_bridge_into(nb, v)
            {
                return true;
            }
        }
        false
    }
}
