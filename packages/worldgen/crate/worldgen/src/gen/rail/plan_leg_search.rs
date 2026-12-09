//! Port of packages/generator/src/rail/plan-leg-search.ts.
//!
//! One leg searched anew: its start and goal sectors, the track it may share, and the searches tried
//! in turn.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::MeshGraph;
use crate::gen::det_math::{det_acos, det_cos};
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::dry_land::edge_key;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_legs::{
    admit_with, dir_of, dot, LegQuery, PlanLegs, JUNCTION_MAX_SHARED_CELLS, JUNCTION_SHARED_COST_SHARE, PARALLEL_COST,
    TURN_COST_PER_RAD2,
};
use crate::gen::rail::plan_paths::cell_meters;
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, DEG_TO_RAD, RAILWAY_ENGINEERING_RULES};
use crate::gen::rail::search_types::REFUSED;
use fmg_js::num::number_to_string;

/// `planLegSearch`'s part (no state of its own).
#[derive(Default)]
pub struct PlanLegSearch {}

/// The search's estimate of what is left from each cell (`heur`), kept for the search under way.
struct Heur<'h> {
    mesh: &'h MeshGraph,
    goal_cells: &'h [u32],
    cos_lat: f64,
    km_per_deg: f64,
    gen: u32,
}

impl Heur<'_> {
    #[inline]
    fn get(&self, legs: &mut PlanLegs, c: u32) -> f64 {
        let cu = c as usize;
        if legs.heur_stamp[cu] == self.gen {
            return legs.heur_of[cu];
        }
        let mut best = f64::INFINITY;
        let clon = self.mesh.cell_lon[cu] as f64;
        let clat = self.mesh.cell_lat[cu] as f64;
        for &g in self.goal_cells {
            let dx = (clon - self.mesh.cell_lon[g as usize] as f64) * self.cos_lat;
            let dy = clat - self.mesh.cell_lat[g as usize] as f64;
            let d = dx * dx + dy * dy;
            if d < best {
                best = d;
            }
        }
        legs.heur_stamp[cu] = self.gen;
        let h = best.sqrt() * self.km_per_deg * 1000.0 * 0.75;
        legs.heur_of[cu] = h;
        h
    }
}

/// `cellOk(w)`. `goal_stamp[w] == gen`: `w` is one of the search's goals (`q.goals.has(w)`).
#[inline]
fn cell_ok(world: &PlanWorld<'_>, q: &LegQuery<'_>, w: u32, goal_stamp: &[u32], gen: u32) -> bool {
    let wu = w as usize;
    world.land_comp[wu] == q.land
        && q.band.is_none_or(|b| b[wu] == 1)
        && q.forbid.is_none_or(|f| f[wu] != 1 || goal_stamp[wu] == gen)
}

/// `trackOut(station, t)`: the cells along the track from `station` through its neighbour `t`, up to the first station or junction.
fn track_out(world: &PlanWorld<'_>, legs: &mut PlanLegs, q: &LegQuery<'_>, station: u32, t: u32) -> Vec<u32> {
    let mut out = Vec::new();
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
fn through_onto(world: &PlanWorld<'_>, station: u32, t: u32) -> bool {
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
fn clamp_acos(x: f64) -> f64 {
    det_acos(fmg_js::max(-1.0, fmg_js::min(1.0, x)))
}

impl<'a> Plan<'a> {
    /// `planLegSearch(reportPart, worldPart, pathsPart, callsPart, corridorPart, legsPart)`.
    pub fn plan_leg_search(&mut self) {
        self.leg_search = PlanLegSearch {};
    }

    /// `searchLegAnew(q)`: cheapest leg within the rules.
    pub fn search_leg_anew(&mut self, q: &LegQuery<'_>) -> Option<Vec<u32>> {
        let state = self.args.state;
        let mesh = &state.mesh;
        let elev = &state.cells.elevation_meters;
        let km_per_deg = self.calls.km_per_deg;
        let Plan { world, legs, corridor, paths, .. } = self;
        let ids = &mesh.cell_neighbor_ids;
        let offs = &mesh.cell_neighbor_offsets;
        let max_turn_cos = *COS_MAX_RUNNING;
        let max_station_turn_cos = *COS_MAX_STATION;
        let start_tracks: Option<Vec<u32>> = world.rail_graph.node_neighbors.get(&q.from).map(|s| s.iter().copied().collect());
        legs.leg_gen = legs.leg_gen.wrapping_add(1);
        if legs.leg_gen == 0xffffffff {
            legs.leg_scratch_stamp.fill(0);
            legs.leg_touch_stamp.fill(0);
            legs.heur_stamp.fill(0);
            legs.goal_stamp.fill(0);
            legs.junction_stamp.fill(0);
            legs.end_zone_stamp.fill(0);
            legs.leg_gen = 1;
        }
        for (&goal, &extra) in q.goals.iter() {
            legs.goal_stamp[goal as usize] = legs.leg_gen;
            legs.goal_extra[goal as usize] = extra;
        }
        legs.touch(q.from);
        for &goal in q.goals.keys() {
            legs.touch(goal);
        }
        let mut heap = MinHeap::new();
        let mut leg_starts: u32 = 0;
        let mut leg_closest = f64::INFINITY;
        let mut arrivals_refused: u32 = 0;
        let goal_cells: Vec<u32> = q.goals.keys().copied().collect();
        let cos_lat = det_cos(mesh.cell_lat[q.from as usize] as f64 * DEG_TO_RAD);
        let heur = Heur { mesh, goal_cells: &goal_cells, cos_lat, km_per_deg, gen: legs.leg_gen };
        let gen = legs.leg_gen;
        // Near the leg's own ends a line may run beside the track it leaves or joins (the throat).
        // `endZone` (a set: only added to and looked up), as `end_zone_stamp[c] == gen`.
        for c0 in std::iter::once(q.from).chain(goal_cells.iter().copied()) {
            let mut front = vec![c0];
            legs.end_zone_stamp[c0 as usize] = gen;
            for _ in 0..3 {
                let mut next = Vec::new();
                for &c in &front {
                    for k in offs[c as usize]..offs[c as usize + 1] {
                        let nb = ids[k as usize];
                        if legs.end_zone_stamp[nb as usize] != gen {
                            legs.end_zone_stamp[nb as usize] = gen;
                            next.push(nb);
                        }
                    }
                }
                front = next;
            }
        }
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
            heap.push(he, c0 + hw);
        }
        // Junctions in open country.
        let mut seed_prefix: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        let mut junction_goal: FxHashMap<u32, (Vec<u32>, f64)> = FxHashMap::default();
        let with_junctions = legs.junctions_allowed;
        let shared_price = |m: f64| m * JUNCTION_SHARED_COST_SHARE;
        let mut sorted_starts: Vec<u32> = if with_junctions { start_tracks.clone().unwrap_or_default() } else { Vec::new() };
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
                    heap.push(he, g0 + hw);
                    // The branch may run beside the track it has just left.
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
        let max_states = q.max_states.unwrap_or(120_000.0);
        let mut settled: f64 = 0.0;
        let mut best_end: i64 = -1;
        let mut best_end_cost = f64::INFINITY;
        let mut best_suffix: Option<Vec<u32>> = None;
        while heap.size() > 0 {
            let top_key = heap.peek_key();
            let he = heap.pop_id() as u32;
            let h = he as usize;
            let g = legs.leg_scratch_g[h];
            if top_key - heur.get(legs, ids[h]) > g + 1e-6 {
                continue;
            }
            if g >= best_end_cost {
                break;
            }
            settled += 1.0;
            if settled > max_states {
                break;
            }
            let u = world.he_metrics.origin[h];
            let v = ids[h];
            {
                let hv = heur.get(legs, v);
                if hv < leg_closest {
                    leg_closest = hv;
                }
            }
            if legs.goal_stamp[v as usize] == gen {
                let goal_extra = legs.goal_extra[v as usize];
                // Arrival: it must fit the tracks already at the goal.
                let empty = world.rail_graph.node_neighbors.get(&v).is_none_or(|t| t.is_empty());
                let mut ok = if empty { 1.0 } else { admit_with(world, &world.rail_graph, world.rail_graph.start_cos, v, u) };
                if ok != REFUSED && q.after >= 0 && q.after as u32 != v && dot(dir_of(world, u, v), dir_of(world, v, q.after as u32)) < 0.0 {
                    ok = REFUSED;
                }
                if ok == REFUSED {
                    arrivals_refused += 1;
                }
                if ok != REFUSED {
                    let mut extra = goal_extra + (if ok < max_station_turn_cos { 30_000.0 } else { 0.0 });
                    if q.after >= 0 && q.after as u32 != v {
                        let turn = clamp_acos(dot(dir_of(world, u, v), dir_of(world, v, q.after as u32)));
                        extra += turn * turn * 20_000.0;
                    }
                    if g + extra < best_end_cost {
                        best_end_cost = g + extra;
                        best_end = he as i64;
                        best_suffix = None;
                    }
                }
                continue;
            }
            if let Some((suffix, j_extra)) = junction_goal.get(&v) {
                // Arrival at a junction: the branch joins the track facing on along it to the goal.
                let onward = dir_of(world, v, suffix[0]);
                let cos = dot(dir_of(world, u, v), onward);
                let last_from = if suffix.len() >= 2 { suffix[suffix.len() - 2] } else { v };
                let goal = suffix[suffix.len() - 1];
                let mut ok = cos >= max_station_turn_cos;
                if ok && q.after >= 0 && q.after as u32 != goal && dot(dir_of(world, last_from, goal), dir_of(world, goal, q.after as u32)) < 0.0 {
                    ok = false;
                }
                if !ok {
                    arrivals_refused += 1;
                } else {
                    let turn = clamp_acos(cos);
                    let mut extra = j_extra + turn * turn * TURN_COST_PER_RAD2 * cell_meters(world, paths, u, v);
                    if q.after >= 0 && q.after as u32 != goal {
                        let t2 = clamp_acos(dot(dir_of(world, last_from, goal), dir_of(world, goal, q.after as u32)));
                        extra += t2 * t2 * 20_000.0;
                    }
                    if g + extra < best_end_cost {
                        best_end_cost = g + extra;
                        best_end = he as i64;
                        best_suffix = Some(suffix.clone());
                    }
                }
                continue;
            }
            if world.rail_graph.rail_ring_dist[v as usize] == 0 {
                continue;
            }
            if legs.he_dir_x[h].is_nan() {
                legs.fill_he_dir(world, he, u, v);
            }
            let in_x = legs.he_dir_x[h];
            let in_y = legs.he_dir_y[h];
            let at_settlement = legs.settlement_cell_flag[v as usize] == 1;
            let limit = if at_settlement { max_station_turn_cos } else { max_turn_cos };
            let s0 = offs[v as usize];
            let e = offs[v as usize + 1];
            let turn_at = legs.turn_base[h] as i64 - s0 as i64;
            for he2 in s0..e {
                let h2 = he2 as usize;
                let w = ids[h2];
                legs.touch(w);
                if w != u && legs.dry_flag[w as usize] != 1 && !at_settlement {
                    // A bridge: from v over the water cell w to land x beyond, the span straight.
                    let ew = offs[w as usize + 1];
                    for hwx in offs[w as usize]..ew {
                        let x = ids[hwx as usize];
                        legs.touch(x);
                        if x == v || x == u || !cell_ok(world, q, x, &legs.goal_stamp, gen) || legs.dry_flag[x as usize] != 1 {
                            continue;
                        }
                        if world.rail_graph.has_node(x) && legs.goal_stamp[x as usize] != gen && legs.junction_stamp[x as usize] != gen {
                            continue;
                        }
                        let out_d = dir_of(world, v, x);
                        let cos_b = in_x * out_d[0] + in_y * out_d[1];
                        if cos_b < limit {
                            continue;
                        }
                        let span = {
                            let wr: &PlanWorld<'a> = world;
                            corridor.bridge_span_in(wr, |a, b| cell_meters(wr, paths, a, b), v, x)
                        };
                        let Some(span) = span else { continue };
                        if world.rail_graph.would_cross_existing(he2, v, w) || world.rail_graph.would_cross_existing(hwx, w, x) {
                            continue;
                        }
                        let turn = clamp_acos(cos_b);
                        let ng = g
                            + span.meters * RAILWAY_ENGINEERING_RULES.bridge_cost_factor
                            + (elev[x as usize] as f64 - elev[v as usize] as f64).abs() * RAILWAY_ENGINEERING_RULES.climb_cost_meters_per_meter
                            + turn * turn * TURN_COST_PER_RAD2 * span.meters;
                        let hx = hwx as usize;
                        if legs.leg_scratch_stamp[hx] == gen && legs.leg_scratch_g[hx] <= ng {
                            continue;
                        }
                        // The step onto the water is a waypoint of the path, never a state of its own.
                        if legs.leg_scratch_stamp[h2] != gen || legs.leg_scratch_g[h2] > g {
                            legs.leg_scratch_stamp[h2] = gen;
                            legs.leg_scratch_g[h2] = g;
                            legs.leg_scratch_prev[h2] = he as i32;
                        }
                        legs.leg_scratch_stamp[hx] = gen;
                        legs.leg_scratch_g[hx] = ng;
                        legs.leg_scratch_prev[hx] = he2 as i32;
                        let hx_h = heur.get(legs, x);
                        heap.push(hwx, ng + hx_h);
                    }
                    continue;
                }
                if w == u || !cell_ok(world, q, w, &legs.goal_stamp, gen) {
                    continue;
                }
                let ring_w = world.rail_graph.rail_ring_dist[w as usize];
                if ring_w == 0 && legs.goal_stamp[w as usize] != gen && legs.junction_stamp[w as usize] != gen {
                    continue;
                }
                // No running beside other track away from stations.
                if ring_w == 1 && world.rail_graph.station_ring[w as usize] != 1 && legs.end_zone_stamp[w as usize] != gen {
                    continue;
                }
                if legs.he_dir_x[h2].is_nan() {
                    legs.fill_he_dir(world, he2, v, w);
                }
                let cos = in_x * legs.he_dir_x[h2] + in_y * legs.he_dir_y[h2];
                if cos < limit {
                    continue;
                }
                let mut c = corridor.plain_step_cost_in(world, he2, w);
                if !c.is_finite() || world.rail_graph.would_cross_existing(he2, v, w) {
                    continue;
                }
                let ti = (turn_at + he2 as i64) as usize;
                let mut turn = legs.turn_of[ti];
                if turn.is_nan() {
                    turn = clamp_acos(cos);
                    legs.turn_of[ti] = turn;
                }
                c += turn * turn * TURN_COST_PER_RAD2 * world.he_metrics.dist_meters[h2] as f64;
                if world.rail_graph.rail_ring_dist[w as usize] <= 2 && world.rail_graph.station_ring[w as usize] != 1 && legs.goal_stamp[w as usize] != gen {
                    c *= PARALLEL_COST;
                }
                let ng = g + c;
                if legs.leg_scratch_stamp[h2] == gen && legs.leg_scratch_g[h2] <= ng {
                    continue;
                }
                legs.leg_scratch_stamp[h2] = gen;
                legs.leg_scratch_g[h2] = ng;
                legs.leg_scratch_prev[h2] = he as i32;
                let hw = heur.get(legs, w);
                heap.push(he2, ng + hw);
            }
        }
        legs.leg_stats = format!(
            "settled {}{}, starts {}, arrivals refused {}, closest {} km",
            number_to_string(settled),
            if settled > max_states { " (cap)" } else { "" },
            leg_starts,
            arrivals_refused,
            number_to_string(fmg_js::round(leg_closest / 750.0)),
        );
        if best_end < 0 {
            return None;
        }
        let mut out: Vec<u32> = Vec::new();
        let mut first = best_end;
        let mut he = best_end;
        while he >= 0 {
            out.push(ids[he as usize]);
            first = he;
            he = legs.leg_scratch_prev[he as usize] as i64;
        }
        match seed_prefix.get(&(first as u32)) {
            Some(prefix) => {
                for k in (0..prefix.len()).rev() {
                    out.push(prefix[k]);
                }
            }
            None => out.push(q.from),
        }
        out.reverse();
        if let Some(suffix) = best_suffix {
            out.extend_from_slice(&suffix);
        }
        // A leg visits no cell twice.
        let distinct: FxHashSet<u32> = out.iter().copied().collect();
        if distinct.len() != out.len() {
            return None;
        }
        Some(out)
    }
}
