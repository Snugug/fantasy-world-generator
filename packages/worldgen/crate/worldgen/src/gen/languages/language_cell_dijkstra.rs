//! 4-bucket integer Dijkstra and settlement CSR builders for `project_languages_to_cells.rs`.

use crate::core::{LanguageStatus, WorldCells, WorldState};

#[inline]
pub(super) fn is_dry_cell(cells: &WorldCells, c: usize) -> bool {
    (cells.elevation_meters[c] as f64) >= 0.0 && cells.waterbody_id[c] == -1
}

pub(super) struct SettlementLanguageCsr {
    pub(super) polity: Vec<u16>,
    pub(super) offsets: Vec<u32>,
    pub(super) ids: Vec<u16>,
    pub(super) weights: Vec<u8>,
}

pub(super) fn build_settlement_language_csr(state: &WorldState) -> SettlementLanguageCsr {
    let settlements = &state.settlements;
    let s_count = settlements.len();
    let mut polity = vec![0u16; s_count];
    let mut offsets = vec![0u32; s_count + 1];
    let mut id_list: Vec<f64> = Vec::new();
    let mut weight_list: Vec<f64> = Vec::new();
    let fallback_lang_id = state
        .languages
        .iter()
        .find(|l| l.status == LanguageStatus::Living)
        .map(|l| l.id)
        .unwrap_or(state.languages[0].id);

    for (i, s) in settlements.iter().enumerate() {
        polity[i] = (s.polity_id as f64) as i64 as u16;
        let mut entries: Vec<(f64, f64)> = s
            .language_shares
            .iter()
            .map(|(k, &v)| (crate::parse_num(&k), v))
            .filter(|&(_, v)| v > 0.0)
            .collect();
        entries.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.total_cmp(&b.0)));

        if entries.is_empty() {
            id_list.push(fallback_lang_id as f64);
            weight_list.push(255.0);
        } else {
            for &(lid, share) in &entries {
                id_list.push(lid);
                weight_list.push(f64::max(1.0, f64::min(255.0, (share * 255.0).round())));
            }
        }
        offsets[i + 1] = id_list.len() as u32;
    }

    SettlementLanguageCsr {
        polity,
        offsets,
        ids: id_list.iter().map(|&x| x as i64 as u16).collect(),
        weights: weight_list.iter().map(|&x| x as i64 as u8).collect(),
    }
}

fn seed_language_dijkstra(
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

pub(super) fn run_language_dijkstra(state: &WorldState, s_polity: &[u16]) -> Vec<i32> {
    let n = state.mesh.cell_count as usize;
    let b_cap = std::cmp::max(16, n * 2);
    let (mut dist, mut owner, mut buckets, mut b_len, mut queued) = seed_language_dijkstra(state, n, b_cap);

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
