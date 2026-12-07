//! Port of packages/generator/src/cultures/slot-counts.ts.

use super::alloc_culture_id::CulturesAllocCultureId;
use super::build_architectural_spheres::pick_palette_color_for_culture;
use super::final_subsumed::CulturesFinalSubsumed;
use super::pinned_cultures::CulturesPinnedCultures;
use super::score_style_ecological_fit::resolve_namebase_by_id;
use crate::core::{Culture, WorldState, CULTURE_PALETTE};
use crate::gen::languages::seed_languages;
use crate::gen::naming::{generate_culture_ethnonym, CultureEthnonymOptions, NameSet};
use rustc_hash::{FxHashMap, FxHashSet};

/// Part of `generateCultures`: `slotCounts`, `assignedColorById`, `emptySet`, `nonLivingAll`,
/// `usedNames`, `languageNames`.
pub fn cultures_slot_counts(
    state: &mut WorldState,
    pc: &mut CulturesPinnedCultures,
    ac: &mut CulturesAllocCultureId,
    fs: &mut CulturesFinalSubsumed,
) {
    let n = pc.n;
    {
        let mesh = &state.mesh;
        let cells = &state.cells;
        for c in 0..n {
            if pc.dry_land_mask[c] == 0 {
                continue;
            }
            let cid = cells.culture_id[c] as u32;
            if !fs.living_id_set.contains(&cid) {
                continue;
            }
            let set = fs.living_adj.entry(cid).or_default();
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb_cid = cells.culture_id[mesh.cell_neighbor_ids[i] as usize] as u32;
                if nb_cid != cid && fs.living_id_set.contains(&nb_cid) {
                    set.insert(nb_cid);
                }
            }
        }
    }
    let mut slot_counts = [0i32; CULTURE_PALETTE.len()];
    let mut assigned_color_by_id: FxHashMap<u32, String> = FxHashMap::default();
    for &ci in &fs.all_cultures {
        let c = &ac.arena[ci];
        if !c.pinned {
            continue;
        }
        let lower = c.color_hex.to_lowercase();
        assigned_color_by_id.insert(c.id, lower.clone());
        if let Some(idx) = CULTURE_PALETTE.iter().position(|h| h.to_lowercase() == lower) {
            slot_counts[idx] += 1;
        }
    }
    for i in 0..fs.final_living.len() {
        let ci = fs.final_living[i];
        if ac.arena[ci].pinned {
            continue;
        }
        let mut nb_colors: FxHashSet<String> = FxHashSet::default();
        if let Some(adj) = fs.living_adj.get(&ac.arena[ci].id) {
            for nb_id in adj {
                if let Some(col) = assigned_color_by_id.get(nb_id) {
                    if !col.is_empty() {
                        nb_colors.insert(col.clone());
                    }
                }
            }
        }
        let color = pick_palette_color_for_culture(&nb_colors, &mut slot_counts, i).to_string();
        ac.arena[ci].color_hex = color;
        assigned_color_by_id.insert(ac.arena[ci].id, ac.arena[ci].color_hex.to_lowercase());
    }
    let empty_set: FxHashSet<String> = FxHashSet::default();
    let non_living_all: Vec<usize> = fs.final_subsumed.iter().chain(fs.final_extinct.iter()).copied().collect();
    for (i, &ci) in non_living_all.iter().enumerate() {
        if ac.arena[ci].pinned {
            continue;
        }
        ac.arena[ci].color_hex =
            pick_palette_color_for_culture(&empty_set, &mut slot_counts, fs.final_living.len() + i).to_string();
    }
    // 6. Seed languages first (uses namebaseId/status/cultureType, never culture.name), then generate Markov ethnonyms
    let mut slots: Vec<Option<Culture>> = std::mem::take(&mut ac.arena).into_iter().map(Some).collect();
    state.cultures = fs.all_cultures.iter().map(|&ci| slots[ci].take().expect("culture listed twice")).collect();
    seed_languages(state);
    let mut used_names: NameSet =
        state.cultures.iter().filter(|c| c.pinned && !c.name.is_empty()).map(|c| c.name.clone()).collect();
    let language_names: NameSet = state.languages.iter().map(|l| l.name.clone()).collect();
    for i in 0..state.cultures.len() {
        if state.cultures[i].pinned && !state.cultures[i].name.is_empty() {
            continue;
        }
        let base = resolve_namebase_by_id(state, &state.cultures[i].namebase_id).clone();
        let culture_type = state.cultures[i].culture_type;
        let name = generate_culture_ethnonym(
            &base,
            culture_type,
            &mut pc.name_rng,
            &mut used_names,
            &CultureEthnonymOptions { avoid_names: Some(&language_names), ..Default::default() },
        );
        state.cultures[i].name = name;
    }
}
