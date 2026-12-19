//! Resolve culture language namebase helpers (`resolve_culture_language_namebase`, `resolve_namebase_by_id`, `build_culture_adjacency`) for languages.

use crate::core::{Namebase, WorldState, LANGUAGE_PALETTE};
use crate::gen::namebases::get_built_in_namebase;
use rustc_hash::{FxHashMap, FxHashSet};

/// `resolveCultureLanguageNamebase`: `Culture -> primaryLanguageId -> Language -> Namebase`, falling
/// back to `culture.namebaseId`. (`getBuiltInNamebase` never throws, so its `catch` is unreachable.)
pub fn resolve_culture_language_namebase(state: &WorldState, culture_id: Option<u32>) -> &Namebase {
    let culture = culture_id.and_then(|id| state.cultures.iter().find(|c| c.id == id));
    let mut nb_id: Option<&str> = culture.map(|c| c.namebase_id.as_str());
    if let Some(culture) = culture {
        if culture.primary_language_id > 0 && !state.languages.is_empty() {
            if let Some(lang) = state.languages.iter().find(|l| l.id == culture.primary_language_id) {
                if !lang.namebase_id.is_empty() {
                    nb_id = Some(lang.namebase_id.as_str());
                }
            }
        }
    }
    if let Some(nb_id) = nb_id.filter(|s| !s.is_empty()) {
        if let Some(from_state) = state.namebases.iter().find(|nb| nb.id == nb_id) {
            return from_state;
        }
        return get_built_in_namebase(nb_id);
    }
    state.namebases.first().unwrap_or_else(|| get_built_in_namebase("medieval-romance"))
}

/// `resolveNamebaseById` (languages copy).
pub fn resolve_namebase_by_id<'a>(state: &'a WorldState, namebase_id: &str) -> &'a Namebase {
    if let Some(m) = state.namebases.iter().find(|nb| nb.id == namebase_id) {
        return m;
    }
    get_built_in_namebase(namebase_id)
}

/// `buildCultureAdjacency`.
pub fn build_culture_adjacency(state: &WorldState) -> FxHashMap<u32, FxHashSet<u32>> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let mut adj: FxHashMap<u32, FxHashSet<u32>> = FxHashMap::default();
    let n = mesh.cell_count as usize;
    for c in 0..n {
        let cid = cells.culture_id[c] as u32;
        if cid == 0 {
            continue;
        }
        let set = adj.entry(cid).or_default();
        let start = mesh.cell_neighbor_offsets[c] as usize;
        let end = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in start..end {
            let nb_cid = cells.culture_id[mesh.cell_neighbor_ids[i] as usize] as u32;
            if nb_cid > 0 && nb_cid != cid {
                set.insert(nb_cid);
            }
        }
    }
    adj
}

/// `pickPaletteColor`.
pub fn pick_palette_color(used_counts: &mut [i32], seed_offset: usize) -> &'static str {
    let len = LANGUAGE_PALETTE.len();
    let mut best_idx = seed_offset % len;
    let mut best_count = used_counts[best_idx];
    for i in 0..len {
        let idx = (seed_offset + i) % len;
        if used_counts[idx] < best_count {
            best_count = used_counts[idx];
            best_idx = idx;
        }
    }
    used_counts[best_idx] += 1;
    LANGUAGE_PALETTE[best_idx]
}
