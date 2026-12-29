//! What a leg search reads of each cell (its estimate, whether it may enter), and how it is seeded:
//! the zones near its ends, its first steps, and the junctions on the track out of its start and
//! into its goals.

use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan_leg_search::{clamp_acos, LegSearch};
use crate::gen::rail::plan_legs::{JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, TURN_COST_PER_RAD2};
use crate::gen::rail::rules::COS_MAX_STATION;
use crate::gen::rail::search_types::REFUSED;
use crate::math::dot;

impl LegSearch<'_, '_> {
    /// Advances `heur_gen` so cached geometric heuristics recompute with backward lower bounds.
    pub(super) fn bump_heur_gen(&mut self) {
        self.legs.heur_gen = self.legs.heur_gen.wrapping_add(1);
        if self.legs.heur_gen == u32::MAX || self.legs.heur_gen == 0 {
            self.legs.scratch.heur_stamp.fill(0);
            self.legs.heur_gen = 1;
        }
        self.heur_gen = self.legs.heur_gen;
    }

    /// The estimate of what is left from cell `c` to the nearest goal (kept for the search).
    #[inline]
    pub(super) fn heur(&mut self, c: u32) -> f64 {
        let cu = c as usize;
        let sc = &mut self.legs.scratch;
        if sc.heur_stamp[cu] == self.heur_gen {
            return sc.heur_of[cu];
        }
        let mesh = &self.state.mesh;
        let (clon, clat) = (mesh.cell_lon[cu] as f64, mesh.cell_lat[cu] as f64);
        let sq = |glon: f64, glat: f64| {
            let dx = (clon - glon) * self.cos_lat;
            let dy = clat - glat;
            dx * dx + dy * dy
        };
        let best = match self.single_goal {
            Some((glon, glat)) => sq(glon, glat),
            None => self.q.goals.iter().fold(f64::INFINITY, |b, &(g, _)| {
                let d = sq(mesh.cell_lon[g as usize] as f64, mesh.cell_lat[g as usize] as f64);
                if d < b {
                    d
                } else {
                    b
                }
            }),
        };
        let geo_h = best.sqrt() * self.heur_scale;
        let h = if self.bwd_active {
            let bwd_h = if sc.bwd_settled_stamp[cu] == self.gen { sc.bwd_dist[cu] } else { self.bwd_floor };
            geo_h.max(bwd_h * 1.15)
        } else {
            geo_h
        };
        sc.heur_stamp[cu] = self.heur_gen;
        sc.heur_of[cu] = h;
        h
    }

    /// Whether the search may enter cell `w`: on its land, in its band, and not forbidden (a goal always may).
    #[inline]
    pub(super) fn cell_ok(&self, w: u32) -> bool {
        let wu = w as usize;
        self.world.land_comp[wu] == self.q.land
            && self.q.band.is_none_or(|b| b[wu] == 1)
            && self.q.forbid.is_none_or(|f| f[wu] != 1 || self.legs.scratch.cell_stamps[wu].goal == self.gen)
    }

    /// Works out the heading of half-edge `he` (from `u` to `v`).
    #[inline]
    pub(super) fn fill_he_dir(&mut self, he: u32, u: u32, v: u32) {
        self.legs.scratch.he_dir[he as usize] = self.world.dir_of(u, v);
    }

    /// The cells along the track from `station` through its neighbour `t`, up to the first station
    /// or junction (fixed-size stack buffer of length `<= JUNCTION_MAX_SHARED_CELLS`).
    fn track_out(&mut self, station: u32, t: u32) -> ([u32; JUNCTION_MAX_SHARED_CELLS], usize) {
        let mut out = [0u32; JUNCTION_MAX_SHARED_CELLS];
        let mut len = 0usize;
        let (mut prev, mut cur) = (station, t);
        for _ in 0..JUNCTION_MAX_SHARED_CELLS {
            self.legs.touch(cur);
            if self.world.settlement_cells.contains(&cur) || self.world.land_comp[cur as usize] != self.q.land {
                break;
            }
            let Some(nbs) = self.world.rail_graph.node_neighbors.get(&cur).filter(|n| n.len() == 2) else { break };
            out[len] = cur;
            len += 1;
            let Some(&nx) = nbs.iter().find(|&&x| x != prev) else { break };
            (prev, cur) = (cur, nx);
        }
        (out, len)
    }

    /// Whether a train can run through `station` onto the track to `t`.
    fn through_onto(&self, station: u32, t: u32) -> bool {
        let g = &self.world.rail_graph;
        let side = g.side_of(station, t);
        g.node_neighbors.get(&station).is_some_and(|nbs| {
            nbs.iter().any(|&o| o != t && !(side != 0 && g.side_of(station, o) == side) && -dot(self.world.dir_of(station, o), self.world.dir_of(station, t)) >= g.start_cos)
        })
    }

    /// The neighbours of `t` sorted by id, with a track to it.
    fn tracks_at(&self, t: u32) -> Vec<u32> {
        let mut ts: Vec<u32> = self.world.rail_graph.node_neighbors.get(&t).map(|s| s.iter().copied().collect()).unwrap_or_default();
        ts.sort_unstable();
        ts
    }

    /// Marks the neighbours of cell `j` as near an end.
    fn mark_zone_around(&mut self, j: u32) {
        let state = self.state;
        let mesh = &state.mesh;
        for n in mesh.cell_neighbor_offsets[j as usize]..mesh.cell_neighbor_offsets[j as usize + 1] {
            self.legs.scratch.cell_stamps[mesh.cell_neighbor_ids[n as usize] as usize].end_zone = self.gen;
        }
    }

    /// Seeds the search: the zones near its ends, its first steps, and the junctions near its ends.
    pub(super) fn seed(&mut self) {
        let tracked = self.world.rail_graph.node_neighbors.get(&self.q.from).is_some_and(|s| !s.is_empty());
        self.mark_end_zones();
        self.seed_starts(tracked);
        if self.legs.junctions_allowed {
            self.seed_junction_starts();
            self.seed_junction_goals();
        }
    }

    /// Marks the cells within three steps of the start and of each goal.
    fn mark_end_zones(&mut self) {
        let state = self.state;
        let mesh = &state.mesh;
        let (gen, legs) = (self.gen, &mut *self.legs);
        for c0 in std::iter::once(self.q.from).chain(self.q.goals.iter().map(|&(g, _)| g)) {
            legs.bfs_a.clear();
            legs.bfs_a.push(c0);
            legs.scratch.cell_stamps[c0 as usize].end_zone = gen;
            for _ in 0..3 {
                legs.bfs_b.clear();
                for &c in &legs.bfs_a {
                    for k in mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1] {
                        let nb = mesh.cell_neighbor_ids[k as usize];
                        if legs.scratch.cell_stamps[nb as usize].end_zone != gen {
                            legs.scratch.cell_stamps[nb as usize].end_zone = gen;
                            legs.bfs_b.push(nb);
                        }
                    }
                }
                std::mem::swap(&mut legs.bfs_a, &mut legs.bfs_b);
            }
        }
    }

    /// The first steps out of the start onto new track (`tracked`: the start has track already).
    fn seed_starts(&mut self, tracked: bool) {
        let state = self.state;
        let mesh = &state.mesh;
        let (from, gen) = (self.q.from, self.gen);
        for he in mesh.cell_neighbor_offsets[from as usize]..mesh.cell_neighbor_offsets[from as usize + 1] {
            let w = mesh.cell_neighbor_ids[he as usize];
            self.legs.touch(w);
            if !self.cell_ok(w) || (self.world.rail_graph.has_node(w) && self.legs.scratch.cell_stamps[w as usize].goal != gen) {
                continue;
            }
            if self.world.rail_graph.edges.contains(&edge_key(from, w)) {
                continue;
            }
            let c0 = self.corridor.plain_step_cost(self.world, he, w);
            if !c0.is_finite() || self.world.rail_graph.would_cross_existing(he, from, w) {
                continue;
            }
            if self.q.in_dir.is_some_and(|in_dir| dot(in_dir, self.world.dir_of(from, w)) < *COS_MAX_STATION) {
                continue;
            }
            let mut start_extra = 0.0;
            if tracked {
                let a = self.world.admit(&self.world.rail_graph, from, w);
                if a == REFUSED {
                    continue;
                }
                if a < *COS_MAX_STATION {
                    start_extra = 30_000.0;
                }
            }
            let h = he as usize;
            self.start_cells.push(w);
            self.legs.scratch.he_state[h] = crate::gen::rail::plan_memo_keys::HeState { g: c0 + start_extra, stamp: gen, prev: -1 };
            self.leg_starts += 1;
            let hw = self.heur(w);
            self.legs.scratch.heap.push_min(he, c0 + hw);
        }
    }

    /// Steps off the track out of the start at a junction, priced for the track run on to it.
    fn seed_junction_starts(&mut self) {
        let from = self.q.from;
        for t in self.tracks_at(from) {
            match self.q.in_dir {
                Some(in_dir) if dot(in_dir, self.world.dir_of(from, t)) < *COS_MAX_STATION => continue,
                None if !self.through_onto(from, t) => continue,
                _ => {}
            }
            let (along_buf, along_len) = self.track_out(from, t);
            let along = &along_buf[..along_len];
            let (mut shared_m, mut prev) = (0.0, from);
            for k in 0..along.len() {
                let j = along[k];
                shared_m += self.world.cell_meters(prev, j);
                let track_dir = self.world.dir_of(prev, j);
                prev = j;
                self.seed_junction_steps(&along[..=k], track_dir, shared_m * JUNCTION_SHARED_COST_SHARE);
            }
        }
    }

    /// The steps off the track at junction `along.last()` (reached along `along` heading `track_dir`).
    fn seed_junction_steps(&mut self, along: &[u32], track_dir: [f64; 2], shared_price: f64) {
        let state = self.state;
        let mesh = &state.mesh;
        let (j, gen) = (along[along.len() - 1], self.gen);
        for he in mesh.cell_neighbor_offsets[j as usize]..mesh.cell_neighbor_offsets[j as usize + 1] {
            let w = mesh.cell_neighbor_ids[he as usize];
            self.legs.touch(w);
            if !self.cell_ok(w) || (self.world.rail_graph.has_node(w) && self.legs.scratch.cell_stamps[w as usize].goal != gen) {
                continue;
            }
            let cos = dot(track_dir, self.world.dir_of(j, w));
            if cos < *COS_MAX_STATION {
                continue;
            }
            let c0 = self.corridor.plain_step_cost(self.world, he, w);
            if !c0.is_finite() || self.world.rail_graph.would_cross_existing(he, j, w) {
                continue;
            }
            let turn = clamp_acos(cos);
            let g0 = shared_price + c0 + turn * turn * TURN_COST_PER_RAD2 * self.world.he_metrics.dist_meters[he as usize] as f64;
            self.start_cells.push(w);
            if self.reach(he, g0, -1, w) {
                let mut prefix = Vec::with_capacity(along.len() + 1);
                prefix.push(self.q.from);
                prefix.extend_from_slice(along);
                self.seed_prefix.insert(he, prefix);
                self.leg_starts += 1;
                self.mark_zone_around(j);
            }
        }
    }

    /// Junctions on the track into each goal the search may end at, priced for the track run on to the goal.
    fn seed_junction_goals(&mut self) {
        let q = self.q;
        for &(goal, goal_extra) in q.goals {
            for t in self.tracks_at(goal) {
                if !self.through_onto(goal, t) {
                    continue;
                }
                let (along_buf, along_len) = self.track_out(goal, t);
                let along = &along_buf[..along_len];
                let (mut shared_m, mut prev) = (0.0, goal);
                for k in 0..along.len() {
                    let j = along[k];
                    shared_m += self.world.cell_meters(prev, j);
                    prev = j;
                    let extra = goal_extra + shared_m * JUNCTION_SHARED_COST_SHARE;
                    if self.junction_goal.get(&j).is_none_or(|had| had.1 > extra) {
                        let mut suffix: Vec<u32> = along[..k].iter().rev().copied().collect();
                        suffix.push(goal);
                        self.legs.scratch.cell_stamps[j as usize].junction = self.gen;
                        self.junction_goal.insert(j, (suffix, extra));
                    }
                    self.mark_zone_around(j);
                }
            }
        }
    }
}
