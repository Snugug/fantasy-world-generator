//! Port of packages/generator/src/cultures/generate-cultures.ts.

use super::color_and_name_cultures::color_and_name_cultures;
use super::conquest_waves::run_conquest_waves;
use super::culture_stage_setup::set_up_culture_stage;
use super::final_cultures::sort_final_cultures;
use super::found_living_cultures::{found_living_cultures, place_minority_origins};
use super::plan_peoples::plan_peoples;
use super::settle_early_peoples::settle_early_peoples;
use crate::core::WorldState;

/// Phase A (Stage 4): Generates macro Architectural Spheres, Epoch 0 extinct precursors with
/// Ward-Perkins survival gradients, Epoch 1 living cultures / conquest waves / refugia / subsumption,
/// living-first 16-slot palette colors, `seedLanguages`, and Markov in-world ethnonyms.
pub fn generate_cultures(state: &mut WorldState) {
    let mut stage = set_up_culture_stage(state);
    if stage.dry_land_count == 0 {
        state.architectural_spheres = Some(Vec::new());
        state.cultures = std::mem::take(&mut stage.pinned_cultures);
        return;
    }
    let mut plan = plan_peoples(state, &mut stage);
    place_minority_origins(state, &mut plan);
    found_living_cultures(state, &mut stage, &mut plan);
    let early = settle_early_peoples(state, &stage, &plan);
    run_conquest_waves(state, &stage, &mut plan, &early);
    let mut final_cultures = sort_final_cultures(state, &stage, &plan);
    color_and_name_cultures(state, &mut stage, &mut plan, &mut final_cultures);
}
