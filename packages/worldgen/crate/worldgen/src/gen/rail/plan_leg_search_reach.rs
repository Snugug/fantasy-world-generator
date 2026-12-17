//! Whether a leg search can still end: a flood over the cells the search may enter, from its
//! starts, that ignores turns, costs and crossings. Every move the search makes is a move of the
//! flood, so where the flood finds no way to an end, neither can the search.

use crate::gen::rail::plan_leg_search::LegSearch;

impl LegSearch<'_, '_> {
    /// Whether the search may end at `c`: a goal, or a junction on the track into one.
    fn is_end(&self, c: u32) -> bool {
        let sc = &self.legs.scratch;
        sc.goal_stamp[c as usize] == self.gen || sc.junction_stamp[c as usize] == self.gen
    }

    /// Whether a step may enter `c`: on the leg's ground, no track unless the search may end there,
    /// and right beside track only at a station or near the leg's ends.
    fn may_step_into(&self, c: u32) -> bool {
        let rail = &self.world.rail_graph;
        let cu = c as usize;
        self.cell_ok(c)
            && match rail.rail_ring_dist[cu] {
                0 => self.is_end(c),
                1 => rail.station_ring[cu] == 1 || self.legs.scratch.end_zone_stamp[cu] == self.gen,
                _ => true,
            }
    }

    /// Whether a goal takes the track from `c`, or from the water beside it (bridged).
    fn ends_beside(&self, c: u32) -> bool {
        let mesh = &self.state.mesh;
        let ends_from = |u: u32| {
            (mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1])
                .map(|he| mesh.cell_neighbor_ids[he as usize])
                .any(|g| self.legs.scratch.goal_stamp[g as usize] == self.gen && self.arrival(u, g).is_some())
        };
        ends_from(c)
            || (mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1])
                .map(|he| mesh.cell_neighbor_ids[he as usize])
                .any(|w| self.legs.scratch.dry_flag[w as usize] != 1 && ends_from(w))
    }

    /// Marks `c` reached by the flood; whether it was not before.
    fn flood_mark(&mut self, c: u32) -> bool {
        let stamp = &mut self.legs.scratch.flood_stamp[c as usize];
        let fresh = *stamp != self.gen;
        *stamp = self.gen;
        fresh
    }

    /// Whether any end can be reached from the search's starts. Where none can, every cell the
    /// flood read is marked read by the search (its result rests on them).
    pub(super) fn an_end_is_reachable(&mut self) -> bool {
        let mesh = &self.state.mesh;
        let mut frontier: Vec<u32> = std::mem::take(&mut self.start_cells);
        if frontier.iter().any(|&c| self.is_end(c)) {
            return true;
        }
        frontier.retain(|&c| self.flood_mark(c));
        let mut flooded: Vec<u32> = frontier.clone();
        while let Some(c) = frontier.pop() {
            if self.ends_beside(c) {
                return true;
            }
            for he in mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1] {
                let w = mesh.cell_neighbor_ids[he as usize];
                let step = self.may_step_into(w);
                if step && self.legs.scratch.junction_stamp[w as usize] == self.gen {
                    return true;
                }
                if step && self.flood_mark(w) {
                    frontier.push(w);
                    flooded.push(w);
                }
                if self.legs.scratch.dry_flag[w as usize] != 1 {
                    // Across water to the dry cells beyond it.
                    for hx in mesh.cell_neighbor_offsets[w as usize]..mesh.cell_neighbor_offsets[w as usize + 1] {
                        let x = mesh.cell_neighbor_ids[hx as usize];
                        if self.legs.scratch.dry_flag[x as usize] != 1 || !self.cell_ok(x) || (self.world.rail_graph.has_node(x) && !self.is_end(x)) {
                            continue;
                        }
                        if self.legs.scratch.junction_stamp[x as usize] == self.gen {
                            return true;
                        }
                        if self.flood_mark(x) {
                            frontier.push(x);
                            flooded.push(x);
                        }
                    }
                }
            }
        }
        for c in flooded {
            self.legs.touch(c);
            for he in mesh.cell_neighbor_offsets[c as usize]..mesh.cell_neighbor_offsets[c as usize + 1] {
                let w = mesh.cell_neighbor_ids[he as usize];
                self.legs.touch(w);
                for hx in mesh.cell_neighbor_offsets[w as usize]..mesh.cell_neighbor_offsets[w as usize + 1] {
                    self.legs.touch(mesh.cell_neighbor_ids[hx as usize]);
                }
            }
        }
        false
    }
}
