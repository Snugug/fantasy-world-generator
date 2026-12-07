//! Port of packages/generator/src/cultures/generate-cultures.ts.

use super::alloc_culture_id::cultures_alloc_culture_id;
use super::culture_by_id::cultures_culture_by_id;
use super::final_subsumed::cultures_final_subsumed;
use super::pinned_cultures::cultures_pinned_cultures;
use super::slot_counts::cultures_slot_counts;
use crate::core::WorldState;

/// Phase A (Stage 4): Generates macro Architectural Spheres, Epoch 0 extinct precursors with
/// Ward-Perkins survival gradients, Epoch 1 living cultures / conquest waves / refugia / subsumption,
/// living-first 16-slot palette colors, `seedLanguages`, and Markov in-world ethnonyms.
pub fn generate_cultures(state: &mut WorldState) {
    let mut pinned_cultures_part = cultures_pinned_cultures(state);
    if pinned_cultures_part.dry_land_count == 0 {
        state.architectural_spheres = Some(Vec::new());
        state.cultures = std::mem::take(&mut pinned_cultures_part.pinned_cultures);
        return;
    }
    let mut alloc_culture_id_part = cultures_alloc_culture_id(state, &mut pinned_cultures_part);
    let culture_by_id_part = cultures_culture_by_id(state, &mut pinned_cultures_part, &mut alloc_culture_id_part);
    let mut final_subsumed_part =
        cultures_final_subsumed(state, &pinned_cultures_part, &mut alloc_culture_id_part, &culture_by_id_part);
    cultures_slot_counts(state, &mut pinned_cultures_part, &mut alloc_culture_id_part, &mut final_subsumed_part);
}
