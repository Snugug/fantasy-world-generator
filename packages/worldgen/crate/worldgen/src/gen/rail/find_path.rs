//! Port of packages/generator/src/rail/find-path.ts.
//!
//! The turn-constrained search that finds one leg of a line over the mesh.

use super::dry_land::is_dry_land_cell;
use super::find_path_args::FindPathArgs;
use super::find_path_costs::{find_path_costs, find_path_options};
use super::graph::PlanarRailGraphState;
use super::rules::{COS_MAX_RUNNING, COS_MAX_STATION, COS_RELAXED_RUNNING, RAILWAY_ENGINEERING_RULES};
use super::search_types::{create_rail_search_scratch, grade_forbids, EngineeredPathResult, RailSearchOptions, RailSearchScratch, REFUSED};
use super::step_ground::{HalfEdgeMetrics, TunnelRules};
use crate::core::WorldState;
use crate::gen::det_math::det_acos;
use fmg_js::math::hypot2;
use rustc_hash::FxHashSet;

/// How a search ended: with an answer (a path or a give-up), or with every state settled.
enum SearchEnd {
    Done(Option<EngineeredPathResult>),
    Exhausted,
}

#[inline]
fn tunnel_of<'m>(m: &'m HalfEdgeMetrics, use_tunnel: bool) -> Option<&'m TunnelRules> {
    if use_tunnel {
        m.tunnel()
    } else {
        None
    }
}

/// `findEngineeredRailPath(state, heMetrics, startCell, goalCell, railState, settlementCells, opts = {}, relaxedTurnPass = false)`.
/// In the TS only `planPaths.routeLeg` calls it (and nothing calls routeLeg).
#[allow(clippy::too_many_arguments)]
pub fn find_engineered_rail_path(
    state: &WorldState,
    he_metrics: &mut HalfEdgeMetrics,
    start_cell: u32,
    goal_cell: u32,
    rail_state: &mut PlanarRailGraphState,
    settlement_cells: &FxHashSet<u32>,
    opts: &mut RailSearchOptions,
    relaxed_turn_pass: bool,
) -> Option<EngineeredPathResult> {
    let args = FindPathArgs { state, start_cell, goal_cell, settlement_cells, relaxed_turn_pass };
    let options_part = find_path_options(opts);
    if start_cell == goal_cell {
        return None;
    }
    if !is_dry_land_cell(state, start_cell) || (options_part.goals.is_none() && !is_dry_land_cell(state, goal_cell)) {
        return None;
    }
    // `opts.scratch ?? createRailSearchScratch(totalHalfEdges)`: the given scratch is taken out of
    // `opts` for the search and put back after it.
    let mut given = opts.scratch.take();
    let mut own: Option<RailSearchScratch> = None;
    let scratch: &mut RailSearchScratch = match given.as_deref_mut() {
        Some(s) => s,
        None => own.insert(create_rail_search_scratch(state.mesh.cell_neighbor_ids.len())),
    };
    let end = search(&args, he_metrics, rail_state, opts, scratch);
    opts.scratch = given;
    match end {
        SearchEnd::Done(r) => r,
        SearchEnd::Exhausted => {
            if !relaxed_turn_pass && opts.new_only != Some(true) {
                return find_engineered_rail_path(state, he_metrics, start_cell, goal_cell, rail_state, settlement_cells, opts, true);
            }
            None
        }
    }
}

fn search(
    args: &FindPathArgs,
    he_metrics: &mut HalfEdgeMetrics,
    rail_state: &mut PlanarRailGraphState,
    opts: &mut RailSearchOptions,
    scratch: &mut RailSearchScratch,
) -> SearchEnd {
    let state = args.state;
    let start_cell = args.start_cell;
    let settlement_cells = args.settlement_cells;
    let relaxed_turn_pass = args.relaxed_turn_pass;
    let options_part = find_path_options(opts);
    let mut costs = find_path_costs(args, &options_part, opts, rail_state, scratch);
    let mut reached: u32 = 0;
    let mut settled: u32 = 0;
    let mesh = &state.mesh;
    let goals = options_part.goals;
    let corridor = options_part.corridor;
    let area = options_part.area;
    let blocked_cell = opts.blocked_cell;
    let partners_at = opts.partners_at;
    let bent_through = opts.bent_through;
    let new_only = opts.new_only == Some(true);
    let use_tunnel = opts.tunnel;
    let total = costs.total_half_edges;
    let gen = costs.gen;
    let max_valid_code = costs.max_valid_code;
    let cos_max_running = *COS_MAX_RUNNING;
    let cos_max_station = *COS_MAX_STATION;
    let cos_relaxed_running = *COS_RELAXED_RUNNING;
    let s0 = mesh.cell_neighbor_offsets[start_cell as usize] as usize;
    let e0 = mesh.cell_neighbor_offsets[start_cell as usize + 1] as usize;
    for he in s0..e0 {
        let he32 = he as u32;
        let vd = he_metrics.ensure(he32);
        if vd == 0 || vd > max_valid_code {
            continue;
        }
        let nb = mesh.cell_neighbor_ids[he];
        if blocked_cell.is_some_and(|b| b[nb as usize] == 1) {
            continue;
        }
        if corridor.is_some_and(|c| c[nb as usize] != 1) {
            continue;
        }
        if area.is_some_and(|a| a[nb as usize] != 1) {
            continue;
        }
        let nb_target = costs.target_index(nb);
        if nb_target.is_some_and(|t| t != 0) {
            continue;
        }
        let behind = if nb_target == Some(0) { 1 } else { 0 };
        let nb_goal_price = goals.and_then(|g| g.get(&nb).copied());
        let mut turn_angle_rad = 0.0;
        if rail_state.built_half_edge[he] == 1 {
            if goals.is_some() || new_only {
                continue;
            }
        } else {
            if rail_state.has_node(nb) && !settlement_cells.contains(&nb) {
                continue;
            }
            let cos_turn = rail_state.admit_new_track(start_cell, nb, partners_at.and_then(|p| p.get(&start_cell)));
            if cos_turn == REFUSED {
                continue;
            }
            turn_angle_rad = det_acos(cos_turn);
            if settlement_cells.contains(&nb)
                && rail_state.admit_new_track(nb, start_cell, if nb_goal_price.is_some() { partners_at.and_then(|p| p.get(&nb)) } else { None })
                    == REFUSED
            {
                continue;
            }
            if grade_forbids(he_metrics, tunnel_of(he_metrics, use_tunnel), he32, -1, turn_angle_rad) {
                continue;
            }
            if rail_state.would_cross_existing(he32, start_cell, nb) {
                continue;
            }
        }

        let step_cost = costs.compute_step_cost(he_metrics, rail_state, settlement_cells, he32, start_cell, nb, turn_angle_rad, true);
        let sid = behind * total + he;
        scratch.stamp[sid] = gen;
        scratch.closed[sid] = 0;
        scratch.came_from[sid] = -1;
        scratch.g_score[sid] = step_cost;
        let h = match nb_goal_price {
            Some(p) => p,
            None => costs.heuristic(mesh, nb, behind),
        };
        costs.open.push(sid as u32, step_cost + h);
    }
    let allow_emergency_divide = costs.allow_emergency_divide;
    let target_count = costs.target_count;
    let elevation = &state.cells.elevation_meters;
    let max_pass = RAILWAY_ENGINEERING_RULES.max_pass_elev_meters;
    while costs.open.size() > 0 {
        let (sid_in32, top_key) = costs.open.pop().unwrap();
        let sid_in = sid_in32 as usize;
        let he_in = sid_in % total;
        let behind = (sid_in - he_in) / total;
        if scratch.stamp[sid_in] == gen && scratch.closed[sid_in] != 0 {
            continue;
        }
        if let Some(max_cost) = opts.max_cost {
            if top_key > max_cost {
                opts.reached = Some(reached);
                return SearchEnd::Done(None);
            }
        }
        scratch.stamp[sid_in] = gen;
        scratch.closed[sid_in] = 1;
        if behind as u32 > reached {
            reached = behind as u32;
        }
        settled += 1;
        if let Some(max_settled) = opts.max_settled {
            if settled > max_settled {
                opts.reached = Some(reached);
                opts.settled = Some(settled);
                return SearchEnd::Done(None);
            }
        }

        let prev = he_metrics.origin[he_in];
        let cur = mesh.cell_neighbor_ids[he_in];
        let cur_g = scratch.g_score[sid_in];

        let at_goal = match goals {
            Some(g) => g.contains_key(&cur),
            None => behind == target_count,
        };
        if at_goal {
            let mut rev: Vec<u32> = vec![cur];
            let mut step: i64 = sid_in as i64;
            while step != -1 {
                let st = step as usize;
                rev.push(he_metrics.origin[st % total]);
                step = if scratch.stamp[st] == gen { scratch.came_from[st] as i64 } else { -1 };
            }
            rev.reverse();
            opts.settled = Some(settled);
            return SearchEnd::Done(Some(EngineeredPathResult { path: rev, cost: cur_g }));
        }

        let v1x = rail_state.node_nx(cur) - rail_state.node_nx(prev);
        let v1y = rail_state.node_ny(cur) - rail_state.node_ny(prev);
        let l1 = hypot2(v1x, v1y);
        let in_shared = rail_state.built_half_edge[he_in] == 1;
        let cur_is_station = settlement_cells.contains(&cur);

        let s = mesh.cell_neighbor_offsets[cur as usize] as usize;
        let e = mesh.cell_neighbor_offsets[cur as usize + 1] as usize;
        for he_out in s..e {
            let he_out32 = he_out as u32;
            let vd_out = he_metrics.ensure(he_out32);
            if vd_out == 0 || vd_out > max_valid_code {
                continue;
            }
            let nb = mesh.cell_neighbor_ids[he_out];
            if nb == prev {
                continue;
            }
            if corridor.is_some_and(|c| c[nb as usize] != 1) {
                continue;
            }
            if area.is_some_and(|a| a[nb as usize] != 1) {
                continue;
            }
            // The calls are taken in order, each once.
            let nb_target = costs.target_index(nb);
            if nb_target.is_some_and(|t| t != behind) {
                continue;
            }
            let behind_out = if nb_target.is_none() { behind } else { behind + 1 };
            let sid_out = behind_out * total + he_out;
            if scratch.stamp[sid_out] == gen && scratch.closed[sid_out] != 0 {
                continue;
            }
            if blocked_cell.is_some_and(|b| b[nb as usize] == 1) {
                continue;
            }

            let out_shared = rail_state.built_half_edge[he_out] == 1;
            if (goals.is_some() || new_only) && out_shared {
                continue;
            }
            let nb_goal_price = goals.and_then(|g| g.get(&nb).copied());

            // Ban multi-hundred-mile mountain tunnels: a >1650m base-tunnel saddle may never span consecutive unshared cells.
            if !out_shared
                && !(relaxed_turn_pass && allow_emergency_divide)
                && elevation[cur as usize] as f64 > max_pass
                && elevation[nb as usize] as f64 > max_pass
            {
                continue;
            }

            let v2x = rail_state.node_nx(nb) - rail_state.node_nx(cur);
            let v2y = rail_state.node_ny(nb) - rail_state.node_ny(cur);
            let l2 = hypot2(v2x, v2y);
            let mut cos_turn = 1.0;
            if l1 > 1e-12 && l2 > 1e-12 {
                cos_turn = fmg_js::max(-1.0, fmg_js::min(1.0, (v1x * v2x + v1y * v2y) / (l1 * l2)));
            }

            let both_shared = in_shared && out_shared;

            // Tracks meet only at stations.
            if !out_shared {
                if rail_state.has_node(nb) && !settlement_cells.contains(&nb) {
                    continue;
                }
                if in_shared && !cur_is_station {
                    continue;
                }
            }

            if cur_is_station {
                // A station is a point on the line, not a corner.
                let limit = if bent_through.is_some_and(|b| b.contains(&cur)) { cos_max_running } else { cos_max_station };
                if !in_shared && !out_shared && cos_turn < limit {
                    continue;
                }
                if !out_shared {
                    let admitted = rail_state.admit_new_track(cur, nb, if in_shared { partners_at.and_then(|p| p.get(&cur)) } else { None });
                    if admitted == REFUSED {
                        continue;
                    }
                    if in_shared {
                        cos_turn = admitted;
                    }
                }
            } else {
                // Forbid 1-cell switchback spikes on unshared or countryside transitions
                let d_prev_nb = hypot2(rail_state.node_nx(nb) - rail_state.node_nx(prev), rail_state.node_ny(nb) - rail_state.node_ny(prev));
                if !both_shared && d_prev_nb < 0.90 * fmg_js::max(l1, l2) {
                    continue;
                }
                // New track never doubles back at a hairpin; track already built is ridden as it lies.
                if !both_shared && cos_turn < (if relaxed_turn_pass { cos_relaxed_running } else { cos_max_running }) {
                    continue;
                }
            }

            let turn_angle_rad = det_acos(cos_turn);
            if !out_shared {
                if settlement_cells.contains(&nb)
                    && rail_state.admit_new_track(nb, cur, if nb_goal_price.is_some() { partners_at.and_then(|p| p.get(&nb)) } else { None })
                        == REFUSED
                {
                    continue;
                }
                let he_before = if in_shared { -1 } else { he_in as i32 };
                if grade_forbids(he_metrics, tunnel_of(he_metrics, use_tunnel), he_out32, he_before, turn_angle_rad) {
                    continue;
                }
            }
            if rail_state.would_cross_existing(he_out32, cur, nb) {
                continue;
            }

            let tentative_g =
                cur_g + costs.compute_step_cost(he_metrics, rail_state, settlement_cells, he_out32, cur, nb, turn_angle_rad, cur_is_station);
            let best_out_g = if scratch.stamp[sid_out] == gen { scratch.g_score[sid_out] } else { f64::INFINITY };
            if tentative_g < best_out_g {
                scratch.stamp[sid_out] = gen;
                scratch.closed[sid_out] = 0;
                scratch.came_from[sid_out] = sid_in as i32;
                scratch.g_score[sid_out] = tentative_g;
                let h = match nb_goal_price {
                    Some(p) => p,
                    None => costs.heuristic(mesh, nb, behind_out),
                };
                costs.open.push(sid_out as u32, tentative_g + h);
            }
        }
    }
    opts.reached = Some(reached);
    SearchEnd::Exhausted
}
