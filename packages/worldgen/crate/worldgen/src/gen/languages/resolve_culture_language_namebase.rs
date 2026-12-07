//! Port of packages/generator/src/languages/resolve-culture-language-namebase.ts.
//!
//! Ported so far: `resolveCultureLanguageNamebase` (reached by the religions stage).
//! `resolveNamebaseById`, `buildCultureAdjacency`, `pickPaletteColor` are not yet ported.

use crate::core::{Namebase, WorldState};

/// `getBuiltInNamebase(id)` (namebases/clone-namebase.ts): the built-in namebase library is not
/// ported yet. Every world checked so far carries the namebases its cultures and languages name in
/// `state.namebases`, so this is unreached; it panics (as the TS throws for an unknown id) rather
/// than return a wrong namebase.
fn get_built_in_namebase(id: &str) -> Option<Namebase> {
    panic!("getBuiltInNamebase({id:?}): built-in namebases are not ported yet");
}

/// Resolves the Namebase for a culture by traversing `Culture -> primaryLanguageId -> Language ->
/// Namebase`, falling back to `culture.namebaseId` when `state.languages` is unseeded.
pub fn resolve_culture_language_namebase(state: &WorldState, culture_id: Option<u32>) -> Namebase {
    let culture = culture_id.and_then(|cid| state.cultures.iter().find(|c| c.id == cid));
    let mut nb_id: Option<&str> = culture.map(|c| c.namebase_id.as_str());
    if let Some(culture) = culture {
        if culture.primary_language_id > 0 && !state.languages.is_empty() {
            let lang = state.languages.iter().find(|l| l.id == culture.primary_language_id);
            if let Some(lang) = lang {
                if !lang.namebase_id.is_empty() {
                    nb_id = Some(lang.namebase_id.as_str());
                }
            }
        }
    }
    if let Some(nb_id) = nb_id.filter(|s| !s.is_empty()) {
        if let Some(from_state) = state.namebases.iter().find(|nb| nb.id == nb_id) {
            return from_state.clone();
        }
        if let Some(nb) = get_built_in_namebase(nb_id) {
            return nb;
        }
    }
    match state.namebases.first() {
        Some(nb) => nb.clone(),
        None => get_built_in_namebase("medieval-romance").unwrap(),
    }
}
