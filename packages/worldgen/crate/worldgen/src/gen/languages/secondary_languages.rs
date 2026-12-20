//! Assigns secondary languages to minor cultures from neighbouring major living languages.

use super::retain_with_ancestors::SeedLanguagesRetainWithAncestors;
use crate::core::{LanguageStatus, WorldState};

/// Assigns a secondary language to each unpinned minor culture from its strongest neighbouring major culture.
pub fn assign_secondary_languages(state: &mut WorldState, rw: SeedLanguagesRetainWithAncestors) {
    let SeedLanguagesRetainWithAncestors { culture_adj, culture_by_id, lang_by_id, languages } = rw;
    for ci in 0..state.cultures.len() {
        let c = &state.cultures[ci];
        if c.pinned {
            continue;
        }
        if c.expansionism >= 1.0 {
            continue;
        }
        let Some(nbs) = culture_adj.get(&c.id) else {
            continue;
        };
        if nbs.is_empty() {
            continue;
        }
        // `for (const nbId of nbs)` iterates a JS Set in insertion order; the choice below is a
        // total order (expansionism, then id), so the iteration order does not matter.
        let mut best_major: Option<usize> = None;
        for nb_id in nbs {
            let Some(&nbi) = culture_by_id.get(nb_id) else {
                continue;
            };
            let nb = &state.cultures[nbi];
            if nb.primary_language_id == c.primary_language_id {
                continue;
            }
            if nb.expansionism < 1.0 {
                continue;
            }
            let Some(&li) = lang_by_id.get(&nb.primary_language_id) else {
                continue;
            };
            if languages[li].status != LanguageStatus::Living {
                continue;
            }
            let better = match best_major {
                None => true,
                Some(bi) => {
                    let b = &state.cultures[bi];
                    nb.expansionism > b.expansionism || (nb.expansionism == b.expansionism && nb.id < b.id)
                }
            };
            if better {
                best_major = Some(nbi);
            }
        }
        match best_major {
            Some(bi) => {
                let lid = state.cultures[bi].primary_language_id;
                state.cultures[ci].secondary_language_ids = Some(vec![lid]);
            }
            None => state.cultures[ci].secondary_language_ids = None,
        }
    }
    state.languages = languages;
}
