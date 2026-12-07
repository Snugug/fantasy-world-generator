//! Port of packages/generator/src/religions/project-religions-to-cells.ts.

use super::assign_state_religions::assign_co_official_religions;
use super::compute_pilgrimage_traffic::compute_pilgrimage_traffic;
use super::compute_raw_influences::compute_raw_influences;
use super::normalize_settlement_shares::normalize_settlement_shares;
use super::spawn_emergent_religions::{assign_holy_sites, spawn_emergent_religions};
use crate::core::{Prng, WorldState, PIN_RELIGION};
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::jsb::{Uint16Array, Uint32Array, Uint8Array};

/// Projects settlement religion shares onto `WorldCells` (Dial's 4-bucket integer Dijkstra, CSR
/// typed arrays, nearest-settlement fallback for uninhabited islands). Respects `PIN_RELIGION`.
pub fn project_religions_to_cells(state: &mut WorldState) {
    let n = state.mesh.cell_count as usize;
    let settlements = &state.settlements;
    let mesh = &state.mesh;
    let cells = &mut state.cells;

    let prev_offsets = std::mem::take(&mut cells.religion_share_offsets);
    let prev_ids = std::mem::take(&mut cells.religion_share_ids);
    let prev_weights = std::mem::take(&mut cells.religion_share_weights);
    let has_prev_csr = prev_offsets.len() == n + 1;

    if settlements.is_empty() || state.religions.is_empty() {
        let mut new_offsets = Uint32Array::zeros(n + 1);
        let mut total_pinned: u32 = 0;
        for c in 0..n {
            let is_dry = cells.elevation_meters[c] >= 0.0 && cells.waterbody_id[c] == -1;
            let keep = is_dry && (cells.pinned_mask[c] & PIN_RELIGION) != 0;
            if !keep {
                cells.religion_id[c] = 0;
            } else if has_prev_csr {
                total_pinned = total_pinned.wrapping_add(prev_offsets[c + 1].wrapping_sub(prev_offsets[c]));
            }
            new_offsets[c + 1] = total_pinned;
        }
        let mut new_ids = Uint16Array::zeros(total_pinned as usize);
        let mut new_weights = Uint8Array::zeros(total_pinned as usize);
        if total_pinned > 0 && has_prev_csr {
            for c in 0..n {
                let dst = new_offsets[c] as usize;
                let cnt = new_offsets[c + 1] as usize - dst;
                if cnt == 0 {
                    continue;
                }
                let src = prev_offsets[c] as usize;
                for k in 0..cnt {
                    new_ids[dst + k] = prev_ids[src + k];
                    new_weights[dst + k] = prev_weights[src + k];
                }
            }
        }
        cells.religion_share_offsets = new_offsets;
        cells.religion_share_ids = new_ids;
        cells.religion_share_weights = new_weights;
        return;
    }

    // Unbounded sorted religion CSR per settlement (all faiths with share > 0)
    let s_count = settlements.len();
    let mut s_offsets = vec![0u32; s_count + 1];
    let mut s_ids: Vec<u16> = Vec::new();
    let mut s_weights: Vec<u8> = Vec::new();
    let mut s_polity = vec![0u16; s_count];
    for (i, s) in settlements.iter().enumerate() {
        s_polity[i] = fmg_js::to_uint16(s.polity_id as f64);
        let mut sorted: Vec<(f64, f64)> = s
            .religion_shares
            .iter()
            .map(|(k, &v)| (fmg_js::num::string_to_number(&k), v))
            .filter(|&(_, v)| v > 0.0)
            .collect();
        fmg_js::sort::sort_by(&mut sorted, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 - b.0
            }
        });
        for &(rid, share) in &sorted {
            s_ids.push(fmg_js::to_uint16(rid));
            s_weights.push(fmg_js::to_uint8(fmg_js::min(255.0, fmg_js::max(1.0, fmg_js::round(share * 255.0)))));
        }
        s_offsets[i + 1] = s_ids.len() as u32;
    }

    // Dial's 4-bucket integer Dijkstra
    const INF: i32 = 0x3fff_ffff;
    let mut dist = vec![INF; n];
    let mut owner = vec![-1i32; n];
    let b_cap = n.max(256);
    let mut buckets: [Vec<i32>; 4] = [vec![0; b_cap], vec![0; b_cap], vec![0; b_cap], vec![0; b_cap]];
    let mut b_len = [0usize; 4];
    let mut queued: i64 = 0;

    let elev_arr = &cells.elevation_meters;
    let wb_arr = &cells.waterbody_id;
    let pol_arr = &cells.polity_id;
    let offsets = &mesh.cell_neighbor_offsets;
    let nb_ids = &mesh.cell_neighbor_ids;

    for (i, s) in settlements.iter().enumerate() {
        let c = s.cell_id as usize;
        if c >= n {
            continue;
        }
        if elev_arr[c] < 0.0 || wb_arr[c] != -1 {
            continue;
        }
        if dist[c] > 0 {
            dist[c] = 0;
            owner[c] = i as i32;
            buckets[0][b_len[0]] = c as i32;
            b_len[0] += 1;
            queued += 1;
        }
    }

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
            let c = buckets[slot][bi] as usize;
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
                if elev_arr[nb] < 0.0 || wb_arr[nb] != -1 {
                    continue;
                }
                let nd = cur_dist + if pol_arr[nb] == own_pol { 2 } else { 3 };
                if nd < dist[nb] {
                    dist[nb] = nd;
                    owner[nb] = own_idx;
                    let n_slot = (nd & 3) as usize;
                    let n_pos = b_len[n_slot];
                    if n_pos < b_cap {
                        buckets[n_slot][n_pos] = nb as i32;
                        b_len[n_slot] = n_pos + 1;
                        queued += 1;
                    }
                }
            }
        }
        cur_dist += 1;
    }

    let cell_lon = &mesh.cell_lon;
    let cell_lat = &mesh.cell_lat;

    let mut s_lon = vec![0f64; s_count];
    let mut s_lat = vec![0f64; s_count];
    let mut mean_lat = 0.0;
    for (i, s) in settlements.iter().enumerate() {
        s_lon[i] = s.lon;
        s_lat[i] = s.lat;
        mean_lat += s_lat[i];
    }
    mean_lat /= fmg_js::max(1.0, s_count as f64);
    let rad_lat = (mean_lat * std::f64::consts::PI) / 180.0;
    let cos_lat = fmg_js::max(0.2, 1.0 - (rad_lat * rad_lat) / 2.0 + (rad_lat * rad_lat * rad_lat * rad_lat) / 24.0);
    let cos_lat_sq = cos_lat * cos_lat;

    // Pass 1: resolve island owners & compute CSR offsets
    let mut new_offsets = Uint32Array::zeros(n + 1);
    let mut total_entries: u32 = 0;
    for c in 0..n {
        if cells.elevation_meters[c] < 0.0 || cells.waterbody_id[c] != -1 {
            cells.religion_id[c] = 0;
            new_offsets[c + 1] = total_entries;
            continue;
        }
        if (cells.pinned_mask[c] & PIN_RELIGION) != 0 {
            if has_prev_csr {
                let cnt = prev_offsets[c + 1].wrapping_sub(prev_offsets[c]);
                total_entries += if cnt > 0 {
                    cnt
                } else if cells.religion_id[c] > 0 {
                    1
                } else {
                    0
                };
            } else if cells.religion_id[c] > 0 {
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
            let o = own_idx as usize;
            total_entries += s_offsets[o + 1] - s_offsets[o];
        }
        new_offsets[c + 1] = total_entries;
    }

    // Pass 2: pack flat CSR arrays
    let mut new_ids = Uint16Array::zeros(total_entries as usize);
    let mut new_weights = Uint8Array::zeros(total_entries as usize);
    for c in 0..n {
        let dst = new_offsets[c] as usize;
        let dst_end = new_offsets[c + 1] as usize;
        if dst == dst_end {
            if cells.elevation_meters[c] < 0.0 || cells.waterbody_id[c] != -1 || (cells.pinned_mask[c] & PIN_RELIGION) == 0 {
                cells.religion_id[c] = 0;
            }
            continue;
        }
        if (cells.pinned_mask[c] & PIN_RELIGION) != 0 {
            if has_prev_csr && (prev_offsets[c + 1].wrapping_sub(prev_offsets[c])) as usize == dst_end - dst {
                let src = prev_offsets[c] as usize;
                for k in 0..dst_end - dst {
                    new_ids[dst + k] = prev_ids[src + k];
                    new_weights[dst + k] = prev_weights[src + k];
                }
            } else {
                new_ids[dst] = cells.religion_id[c];
                new_weights[dst] = 255;
            }
            continue;
        }
        let own_idx = owner[c] as usize;
        let src = s_offsets[own_idx] as usize;
        let cnt = dst_end - dst;
        cells.religion_id[c] = s_ids[src];
        for k in 0..cnt {
            new_ids[dst + k] = s_ids[src + k];
            new_weights[dst + k] = s_weights[src + k];
        }
    }

    cells.religion_share_offsets = new_offsets;
    cells.religion_share_ids = new_ids;
    cells.religion_share_weights = new_weights;
}

pub fn run_spread_and_finalize(state: &mut WorldState, graph: &SettlementGraph, allow_emergence: bool, rng: &mut Prng) {
    if state.religions.is_empty() || state.settlements.is_empty() {
        return;
    }
    // `religions` aliases `state.religions` in the TS; none of the steps below reads it through
    // `state` until it is put back.
    let mut religions = std::mem::take(&mut state.religions);

    let raw_pass1 = compute_raw_influences(state, graph, &religions);
    let pass1_shares = normalize_settlement_shares(state, &religions, &raw_pass1, false);

    let co_official_changed = assign_co_official_religions(state, &religions, &pass1_shares);
    let spawned = if allow_emergence {
        spawn_emergent_religions(state, graph, &mut religions, &pass1_shares, rng)
    } else {
        false
    };

    if spawned || co_official_changed {
        let raw_pass2 = compute_raw_influences(state, graph, &religions);
        normalize_settlement_shares(state, &religions, &raw_pass2, true);
    } else {
        normalize_settlement_shares(state, &religions, &raw_pass1, true);
    }

    assign_holy_sites(state, &mut religions);
    state.religions = religions;
    compute_pilgrimage_traffic(state);
    project_religions_to_cells(state);
}
