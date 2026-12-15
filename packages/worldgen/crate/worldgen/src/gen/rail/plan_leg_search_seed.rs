//! Heuristic, end-zone BFS, and start/junction seeding helpers for `Plan::search_leg_anew`.

use rustc_hash::FxHashMap;

use crate::core::MeshGraph;
use crate::gen::det_math::det_acos;
use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan_corridor::PlanCorridor;
use crate::gen::rail::plan_legs::{
    admit_with, dir_of, dot, LegQuery, PlanLegs, JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE,
    TURN_COST_PER_RAD2,
};
use crate::gen::rail::plan_paths::{cell_meters, PlanPaths};
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::search_types::REFUSED;

/// The search's estimate of what is left from each cell (`heur`), kept for the search under way.
pub(super) struct Heur<'h> {
    pub mesh: &'h MeshGraph,
    pub goal_cells: &'h [u32],
    pub single_goal: Option<(f64, f64)>,
    pub cos_lat: f64,
    pub scale: f64,
    pub gen: u32,
}

impl Heur<'_> {
    #[inline]
    pub(super) fn get(&self, legs: &mut PlanLegs, c: u32) -> f64 {
        let cu = c as usize;
        if legs.heur_stamp[cu] == self.gen {
            return legs.heur_of[cu];
        }
        let clon = self.mesh.cell_lon[cu] as f64;
        let clat = self.mesh.cell_lat[cu] as f64;
        let best = if let Some((glon, glat)) = self.single_goal {
            let dx = (clon - glon) * self.cos_lat;
            let dy = clat - glat;
            dx * dx + dy * dy
        } else {
            let mut b = f64::INFINITY;
            for &g in self.goal_cells {
                let dx = (clon - self.mesh.cell_lon[g as usize] as f64) * self.cos_lat;
                let dy = clat - self.mesh.cell_lat[g as usize] as f64;
                let d = dx * dx + dy * dy;
                if d < b {
                    b = d;
                }
            }
            b
        };
        legs.heur_stamp[cu] = self.gen;
        let h = best.sqrt() * self.scale;
        legs.heur_of[cu] = h;
        h
    }
}

/// `cellOk(w)`. `goal_stamp[w] == gen`: `w` is one of the search's goals (`q.goals.has(w)`).
#[inline]
pub(super) fn cell_ok(world: &PlanWorld<'_>, q: &LegQuery<'_>, w: u32, goal_stamp: &[u32], gen: u32) -> bool {
    let wu = w as usize;
    world.land_comp[wu] == q.land
        && q.band.is_none_or(|b| b[wu] == 1)
        && q.forbid.is_none_or(|f| f[wu] != 1 || goal_stamp[wu] == gen)
}

/// `trackOut(station, t)`: the cells along the track from `station` through its neighbour `t`, up to the first station or junction.
pub(super) fn track_out(world: &PlanWorld<'_>, legs: &mut PlanLegs, q: &LegQuery<'_>, station: u32, t: u32) -> Vec<u32> {
    let mut out = Vec::with_capacity(JUNCTION_MAX_SHARED_CELLS);
    let mut prev = station;
    let mut cur = t;
    for _ in 0..JUNCTION_MAX_SHARED_CELLS {
        legs.touch(cur);
        if world.settlement_cells.contains(&cur) || world.land_comp[cur as usize] != q.land {
            break;
        }
        let Some(nbs) = world.rail_graph.node_neighbors.get(&cur) else { break };
        if nbs.len() != 2 {
            break;
        }
        out.push(cur);
        let Some(&nx) = nbs.iter().find(|&&x| x != prev) else { break };
        prev = cur;
        cur = nx;
    }
    out
}

/// `throughOnto(station, t)`: a train can run through the station onto the track to `t`.
pub(super) fn through_onto(world: &PlanWorld<'_>, station: u32, t: u32) -> bool {
    let g = &world.rail_graph;
    let side = g.side_of(station, t);
    if let Some(nbs) = g.node_neighbors.get(&station) {
        for &o in nbs {
            if o == t || (side != 0 && g.side_of(station, o) == side) {
                continue;
            }
            if -dot(dir_of(world, station, o), dir_of(world, station, t)) >= g.start_cos {
                return true;
            }
        }
    }
    false
}

#[inline]
pub(super) fn clamp_acos(x: f64) -> f64 {
    det_acos(fmg_js::max(-1.0, fmg_js::min(1.0, x)))
}

pub(super) struct SeedState {
    pub leg_starts: u32,
    pub seed_prefix: FxHashMap<u32, Vec<u32>>,
    pub junction_goal: FxHashMap<u32, (Vec<u32>, f64)>,
}

/// Marks 3-hop end zones around `from` and `goals` (allocation-free) and seeds start & junction edges into `legs.leg_heap`.
#[allow(clippy::too_many_arguments)]
pub(super) fn seed_leg_search<'a>(
    mesh: &MeshGraph,
    world: &mut PlanWorld<'a>,
    legs: &mut PlanLegs,
    corridor: &mut PlanCorridor<'a>,
    paths: &PlanPaths,
    q: &LegQuery<'_>,
    heur: &Heur<'_>,
    goal_cells: &[u32],
    max_station_turn_cos: f64,
) -> SeedState {
    let ids = &mesh.cell_neighbor_ids;
    let offs = &mesh.cell_neighbor_offsets;
    let gen = legs.leg_gen;
    let start_tracks: Option<Vec<u32>> = world.rail_graph.node_neighbors.get(&q.from).map(|s| s.iter().copied().collect());

    for c0 in std::iter::once(q.from).chain(goal_cells.iter().copied()) {
        legs.leg_bfs_a.clear();
        legs.leg_bfs_a.push(c0);
        legs.end_zone_stamp[c0 as usize] = gen;
        for _ in 0..3 {
            legs.leg_bfs_b.clear();
            for i in 0..legs.leg_bfs_a.len() {
                let c = legs.leg_bfs_a[i] as usize;
                for k in offs[c]..offs[c + 1] {
                    let nb = ids[k as usize];
                    if legs.end_zone_stamp[nb as usize] != gen {
                        legs.end_zone_stamp[nb as usize] = gen;
                        legs.leg_bfs_b.push(nb);
                    }
                }
            }
            std::mem::swap(&mut legs.leg_bfs_a, &mut legs.leg_bfs_b);
        }
    }

    let mut leg_starts: u32 = 0;
    let e0 = offs[q.from as usize + 1];
    for he in offs[q.from as usize]..e0 {
        let w = ids[he as usize];
        legs.touch(w);
        if !cell_ok(world, q, w, &legs.goal_stamp, gen) {
            continue;
        }
        if world.rail_graph.has_node(w) && legs.goal_stamp[w as usize] != gen {
            continue;
        }
        if world.rail_graph.edges.contains(&edge_key(q.from, w)) {
            continue;
        }
        let c0 = corridor.plain_step_cost_in(world, he, w);
        if !c0.is_finite() || world.rail_graph.would_cross_existing(he, q.from, w) {
            continue;
        }
        let d = dir_of(world, q.from, w);
        if let Some(in_dir) = q.in_dir {
            if dot(in_dir, d) < max_station_turn_cos {
                continue;
            }
        }
        let mut start_extra = 0.0;
        if start_tracks.as_ref().is_some_and(|s| !s.is_empty()) {
            let a = admit_with(world, &world.rail_graph, world.rail_graph.start_cos, q.from, w);
            if a == REFUSED {
                continue;
            }
            if a < max_station_turn_cos {
                start_extra = 30_000.0;
            }
        }
        let h = he as usize;
        legs.leg_scratch_stamp[h] = gen;
        leg_starts += 1;
        legs.leg_scratch_g[h] = c0 + start_extra;
        legs.leg_scratch_prev[h] = -1;
        let hw = heur.get(legs, w);
        legs.leg_heap.push_min(he, c0 + hw);
    }

    let mut seed_prefix: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
    let mut junction_goal: FxHashMap<u32, (Vec<u32>, f64)> = FxHashMap::default();
    let with_junctions = legs.junctions_allowed;
    let shared_price = |m: f64| m * JUNCTION_SHARED_COST_SHARE;
    let mut sorted_starts: Vec<u32> = if with_junctions { start_tracks.unwrap_or_default() } else { Vec::new() };
    fmg_js::sort::v8_sort_copy(&mut sorted_starts, |a, b| a as f64 - b as f64);
    for t in sorted_starts {
        if let Some(in_dir) = q.in_dir {
            if dot(in_dir, dir_of(world, q.from, t)) < max_station_turn_cos {
                continue;
            }
        }
        if q.in_dir.is_none() && !through_onto(world, q.from, t) {
            continue;
        }
        let along = track_out(world, legs, q, q.from, t);
        let mut shared_m = 0.0;
        let mut prev = q.from;
        for k in 0..along.len() {
            let j = along[k];
            shared_m += cell_meters(world, paths, prev, j);
            let track_dir = dir_of(world, prev, j);
            prev = j;
            for he in offs[j as usize]..offs[j as usize + 1] {
                let w = ids[he as usize];
                legs.touch(w);
                if !cell_ok(world, q, w, &legs.goal_stamp, gen) || (world.rail_graph.has_node(w) && legs.goal_stamp[w as usize] != gen) {
                    continue;
                }
                let cos = dot(track_dir, dir_of(world, j, w));
                if cos < max_station_turn_cos {
                    continue;
                }
                let c0 = corridor.plain_step_cost_in(world, he, w);
                if !c0.is_finite() || world.rail_graph.would_cross_existing(he, j, w) {
                    continue;
                }
                let turn = clamp_acos(cos);
                let g0 = shared_price(shared_m) + c0 + turn * turn * TURN_COST_PER_RAD2 * world.he_metrics.dist_meters[he as usize] as f64;
                let h = he as usize;
                if legs.leg_scratch_stamp[h] == gen && legs.leg_scratch_g[h] <= g0 {
                    continue;
                }
                legs.leg_scratch_stamp[h] = gen;
                legs.leg_scratch_g[h] = g0;
                legs.leg_scratch_prev[h] = -1;
                let mut prefix = Vec::with_capacity(k + 2);
                prefix.push(q.from);
                prefix.extend_from_slice(&along[..=k]);
                seed_prefix.insert(he, prefix);
                leg_starts += 1;
                let hw = heur.get(legs, w);
                legs.leg_heap.push_min(he, g0 + hw);
                for n in offs[j as usize]..offs[j as usize + 1] {
                    legs.end_zone_stamp[ids[n as usize] as usize] = gen;
                }
            }
        }
    }
    if with_junctions {
        for (&goal, &goal_extra) in q.goals.iter() {
            let mut ts: Vec<u32> = world.rail_graph.node_neighbors.get(&goal).map(|s| s.iter().copied().collect()).unwrap_or_default();
            fmg_js::sort::v8_sort_copy(&mut ts, |a, b| a as f64 - b as f64);
            for t in ts {
                if !through_onto(world, goal, t) {
                    continue;
                }
                let along = track_out(world, legs, q, goal, t);
                let mut shared_m = 0.0;
                let mut prev = goal;
                for k in 0..along.len() {
                    let j = along[k];
                    shared_m += cell_meters(world, paths, prev, j);
                    prev = j;
                    let mut suffix: Vec<u32> = along[..k].iter().rev().copied().collect();
                    suffix.push(goal);
                    let extra = goal_extra + shared_price(shared_m);
                    let better = match junction_goal.get(&j) {
                        None => true,
                        Some(had) => had.1 > extra,
                    };
                    if better {
                        legs.junction_stamp[j as usize] = gen;
                        junction_goal.insert(j, (suffix, extra));
                    }
                    for n in offs[j as usize]..offs[j as usize + 1] {
                        legs.end_zone_stamp[ids[n as usize] as usize] = gen;
                    }
                }
            }
        }
    }
    SeedState { leg_starts, seed_prefix, junction_goal }
}
