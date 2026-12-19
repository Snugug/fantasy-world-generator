//! Cultural naming for rivers, waterfalls, and volcanoes after polity/culture spread.

use super::name_lakes::assign_geomorphic_lake_names;
use super::try_place_capital::first_living_culture_id;
use crate::core::{create_prng, derive_seed, Settlement, WaterfallKind, WorldState};
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_polity_name::to_roman, generate_river_name, generate_volcano_name, NameSet};
use rustc_hash::FxHashMap;

/// Assign culturally matched Markov river names post-culture spread using a decoupled PRNG
fn assign_river_names(state: &mut WorldState, world_seed: u32) {
    let mut river_rng = create_prng(derive_seed(world_seed as f64, "stage:river-names"));
    let mut used_river_names: NameSet = state.rivers.iter().filter(|r| r.pinned).map(|r| r.name.clone()).collect();
    for ri in 0..state.rivers.len() {
        let river = &state.rivers[ri];
        if river.pinned || river.coordinates.len() < 2 {
            continue;
        }
        let len = river.coordinates.len();
        let sample_idx = if len >= 4 { len - 4 } else { 0 };
        let river_cell = state.mesh.nearest_cell(river.coordinates[sample_idx] as f64, river.coordinates[sample_idx + 1] as f64, 0);
        let mut culture_id = state.cells.culture_id[river_cell] as u32;
        if culture_id == 0 {
            let mid_idx = (len / 4) * 2;
            let mid_cell = state.mesh.nearest_cell(river.coordinates[mid_idx] as f64, river.coordinates[mid_idx + 1] as f64, river_cell);
            culture_id = state.cells.culture_id[mid_cell] as u32;
        }
        if culture_id == 0 {
            culture_id = first_living_culture_id(state);
        }
        let name = generate_river_name(
            resolve_culture_language_namebase(state, Some(culture_id)),
            &mut river_rng,
            Some(&mut used_river_names),
        );
        state.rivers[ri].name = name;
    }
}

/// Sync waterfall names to their parent river's culturally assigned name (deduplicated).
/// Process downstream-most falls FIRST (`vertex_index` descending per river) so when a river
/// has two falls of the same kind, the UPSTREAM one is always named "Upper <River> Falls"!
fn assign_waterfall_names(state: &mut WorldState) {
    if let Some(ref mut waterfalls) = state.waterfalls {
        let mut river_name_by_id: FxHashMap<u32, String> = FxHashMap::default();
        for r in &state.rivers {
            river_name_by_id.insert(r.id, r.name.clone());
        }
        let mut order: Vec<usize> = (0..waterfalls.len()).collect();
        order.sort_by(|&a, &b| {
            waterfalls[a]
                .river_id
                .cmp(&waterfalls[b].river_id)
                .then_with(|| waterfalls[b].vertex_index.cmp(&waterfalls[a].vertex_index))
        });
        let mut used_wf: NameSet = NameSet::default();
        for idx in order {
            let wf = &mut waterfalls[idx];
            let base = river_name_by_id
                .get(&wf.river_id)
                .map(|s| s.trim_end_matches(" River").trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "High".to_string());
            let suffix = match wf.kind {
                WaterfallKind::Cataract => "Cataract",
                WaterfallKind::Plunge => "Falls",
                WaterfallKind::Cascade => "Cascades",
                WaterfallKind::Rapids => "Rapids",
            };
            let mut cand = format!("{base} {suffix}");
            if used_wf.contains(&cand) {
                let mut n_idx = 2usize;
                while used_wf.contains(&format!("Upper {base} {suffix}")) && n_idx == 2 {
                    n_idx += 1;
                }
                cand = if n_idx == 2 {
                    format!("Upper {base} {suffix}")
                } else {
                    format!("{base} {suffix} {}", to_roman(n_idx as f64))
                };
            }
            used_wf.insert(cand.clone());
            wf.name = cand;
        }
    }
}

/// Assign culturally matched Markov volcano names post-culture spread using a decoupled PRNG:
/// by the culture of the volcano's cell, of a neighbouring cell or of the nearest settlement.
fn assign_volcano_names(state: &mut WorldState, settlements: &[Settlement], n: usize, world_seed: u32) {
    let mut volcano_rng = create_prng(derive_seed(world_seed as f64, "stage:volcano-names"));
    let mut used_volcano_names: NameSet = NameSet::default();
    let fallback_volcano_culture_id = first_living_culture_id(state);
    for vi in 0..state.volcanoes.len() {
        let volcano = &state.volcanoes[vi];
        let vc = volcano.cell_id as usize;
        let mut culture_id: u32 = if vc < n { state.cells.culture_id[vc] as u32 } else { 0 };
        if culture_id == 0 && vc < n {
            let s = state.mesh.cell_neighbor_offsets[vc] as usize;
            let e = state.mesh.cell_neighbor_offsets[vc + 1] as usize;
            for i in s..e {
                let nb = state.mesh.cell_neighbor_ids[i] as usize;
                let nb_culture = state.cells.culture_id[nb] as u32;
                if nb_culture > 0 {
                    culture_id = nb_culture;
                    break;
                }
            }
        }
        if culture_id == 0 && !settlements.is_empty() {
            let mut best_dist = f64::INFINITY;
            for s in settlements {
                let d = f64::powf(s.lon - volcano.lon, 2.0) + f64::powf(s.lat - volcano.lat, 2.0);
                if d < best_dist {
                    best_dist = d;
                    culture_id = s.culture_id;
                }
            }
        }
        if culture_id == 0 {
            culture_id = fallback_volcano_culture_id;
        }
        let kind = volcano.kind;
        let name = generate_volcano_name(
            resolve_culture_language_namebase(state, Some(culture_id)),
            kind,
            &mut volcano_rng,
            Some(&mut used_volcano_names),
        );
        state.volcanoes[vi].name = name;
    }
}

pub(crate) fn assign_river_waterfall_and_volcano_names(
    state: &mut WorldState,
    settlements: &[Settlement],
    n: usize,
    world_seed: u32,
) {
    assign_river_names(state, world_seed);
    assign_waterfall_names(state);
    assign_volcano_names(state, settlements, n, world_seed);
    // Assign culturally matched, geomorphic lake names (`Tarn` strictly for alpine <= 180 km² lakes).
    assign_geomorphic_lake_names(state, settlements, n, world_seed);
}
