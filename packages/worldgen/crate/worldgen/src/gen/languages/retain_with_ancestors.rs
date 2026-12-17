//! Port of packages/generator/src/languages/retain-with-ancestors.ts.
//!
//! The cultures are `state.cultures` (see `cultures.rs`); the TS's `Culture` references are indices
//! into it.

use super::resolve_culture_language_namebase::build_culture_adjacency;
use super::seed_tongues::{IdAllocator, LanguageSeeder};
use crate::core::{create_prng, derive_seed, Language, WorldState, LANGUAGE_PALETTE};
use crate::gen::naming::NameSet;
use rustc_hash::{FxHashMap, FxHashSet};

/// What `seedLanguagesRetainWithAncestors` hands on.
pub struct SeedLanguagesRetainWithAncestors {
    pub culture_adj: FxHashMap<u32, FxHashSet<u32>>,
    /// `cultureById`: culture id -> index into `state.cultures`.
    pub culture_by_id: FxHashMap<u32, usize>,
    /// `langById`: language id -> index into `languages`.
    pub lang_by_id: FxHashMap<u32, usize>,
    pub languages: Vec<Language>,
}

/// Retain explicitly pinned languages AND any language referenced by a pinned culture (plus ancestors).
fn retained_language_ids(state: &WorldState) -> FxHashSet<u32> {
    let prev_by_id: FxHashMap<u32, usize> = state.languages.iter().enumerate().map(|(i, l)| (l.id, i)).collect();
    let mut retained_ids: FxHashSet<u32> = FxHashSet::default();
    let langs = &state.languages;
    let mut retain_with_ancestors = |lid: Option<u32>| {
        let mut cur = lid;
        let mut guard = 0;
        while let Some(c) = cur {
            if !(c > 0 && guard < 12) || retained_ids.contains(&c) {
                break;
            }
            let Some(&li) = prev_by_id.get(&c) else {
                break;
            };
            retained_ids.insert(c);
            cur = langs[li].parent_language_id;
            guard += 1;
        }
    };
    for l in langs.iter().filter(|l| l.pinned) {
        retain_with_ancestors(Some(l.id));
    }
    for c in state.cultures.iter().filter(|c| c.pinned) {
        retain_with_ancestors(Some(c.primary_language_id));
        for &sid in c.secondary_language_ids.as_deref().unwrap_or(&[]) {
            retain_with_ancestors(Some(sid));
        }
    }
    retained_ids
}

/// The seeder holding the retained languages, their ids, names and palette colours reserved.
fn retain_languages(state: &WorldState, retained_ids: &FxHashSet<u32>) -> LanguageSeeder {
    let rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:languages:seed"));
    let ids = IdAllocator { next: 1, reserved: FxHashSet::default() };
    let mut seeder = LanguageSeeder { rng, ids, used_names: NameSet::default(), palette_counts: [0i32; LANGUAGE_PALETTE.len()], languages: Vec::new() };
    for l in state.languages.iter().filter(|l| retained_ids.contains(&l.id)) {
        seeder.languages.push(l.clone());
        seeder.ids.reserved.insert(l.id);
        seeder.used_names.insert(l.name.clone());
        let lower = l.color_hex.to_lowercase();
        if let Some(p_idx) = LANGUAGE_PALETTE.iter().position(|hex| hex.to_lowercase() == lower) {
            seeder.palette_counts[p_idx] += 1;
        }
    }
    seeder
}

/// Part of `seedLanguages`: `rng`, `prevById`, `retainedIds`, `retainWithAncestors`, `languages`,
/// `reservedIds` and what goes with them.
pub fn seed_languages_retain_with_ancestors(state: &mut WorldState) -> SeedLanguagesRetainWithAncestors {
    let retained_ids = retained_language_ids(state);
    let mut seeder = retain_languages(state, &retained_ids);
    let culture_adj = build_culture_adjacency(state);
    let retained_by_id: FxHashMap<u32, usize> = seeder.languages.iter().enumerate().map(|(i, l)| (l.id, i)).collect();
    seeder.seed_non_living(state, &retained_by_id);
    seeder.seed_living(state, &retained_by_id, &culture_adj);
    // Attach optional border-contact secondaryLanguageIds for minority cultures adjacent to major cultures
    let culture_by_id: FxHashMap<u32, usize> = state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let languages = seeder.languages;
    let lang_by_id: FxHashMap<u32, usize> = languages.iter().enumerate().map(|(i, l)| (l.id, i)).collect();
    SeedLanguagesRetainWithAncestors { culture_adj, culture_by_id, lang_by_id, languages }
}
