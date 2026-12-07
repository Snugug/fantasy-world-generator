//! Port of packages/generator/src/languages/project-languages-to-cells.ts.

use super::assign_official_languages::{assign_liturgical_languages, assign_official_languages};
use super::compute_spoken_language_shares::compute_spoken_language_shares;
use crate::core::{create_prng, derive_seed, LanguageStatus, WorldState, PIN_LANGUAGE};
use crate::gen::settlement_graph::build_settlement_graph;
use fmg_js::jsb::{Uint16Array, Uint32Array, Uint8Array};
use fmg_js::sort;

/// `projectLanguagesToCells`: projects settlement `languageShares` onto the `WorldCells` CSR arrays
/// with Dial's 4-bucket integer Dijkstra and a nearest-settlement fallback. Respects `PIN_LANGUAGE`.
pub fn project_languages_to_cells(state: &mut WorldState) {
    let n = state.mesh.cell_count as usize;
    let has_prev_csr = state.cells.language_share_offsets.len() == n + 1;

    if state.settlements.is_empty() || state.languages.is_empty() {
        let cells = &mut state.cells;
        let mut new_offsets = vec![0u32; n + 1];
        let mut total_pinned = 0u32;
        for c in 0..n {
            let is_dry = (cells.elevation_meters[c] as f64) >= 0.0 && cells.waterbody_id[c] == -1;
            let keep = is_dry && (cells.pinned_mask[c] & PIN_LANGUAGE) != 0;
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
        return;
    }

    let settlements = &state.settlements;
    let s_count = settlements.len();
    let mut s_polity = vec![0u16; s_count];
    let mut s_offsets = vec![0u32; s_count + 1];
    let mut s_id_list: Vec<f64> = Vec::new();
    let mut s_weight_list: Vec<f64> = Vec::new();
    let fallback_lang_id = state
        .languages
        .iter()
        .find(|l| l.status == LanguageStatus::Living)
        .map(|l| l.id)
        .unwrap_or(state.languages[0].id);

    for (i, s) in settlements.iter().enumerate() {
        s_polity[i] = fmg_js::to_uint16(s.polity_id as f64);
        let mut entries: Vec<(f64, f64)> = s
            .language_shares
            .iter()
            .map(|(k, &v)| (fmg_js::num::string_to_number(&k), v))
            .filter(|&(_, v)| v > 0.0)
            .collect();
        sort::sort_by(&mut entries, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 - b.0
            }
        });

        if entries.is_empty() {
            s_id_list.push(fallback_lang_id as f64);
            s_weight_list.push(255.0);
        } else {
            for &(lid, share) in &entries {
                s_id_list.push(lid);
                s_weight_list.push(fmg_js::max(1.0, fmg_js::min(255.0, fmg_js::round(share * 255.0))));
            }
        }
        s_offsets[i + 1] = s_id_list.len() as u32;
    }

    let s_ids: Vec<u16> = s_id_list.iter().map(|&x| fmg_js::to_uint16(x)).collect();
    let s_weights: Vec<u8> = s_weight_list.iter().map(|&x| fmg_js::to_uint8(x)).collect();

    let mut dist = vec![0x3fff_ffffi32; n];
    let mut owner = vec![-1i32; n];

    let b_cap = std::cmp::max(16, n * 2);
    // The four buckets b0..b3, flattened: bucket `k` is `buckets[k * b_cap..(k + 1) * b_cap]`.
    let mut buckets = vec![0i32; 4 * b_cap];
    let mut b_len = [0usize; 4];
    let mut queued: i64 = 0;

    let cells = &state.cells;
    for (i, s) in settlements.iter().enumerate() {
        let c = s.cell_id as usize;
        if c >= n {
            continue;
        }
        if (cells.elevation_meters[c] as f64) < 0.0 || cells.waterbody_id[c] != -1 {
            continue;
        }
        if dist[c] > 0 {
            dist[c] = 0;
            owner[c] = i as i32;
            buckets[b_len[0]] = c as i32;
            b_len[0] += 1;
            queued += 1;
        }
    }

    let elev_arr = &cells.elevation_meters;
    let wb_arr = &cells.waterbody_id;
    let pol_arr = &cells.polity_id;
    let offsets = &state.mesh.cell_neighbor_offsets;
    let nb_ids = &state.mesh.cell_neighbor_ids;

    let mut cur_dist: i32 = 0;
    while queued > 0 {
        let slot = (cur_dist & 3) as usize;
        let len = b_len[slot];
        if len == 0 {
            cur_dist += 1;
            continue;
        }
        b_len[slot] = 0;
        for bi in 0..len {
            let c = buckets[slot * b_cap + bi] as usize;
            queued -= 1;
            if dist[c] < cur_dist {
                continue;
            }
            let own_idx = owner[c];
            let own_pol = s_polity[own_idx as usize];
            let start = offsets[c] as usize;
            let end = offsets[c + 1] as usize;
            for i in start..end {
                let nb = nb_ids[i] as usize;
                if (elev_arr[nb] as f64) < 0.0 || wb_arr[nb] != -1 {
                    continue;
                }
                let nd = cur_dist + if pol_arr[nb] == own_pol { 2 } else { 3 };
                if nd < dist[nb] {
                    dist[nb] = nd;
                    owner[nb] = own_idx;
                    let n_slot = (nd & 3) as usize;
                    let n_pos = b_len[n_slot];
                    if n_pos < b_cap {
                        buckets[n_slot * b_cap + n_pos] = nb as i32;
                        b_len[n_slot] = n_pos + 1;
                        queued += 1;
                    }
                }
            }
        }
        cur_dist += 1;
    }

    let cell_lon = &state.mesh.cell_lon;
    let cell_lat = &state.mesh.cell_lat;

    let mut s_lon = vec![0f64; s_count];
    let mut s_lat = vec![0f64; s_count];
    let mut mean_lat = 0.0;
    for i in 0..s_count {
        s_lon[i] = settlements[i].lon;
        s_lat[i] = settlements[i].lat;
        mean_lat += s_lat[i];
    }
    mean_lat /= fmg_js::max(1.0, s_count as f64);
    let rad_lat = (mean_lat * std::f64::consts::PI) / 180.0;
    let cos_lat = fmg_js::max(
        0.2,
        1.0 - (rad_lat * rad_lat) / 2.0 + (rad_lat * rad_lat * rad_lat * rad_lat) / 24.0,
    );
    let cos_lat_sq = cos_lat * cos_lat;

    let pin_arr = &cells.pinned_mask;
    let mut lang_arr: Vec<u16> = cells.language_id.0.clone();
    let prev_offsets = &cells.language_share_offsets;
    let prev_ids = &cells.language_share_ids;
    let prev_weights = &cells.language_share_weights;

    let mut new_offsets = vec![0u32; n + 1];
    let mut total_entries: u32 = 0;
    for c in 0..n {
        if (elev_arr[c] as f64) < 0.0 || wb_arr[c] != -1 {
            lang_arr[c] = 0;
            new_offsets[c + 1] = total_entries;
            continue;
        }
        if (pin_arr[c] & PIN_LANGUAGE) != 0 {
            if has_prev_csr {
                let cnt = prev_offsets[c + 1] - prev_offsets[c];
                total_entries += if cnt > 0 {
                    cnt
                } else if lang_arr[c] > 0 {
                    1
                } else {
                    0
                };
            } else if lang_arr[c] > 0 {
                total_entries += 1;
            }
            new_offsets[c + 1] = total_entries;
            continue;
        }

        let mut own_idx = owner[c];
        if own_idx < 0 {
            let lon = cell_lon[c] as f64;
            let lat = cell_lat[c] as f64;
            let mut best_dist = f64::INFINITY;
            for i in 0..s_count {
                let d_lon = lon - s_lon[i];
                let d_lat = lat - s_lat[i];
                let d2 = d_lon * d_lon * cos_lat_sq + d_lat * d_lat;
                if d2 < best_dist {
                    best_dist = d2;
                    own_idx = i as i32;
                }
            }
            owner[c] = own_idx;
        }
        if own_idx >= 0 {
            total_entries += s_offsets[own_idx as usize + 1] - s_offsets[own_idx as usize];
        }
        new_offsets[c + 1] = total_entries;
    }

    let mut new_ids = vec![0u16; total_entries as usize];
    let mut new_weights = vec![0u8; total_entries as usize];
    for c in 0..n {
        let dst = new_offsets[c] as usize;
        let dst_end = new_offsets[c + 1] as usize;
        if dst == dst_end {
            if (elev_arr[c] as f64) < 0.0 || wb_arr[c] != -1 || (pin_arr[c] & PIN_LANGUAGE) == 0 {
                lang_arr[c] = 0;
            }
            continue;
        }
        if (pin_arr[c] & PIN_LANGUAGE) != 0 {
            if has_prev_csr && (prev_offsets[c + 1] - prev_offsets[c]) as usize == dst_end - dst {
                let src = prev_offsets[c] as usize;
                for k in 0..dst_end - dst {
                    new_ids[dst + k] = prev_ids[src + k];
                    new_weights[dst + k] = prev_weights[src + k];
                }
            } else {
                new_ids[dst] = lang_arr[c];
                new_weights[dst] = 255;
            }
            continue;
        }
        let own_idx = owner[c] as usize;
        let src = s_offsets[own_idx] as usize;
        let cnt = dst_end - dst;
        lang_arr[c] = s_ids[src];
        for k in 0..cnt {
            new_ids[dst + k] = s_ids[src + k];
            new_weights[dst + k] = s_weights[src + k];
        }
    }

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
        // `seedLanguages(state)`: reached only when the settlements stage made no languages, which
        // none of the reference worlds does; not ported yet.
        unimplemented!("seedLanguages (languages/seed-languages.ts) is not ported");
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
