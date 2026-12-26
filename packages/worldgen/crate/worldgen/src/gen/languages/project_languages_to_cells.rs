//! Project languages to cells helpers (`project_languages_to_cells`, `generate_languages_spread`) for languages.

use super::assign_official_languages::{assign_liturgical_languages, assign_official_languages};
use super::compute_spoken_language_shares::compute_spoken_language_shares;
use super::language_cell_dijkstra::{
    build_settlement_language_csr, is_dry_cell, run_language_dijkstra, SettlementLanguageCsr,
};
use crate::core::{create_prng, derive_seed, WorldCells, WorldState, PIN_LANGUAGE};
use crate::gen::settlement_graph::build_settlement_graph;
use crate::jsb::{Uint16Array, Uint32Array, Uint8Array};

fn project_languages_without_settlements(cells: &mut WorldCells, n: usize, has_prev_csr: bool) {
    let mut new_offsets = vec![0u32; n + 1];
    let mut total_pinned = 0u32;
    for c in 0..n {
        let keep = is_dry_cell(cells, c) && (cells.pinned_mask[c] & PIN_LANGUAGE) != 0;
        if !keep {
            cells.language_id[c] = 0;
        } else if has_prev_csr {
            total_pinned += cells.language_share_offsets[c + 1] - cells.language_share_offsets[c];
        }
        new_offsets[c + 1] = total_pinned;
    }
    let mut new_ids = vec![0u16; total_pinned as usize];
    let mut new_weights = vec![0u8; total_pinned as usize];
    if total_pinned > 0 && has_prev_csr {
        for c in 0..n {
            let dst = new_offsets[c] as usize;
            let cnt = new_offsets[c + 1] as usize - dst;
            if cnt == 0 {
                continue;
            }
            let src = cells.language_share_offsets[c] as usize;
            for k in 0..cnt {
                new_ids[dst + k] = cells.language_share_ids[src + k];
                new_weights[dst + k] = cells.language_share_weights[src + k];
            }
        }
    }
    cells.language_share_offsets = Uint32Array::from(new_offsets);
    cells.language_share_ids = Uint16Array::from(new_ids);
    cells.language_share_weights = Uint8Array::from(new_weights);
}

fn nearest_settlement_idx(lon: f64, lat: f64, s_lon: &[f64], s_lat: &[f64], cos_lat_sq: f64) -> i32 {
    let mut best_dist = f64::INFINITY;
    let mut best_idx = -1i32;
    for i in 0..s_lon.len() {
        let d_lon = lon - s_lon[i];
        let d_lat = lat - s_lat[i];
        let d2 = d_lon * d_lon * cos_lat_sq + d_lat * d_lat;
        if d2 < best_dist {
            best_dist = d2;
            best_idx = i as i32;
        }
    }
    best_idx
}

fn compute_language_offsets(
    state: &WorldState,
    s_offsets: &[u32],
    owner: &mut [i32],
    lang_arr: &mut [u16],
    has_prev_csr: bool,
) -> Vec<u32> {
    let n = state.mesh.cell_count as usize;
    let s_count = state.settlements.len();
    let mut s_lon = vec![0f64; s_count];
    let mut s_lat = vec![0f64; s_count];
    let mut mean_lat = 0.0;
    for i in 0..s_count {
        s_lon[i] = state.settlements[i].lon;
        s_lat[i] = state.settlements[i].lat;
        mean_lat += s_lat[i];
    }
    mean_lat /= f64::max(1.0, s_count as f64);
    let rad_lat = (mean_lat * std::f64::consts::PI) / 180.0;
    let cos_lat = f64::max(0.2, 1.0 - (rad_lat * rad_lat) / 2.0 + (rad_lat * rad_lat * rad_lat * rad_lat) / 24.0);
    let cos_lat_sq = cos_lat * cos_lat;

    let cells = &state.cells;
    let mut new_offsets = vec![0u32; n + 1];
    let mut total_entries: u32 = 0;
    for c in 0..n {
        if !is_dry_cell(cells, c) {
            lang_arr[c] = 0;
            new_offsets[c + 1] = total_entries;
            continue;
        }
        if (cells.pinned_mask[c] & PIN_LANGUAGE) != 0 {
            if has_prev_csr {
                let cnt = cells.language_share_offsets[c + 1] - cells.language_share_offsets[c];
                total_entries += if cnt > 0 { cnt } else if lang_arr[c] > 0 { 1 } else { 0 };
            } else if lang_arr[c] > 0 {
                total_entries += 1;
            }
            new_offsets[c + 1] = total_entries;
            continue;
        }
        let mut own_idx = owner[c];
        if own_idx < 0 {
            own_idx = nearest_settlement_idx(
                state.mesh.cell_lon[c] as f64,
                state.mesh.cell_lat[c] as f64,
                &s_lon,
                &s_lat,
                cos_lat_sq,
            );
            owner[c] = own_idx;
        }
        if own_idx >= 0 {
            total_entries += s_offsets[own_idx as usize + 1] - s_offsets[own_idx as usize];
        }
        new_offsets[c + 1] = total_entries;
    }
    new_offsets
}

fn fill_language_share_arrays(
    cells: &WorldCells,
    new_offsets: &[u32],
    owner: &[i32],
    csr: &SettlementLanguageCsr,
    lang_arr: &mut [u16],
    has_prev_csr: bool,
) -> (Vec<u16>, Vec<u8>) {
    let n = new_offsets.len() - 1;
    let total = new_offsets[n] as usize;
    let mut new_ids = vec![0u16; total];
    let mut new_weights = vec![0u8; total];

    for c in 0..n {
        let dst = new_offsets[c] as usize;
        let dst_end = new_offsets[c + 1] as usize;
        if dst == dst_end {
            if !is_dry_cell(cells, c) || (cells.pinned_mask[c] & PIN_LANGUAGE) == 0 {
                lang_arr[c] = 0;
            }
            continue;
        }
        if (cells.pinned_mask[c] & PIN_LANGUAGE) != 0 {
            let prev_len = (cells.language_share_offsets[c + 1] - cells.language_share_offsets[c]) as usize;
            if has_prev_csr && prev_len == dst_end - dst {
                let src = cells.language_share_offsets[c] as usize;
                for k in 0..dst_end - dst {
                    new_ids[dst + k] = cells.language_share_ids[src + k];
                    new_weights[dst + k] = cells.language_share_weights[src + k];
                }
            } else {
                new_ids[dst] = lang_arr[c];
                new_weights[dst] = 255;
            }
            continue;
        }
        let own_idx = owner[c] as usize;
        let src = csr.offsets[own_idx] as usize;
        lang_arr[c] = csr.ids[src];
        let src_end = src + (dst_end - dst);
        new_ids[dst..dst_end].copy_from_slice(&csr.ids[src..src_end]);
        new_weights[dst..dst_end].copy_from_slice(&csr.weights[src..src_end]);
    }
    (new_ids, new_weights)
}

/// `projectLanguagesToCells`: projects settlement `languageShares` onto the `WorldCells` CSR arrays
/// with Dial's 4-bucket integer Dijkstra and a nearest-settlement fallback. Respects `PIN_LANGUAGE`.
pub fn project_languages_to_cells(state: &mut WorldState) {
    let n = state.mesh.cell_count as usize;
    let has_prev_csr = state.cells.language_share_offsets.len() == n + 1;

    if state.settlements.is_empty() || state.languages.is_empty() {
        project_languages_without_settlements(&mut state.cells, n, has_prev_csr);
        return;
    }

    let csr = build_settlement_language_csr(state);
    let mut owner = run_language_dijkstra(state, &csr.polity);
    let mut lang_arr: Vec<u16> = state.cells.language_id.0.clone();
    let new_offsets = compute_language_offsets(state, &csr.offsets, &mut owner, &mut lang_arr, has_prev_csr);
    let (new_ids, new_weights) =
        fill_language_share_arrays(&state.cells, &new_offsets, &owner, &csr, &mut lang_arr, has_prev_csr);

    let cells = &mut state.cells;
    cells.language_id = Uint16Array::from(lang_arr);
    cells.language_share_offsets = Uint32Array::from(new_offsets);
    cells.language_share_ids = Uint16Array::from(new_ids);
    cells.language_share_weights = Uint8Array::from(new_weights);
}

/// `generateLanguagesSpread` (Phase B, Stage 5): liturgical languages, official languages, Phase 1
/// spoken settlement language shares, and cell CSR projections.
pub fn generate_languages_spread(state: &mut WorldState) {
    if state.languages.is_empty() && !state.cultures.is_empty() {
        super::seed_languages::seed_languages(state);
    }
    if state.languages.is_empty() {
        project_languages_to_cells(state);
        return;
    }
    let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:languages:spread"));
    let graph = build_settlement_graph(state, false);
    assign_liturgical_languages(state);
    assign_official_languages(state, &mut rng);
    compute_spoken_language_shares(state, &graph);
    project_languages_to_cells(state);
}
