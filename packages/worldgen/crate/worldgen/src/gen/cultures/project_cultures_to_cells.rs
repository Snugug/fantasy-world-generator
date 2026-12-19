//! Port of packages/generator/src/cultures/project-cultures-to-cells.ts.

use super::is_style_biomically_plausible::DEG_TO_RAD;
use crate::core::{is_living_culture, Settlement, WorldCells, WorldState, PIN_CULTURE};
use fmg_js::jsb::{Uint16Array, Uint32Array, Uint8Array};

#[inline]
fn is_dry_cell(cells: &WorldCells, c: usize) -> bool {
    (cells.elevation_meters[c] as f64) >= 0.0 && cells.waterbody_id[c] == -1
}

fn project_without_settlements(cells: &mut WorldCells, n: usize) {
    let mut new_offsets = vec![0u32; n + 1];
    let mut total = 0u32;
    for c in 0..n {
        if is_dry_cell(cells, c) && cells.culture_id[c] > 0 {
            total += 1;
        }
        new_offsets[c + 1] = total;
    }
    let mut new_ids = vec![0u16; total as usize];
    let mut new_weights = vec![0u8; total as usize];
    let mut pos = 0;
    for c in 0..n {
        if is_dry_cell(cells, c) && cells.culture_id[c] > 0 {
            new_ids[pos] = cells.culture_id[c];
            new_weights[pos] = 255;
            pos += 1;
        }
    }
    cells.culture_share_offsets = Uint32Array::from(new_offsets);
    cells.culture_share_ids = Uint16Array::from(new_ids);
    cells.culture_share_weights = Uint8Array::from(new_weights);
}

struct SettlementCultureCsr {
    polity: Vec<u16>,
    offsets: Vec<u32>,
    ids: Vec<u16>,
    weights: Vec<u8>,
}

fn build_settlement_culture_csr(settlements: &[Settlement], fallback_living_id: u32) -> SettlementCultureCsr {
    let s_count = settlements.len();
    let mut polity = vec![0u16; s_count];
    let mut offsets = vec![0u32; s_count + 1];
    let mut id_list: Vec<f64> = Vec::new();
    let mut weight_list: Vec<f64> = Vec::new();

    for (i, s) in settlements.iter().enumerate() {
        polity[i] = (s.polity_id as f64) as i64 as u16;
        let mut entries: Vec<(f64, f64)> = match &s.culture_shares {
            Some(o) => o
                .iter()
                .map(|(k, &v)| (crate::parse_num(&k), v))
                .filter(|&(_, v)| v > 0.0)
                .collect(),
            None => Vec::new(),
        };
        entries.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.total_cmp(&b.0)));

        if entries.is_empty() {
            let cid = if s.culture_id > 0 { s.culture_id } else { fallback_living_id };
            if cid > 0 {
                id_list.push(cid as f64);
                weight_list.push(255.0);
            }
        } else {
            for &(cid, share) in &entries {
                id_list.push(cid);
                weight_list.push(f64::max(1.0, f64::min(255.0, (share * 255.0).round())));
            }
        }
        offsets[i + 1] = id_list.len() as u32;
    }

    SettlementCultureCsr {
        polity,
        offsets,
        ids: id_list.iter().map(|&x| x as i64 as u16).collect(),
        weights: weight_list.iter().map(|&x| x as i64 as u8).collect(),
    }
}

fn seed_culture_dijkstra(
    state: &WorldState,
    n: usize,
    b_cap: usize,
) -> (Vec<i32>, Vec<i32>, Vec<i32>, [usize; 4], i64) {
    let mut dist = vec![0x3fff_ffffi32; n];
    let mut owner = vec![-1i32; n];
    let mut buckets = vec![0i32; 4 * b_cap];
    let mut b_len = [0usize; 4];
    let mut queued: i64 = 0;

    for (i, s) in state.settlements.iter().enumerate() {
        let c = s.cell_id as usize;
        if c >= n || !is_dry_cell(&state.cells, c) {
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
    (dist, owner, buckets, b_len, queued)
}

fn run_culture_dijkstra(state: &WorldState, s_polity: &[u16]) -> Vec<i32> {
    let n = state.mesh.cell_count as usize;
    let b_cap = std::cmp::max(16, n * 2);
    let (mut dist, mut owner, mut buckets, mut b_len, mut queued) = seed_culture_dijkstra(state, n, b_cap);

    let cells = &state.cells;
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
                if !is_dry_cell(cells, nb) {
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
    owner
}

fn nearest_settlement_index(lon: f64, lat: f64, s_lon: &[f64], s_lat: &[f64], cos_lat_sq: f64) -> i32 {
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

fn compute_culture_offsets(
    state: &WorldState,
    s_offsets: &[u32],
    owner: &mut [i32],
    cult_arr: &mut [u16],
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
    let cos_lat = f64::max(0.2, f64::cos(mean_lat * DEG_TO_RAD));
    let cos_lat_sq = cos_lat * cos_lat;

    let cells = &state.cells;
    let mut new_offsets = vec![0u32; n + 1];
    let mut total_entries: u32 = 0;
    for c in 0..n {
        if !is_dry_cell(cells, c) {
            cult_arr[c] = 0;
            new_offsets[c + 1] = total_entries;
            continue;
        }
        if (cells.pinned_mask[c] & PIN_CULTURE) != 0 {
            if has_prev_csr {
                let cnt = cells.culture_share_offsets[c + 1] - cells.culture_share_offsets[c];
                total_entries += if cnt > 0 { cnt } else if cult_arr[c] > 0 { 1 } else { 0 };
            } else if cult_arr[c] > 0 {
                total_entries += 1;
            }
            new_offsets[c + 1] = total_entries;
            continue;
        }

        let mut own_idx = owner[c];
        if own_idx < 0 {
            own_idx = nearest_settlement_index(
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

fn fill_culture_share_arrays(
    cells: &WorldCells,
    new_offsets: &[u32],
    owner: &[i32],
    csr: &SettlementCultureCsr,
    cult_arr: &mut [u16],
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
            if !is_dry_cell(cells, c) || (cells.pinned_mask[c] & PIN_CULTURE) == 0 {
                cult_arr[c] = 0;
            }
            continue;
        }
        if (cells.pinned_mask[c] & PIN_CULTURE) != 0 {
            let prev_len = (cells.culture_share_offsets[c + 1] - cells.culture_share_offsets[c]) as usize;
            if has_prev_csr && prev_len == dst_end - dst {
                let src = cells.culture_share_offsets[c] as usize;
                for k in 0..dst_end - dst {
                    new_ids[dst + k] = cells.culture_share_ids[src + k];
                    new_weights[dst + k] = cells.culture_share_weights[src + k];
                }
            } else {
                new_ids[dst] = cult_arr[c];
                new_weights[dst] = 255;
            }
            continue;
        }
        let own_idx = owner[c] as usize;
        let src = csr.offsets[own_idx] as usize;
        cult_arr[c] = csr.ids[src];
        for k in 0..dst_end - dst {
            new_ids[dst + k] = csr.ids[src + k];
            new_weights[dst + k] = csr.weights[src + k];
        }
    }
    (new_ids, new_weights)
}

/// `projectCulturesToCells`: projects settlement `cultureShares` onto the `WorldCells` CSR arrays
/// with a 4-bucket integer Dijkstra (`PIN_CULTURE` cells untouched).
pub fn project_cultures_to_cells(state: &mut WorldState) {
    let n = state.mesh.cell_count as usize;
    let has_prev_csr = state.cells.culture_share_offsets.len() == n + 1;

    if state.settlements.is_empty() || state.cultures.is_empty() {
        project_without_settlements(&mut state.cells, n);
        return;
    }

    let fallback_living_id: u32 = state
        .cultures
        .iter()
        .find(|c| is_living_culture(c))
        .map(|c| c.id)
        .or_else(|| state.cultures.first().map(|c| c.id))
        .unwrap_or(0);

    let csr = build_settlement_culture_csr(&state.settlements, fallback_living_id);
    let mut owner = run_culture_dijkstra(state, &csr.polity);
    let mut cult_arr: Vec<u16> = state.cells.culture_id.0.clone();
    let new_offsets = compute_culture_offsets(state, &csr.offsets, &mut owner, &mut cult_arr, has_prev_csr);
    let (new_ids, new_weights) =
        fill_culture_share_arrays(&state.cells, &new_offsets, &owner, &csr, &mut cult_arr, has_prev_csr);

    let cells = &mut state.cells;
    cells.culture_id = Uint16Array::from(cult_arr);
    cells.culture_share_offsets = Uint32Array::from(new_offsets);
    cells.culture_share_ids = Uint16Array::from(new_ids);
    cells.culture_share_weights = Uint8Array::from(new_weights);
}
