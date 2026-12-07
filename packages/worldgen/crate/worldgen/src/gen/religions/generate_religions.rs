//! Port of packages/generator/src/religions/generate-religions.ts.

use super::assign_state_religions::assign_state_religions;
use super::project_religions_to_cells::{project_religions_to_cells, run_spread_and_finalize};
use super::seed_founding_religions::seed_founding_religions;
use crate::core::{create_prng, derive_seed, WorldState};
use crate::gen::settlement_graph::build_settlement_graph;

/// Generates religions, state religions, settlement compositions, emergent schisms & syncretic
/// branches, holy sites, pilgrimage traffic, and cell projections on Phase 1 routes.
pub fn generate_religions(state: &mut WorldState) {
    if state.settlements.is_empty() {
        state.religions.retain(|r| r.pinned);
        project_religions_to_cells(state);
        return;
    }

    let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:religions"));
    let graph = build_settlement_graph(state, false);
    state.religions = seed_founding_religions(state, &graph, &mut rng);
    let religions = std::mem::take(&mut state.religions);
    assign_state_religions(state, &religions, &graph, &mut rng);
    state.religions = religions;
    run_spread_and_finalize(state, &graph, true, &mut rng);
}

/// Recomputes religious spread, holy sites, pilgrimage, and cell projections from the current
/// `state.religions` without spawning extra faiths (full `generate_religions` when there are none).
pub fn recompute_religions(state: &mut WorldState) {
    if state.religions.is_empty() {
        generate_religions(state);
        return;
    }
    let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:religions:recompute"));
    let graph = build_settlement_graph(state, false);
    let religions = std::mem::take(&mut state.religions);
    assign_state_religions(state, &religions, &graph, &mut rng);
    state.religions = religions;
    run_spread_and_finalize(state, &graph, false, &mut rng);
}
