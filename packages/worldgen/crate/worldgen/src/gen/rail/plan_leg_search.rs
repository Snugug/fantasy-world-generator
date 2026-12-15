//! Port of packages/generator/src/rail/plan-leg-search.ts.
//!
//! One leg searched anew: its start and goal sectors, the track it may share, and the searches tried
//! in turn.

use crate::gen::det_math::det_cos;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_leg_search_seed::{cell_ok, clamp_acos, seed_leg_search, Heur};
use crate::gen::rail::plan_legs::{admit_with, dir_of, dot, LegQuery, PARALLEL_COST, TURN_COST_PER_RAD2};
use crate::gen::rail::plan_paths::cell_meters;
use crate::gen::rail::plan_world::PlanWorld;
use crate::gen::rail::rules::{COS_MAX_RUNNING, COS_MAX_STATION, DEG_TO_RAD, RAILWAY_ENGINEERING_RULES};
use crate::gen::rail::search_types::REFUSED;
use fmg_js::num::number_to_string;

/// `planLegSearch`'s part (no state of its own).
#[derive(Default)]
pub struct PlanLegSearch {}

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
        let gen = legs.leg_gen;
        for (&goal, &extra) in q.goals.iter() {
            legs.goal_stamp[goal as usize] = gen;
            legs.goal_extra[goal as usize] = extra;
        }
        legs.touch(q.from);
        for &goal in q.goals.keys() {
            legs.touch(goal);
        }
        legs.leg_heap.reset(ids.len());
        let mut leg_closest = f64::INFINITY;
        let mut arrivals_refused: u32 = 0;
        let goal_cells: Vec<u32> = q.goals.keys().copied().collect();
        let single_goal = if goal_cells.len() == 1 {
            let g0 = goal_cells[0] as usize;
            Some((mesh.cell_lon[g0] as f64, mesh.cell_lat[g0] as f64))
        } else {
            None
        };
        let cos_lat = det_cos(mesh.cell_lat[q.from as usize] as f64 * DEG_TO_RAD);
        let heur = Heur { mesh, goal_cells: &goal_cells, single_goal, cos_lat, scale: km_per_deg * 1000.0 * 0.75, gen };

        let seeded = seed_leg_search(mesh, world, legs, corridor, paths, q, &heur, &goal_cells, max_station_turn_cos);
        let leg_starts = seeded.leg_starts;
        let seed_prefix = seeded.seed_prefix;
        let junction_goal = seeded.junction_goal;
        let has_junction_goals = !junction_goal.is_empty();

        let max_states = q.max_states.unwrap_or(120_000.0);
        let mut settled: f64 = 0.0;
        let mut best_end: i64 = -1;
        let mut best_end_cost = f64::INFINITY;
        let mut best_suffix: Option<Vec<u32>> = None;
        while let Some((he, top_key)) = legs.leg_heap.pop() {
            let h = he as usize;
            let g = legs.leg_scratch_g[h];
            let v = ids[h];
            let hv = heur.get(legs, v);
            if top_key - hv > g + 1e-6 {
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
            if hv < leg_closest {
                leg_closest = hv;
            }
            if legs.goal_stamp[v as usize] == gen {
                let goal_extra = legs.goal_extra[v as usize];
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
            if has_junction_goals && legs.junction_stamp[v as usize] == gen {
                if let Some((suffix, j_extra)) = junction_goal.get(&v) {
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
                        if legs.leg_scratch_stamp[h2] != gen || legs.leg_scratch_g[h2] > g {
                            legs.leg_scratch_stamp[h2] = gen;
                            legs.leg_scratch_g[h2] = g;
                            legs.leg_scratch_prev[h2] = he as i32;
                        }
                        legs.leg_scratch_stamp[hx] = gen;
                        legs.leg_scratch_g[hx] = ng;
                        legs.leg_scratch_prev[hx] = he2 as i32;
                        let hx_h = heur.get(legs, x);
                        legs.leg_heap.push_min(hwx, ng + hx_h);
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
                if ring_w <= 2 && world.rail_graph.station_ring[w as usize] != 1 && legs.goal_stamp[w as usize] != gen {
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
                legs.leg_heap.push_min(he2, ng + hw);
            }
        }
        if best_end < 0 {
            legs.leg_stats = format!(
                "settled {}{}, starts {}, arrivals refused {}, closest {} km",
                number_to_string(settled),
                if settled > max_states { " (cap)" } else { "" },
                leg_starts,
                arrivals_refused,
                number_to_string(fmg_js::round(leg_closest / 750.0)),
            );
            return None;
        }
        let mut out: Vec<u32> = Vec::with_capacity(64);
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
        // A leg visits no cell twice (O(L) stamped check, zero HashSet allocation).
        legs.leg_distinct_gen = legs.leg_distinct_gen.wrapping_add(1);
        if legs.leg_distinct_gen == 0 {
            legs.leg_distinct_stamp.fill(0);
            legs.leg_distinct_gen = 1;
        }
        let dgen = legs.leg_distinct_gen;
        for &c in &out {
            if legs.leg_distinct_stamp[c as usize] == dgen {
                return None;
            }
            legs.leg_distinct_stamp[c as usize] = dgen;
        }
        Some(out)
    }
}
