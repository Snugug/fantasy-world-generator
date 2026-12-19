//! Port of packages/generator/src/languages/seed-languages.ts.
//!
//! (`seedLanguagesCultures` in cultures.ts only reads `state.cultures`; it is inlined here.)

use super::retain_with_ancestors::seed_languages_retain_with_ancestors;
use super::secondary_languages::assign_secondary_languages;
use crate::core::WorldState;

/// Phase A (Stage 4): Seeds first-class `Language` trees (living languages, regional/cultural
/// dialects, and classical liturgical parent tongues) right after `generateCultures` and links
/// every `Culture.primaryLanguageId` (plus optional border-contact `secondaryLanguageIds`).
pub fn seed_languages(state: &mut WorldState) {
    if state.cultures.is_empty() {
        state.languages.retain(|l| l.pinned);
        return;
    }
    let retain_with_ancestors_part = seed_languages_retain_with_ancestors(state);
    assign_secondary_languages(state, retain_with_ancestors_part);
}
