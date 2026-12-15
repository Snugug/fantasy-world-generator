//! Public entry point (`find_engineered_rail_path`) for engineered rail A*.

use super::dry_land::is_dry_land_cell;
use super::find_path::{search, SearchEnd};
use super::find_path_args::FindPathArgs;
use super::find_path_costs::find_path_options;
use super::graph::PlanarRailGraphState;
use super::search_types::{
    create_rail_search_scratch, EngineeredPathResult, RailSearchOptions, RailSearchScratch,
};
use super::step_ground::HalfEdgeMetrics;
use crate::core::WorldState;
use rustc_hash::FxHashSet;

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

