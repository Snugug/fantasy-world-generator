//! Port of packages/generator/src/cultures/project-cultures-to-cells.ts.

use super::is_style_biomically_plausible::DEG_TO_RAD;
use crate::core::{is_living_culture, WorldState, PIN_CULTURE};
use crate::gen::det_math::det_cos;
use fmg_js::jsb::{Uint16Array, Uint32Array, Uint8Array};
use fmg_js::sort;

/// `projectCulturesToCells`: projects settlement `cultureShares` onto the `WorldCells` CSR arrays
/// with a 4-bucket integer Dijkstra (`PIN_CULTURE` cells untouched).
pub fn project_cultures_to_cells(state: &mut WorldState) {
    let n = state.mesh.cell_count as usize;
    let has_prev_csr = state.cells.culture_share_offsets.len() == n + 1;

    let fallback_living_id: u32 = state
        .cultures
        .iter()
        .find(|c| is_living_culture(c))
        .map(|c| c.id)
        .or_else(|| state.cultures.first().map(|c| c.id))
        .unwrap_or(0);

    let is_dry = |cells: &crate::core::WorldCells, c: usize| {
        (cells.elevation_meters[c] as f64) >= 0.0 && cells.waterbody_id[c] == -1
    };

    if state.settlements.is_empty() || state.cultures.is_empty() {
        let cells = &mut state.cells;
        let mut new_offsets = vec![0u32; n + 1];
        let mut total = 0u32;
        for c in 0..n {
            if is_dry(cells, c) && cells.culture_id[c] > 0 {
                total += 1;
            }
            new_offsets[c + 1] = total;
        }
        let mut new_ids = vec![0u16; total as usize];
        let mut new_weights = vec![0u8; total as usize];
        let mut pos = 0;
        for c in 0..n {
            if is_dry(cells, c) && cells.culture_id[c] > 0 {
                new_ids[pos] = cells.culture_id[c];
                new_weights[pos] = 255;
                pos += 1;
            }
        }
        cells.culture_share_offsets = Uint32Array::from(new_offsets);
        cells.culture_share_ids = Uint16Array::from(new_ids);
        cells.culture_share_weights = Uint8Array::from(new_weights);
        return;
    }

    let settlements = &state.settlements;
    let s_count = settlements.len();
    let mut s_polity = vec![0u16; s_count];
    let mut s_offsets = vec![0u32; s_count + 1];
    let mut s_id_list: Vec<f64> = Vec::new();
    let mut s_weight_list: Vec<f64> = Vec::new();

    for (i, s) in settlements.iter().enumerate() {
        s_polity[i] = fmg_js::to_uint16(s.polity_id as f64);
        let mut entries: Vec<(f64, f64)> = match &s.culture_shares {
            Some(o) => o
                .iter()
                .map(|(k, &v)| (fmg_js::num::string_to_number(&k), v))
                .filter(|&(_, v)| v > 0.0)
                .collect(),
            None => Vec::new(),
        };
        sort::sort_by(&mut entries, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 - b.0
            }
        });

        if entries.is_empty() {
            let cid = if s.culture_id > 0 { s.culture_id } else { fallback_living_id };
            if cid > 0 {
                s_id_list.push(cid as f64);
                s_weight_list.push(255.0);
            }
        } else {
            for &(cid, share) in &entries {
                s_id_list.push(cid);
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
    let cos_lat = fmg_js::max(0.2, det_cos(mean_lat * DEG_TO_RAD));
    let cos_lat_sq = cos_lat * cos_lat;

    let pin_arr = &cells.pinned_mask;
    let mut cult_arr: Vec<u16> = cells.culture_id.0.clone();
    let prev_offsets = &cells.culture_share_offsets;
    let prev_ids = &cells.culture_share_ids;
    let prev_weights = &cells.culture_share_weights;

    let mut new_offsets = vec![0u32; n + 1];
    let mut total_entries: u32 = 0;
    for c in 0..n {
        if (elev_arr[c] as f64) < 0.0 || wb_arr[c] != -1 {
            cult_arr[c] = 0;
            new_offsets[c + 1] = total_entries;
            continue;
        }
        if (pin_arr[c] & PIN_CULTURE) != 0 {
            if has_prev_csr {
                let cnt = prev_offsets[c + 1] - prev_offsets[c];
                total_entries += if cnt > 0 {
                    cnt
                } else if cult_arr[c] > 0 {
                    1
                } else {
                    0
                };
            } else if cult_arr[c] > 0 {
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
            if (elev_arr[c] as f64) < 0.0 || wb_arr[c] != -1 || (pin_arr[c] & PIN_CULTURE) == 0 {
                cult_arr[c] = 0;
            }
            continue;
        }
        if (pin_arr[c] & PIN_CULTURE) != 0 {
            if has_prev_csr && (prev_offsets[c + 1] - prev_offsets[c]) as usize == dst_end - dst {
                let src = prev_offsets[c] as usize;
                for k in 0..dst_end - dst {
                    new_ids[dst + k] = prev_ids[src + k];
                    new_weights[dst + k] = prev_weights[src + k];
                }
            } else {
                new_ids[dst] = cult_arr[c];
                new_weights[dst] = 255;
            }
            continue;
        }
        let own_idx = owner[c] as usize;
        let src = s_offsets[own_idx] as usize;
        let cnt = dst_end - dst;
        cult_arr[c] = s_ids[src];
        for k in 0..cnt {
            new_ids[dst + k] = s_ids[src + k];
            new_weights[dst + k] = s_weights[src + k];
        }
    }

    let cells = &mut state.cells;
    cells.culture_id = Uint16Array::from(cult_arr);
    cells.culture_share_offsets = Uint32Array::from(new_offsets);
    cells.culture_share_ids = Uint16Array::from(new_ids);
    cells.culture_share_weights = Uint8Array::from(new_weights);
}
