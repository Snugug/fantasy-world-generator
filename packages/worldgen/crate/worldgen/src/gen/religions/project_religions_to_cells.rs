//! Project religions to cells helpers (`project_religions_to_cells`, `run_spread_and_finalize`) for religions.

use super::assign_holy_sites::assign_holy_sites;
use super::assign_state_religions::assign_co_official_religions;
use super::cell_owner_flood::{flood_settlement_owners, SettlementPositions};
use super::compute_pilgrimage_traffic::compute_pilgrimage_traffic;
use super::compute_raw_influences::compute_raw_influences;
use super::normalize_settlement_shares::normalize_settlement_shares;
use super::spawn_emergent_religions::spawn_emergent_religions;
use crate::core::{MeshGraph, Prng, Settlement, WorldCells, WorldState, PIN_RELIGION};
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::jsb::{Uint16Array, Uint32Array, Uint8Array};

/// The religion share CSR the cells held before this projection (pinned cells keep their rows).
struct PrevShares {
    offsets: Uint32Array,
    ids: Uint16Array,
    weights: Uint8Array,
    has_csr: bool,
}

impl PrevShares {
    /// Takes the share CSR out of `cells` (a valid one has `n + 1` offsets).
    fn take_from(cells: &mut WorldCells, n: usize) -> Self {
        let offsets = std::mem::take(&mut cells.religion_share_offsets);
        let ids = std::mem::take(&mut cells.religion_share_ids);
        let weights = std::mem::take(&mut cells.religion_share_weights);
        let has_csr = offsets.len() == n + 1;
        PrevShares { offsets, ids, weights, has_csr }
    }
}

/// Unbounded sorted religion CSR per settlement (all faiths with share > 0), and its polity.
struct SettlementShares {
    offsets: Vec<u32>,
    ids: Vec<u16>,
    weights: Vec<u8>,
    polity: Vec<u16>,
}

/// Projects settlement religion shares onto `WorldCells` (Dial's 4-bucket integer Dijkstra, CSR
/// typed arrays, nearest-settlement fallback for uninhabited islands). Respects `PIN_RELIGION`.
pub fn project_religions_to_cells(state: &mut WorldState) {
    let n = state.mesh.cell_count as usize;
    let settlements = &state.settlements;
    let mesh = &state.mesh;
    let cells = &mut state.cells;

    let prev = PrevShares::take_from(cells, n);

    if settlements.is_empty() || state.religions.is_empty() {
        keep_pinned_shares_only(cells, n, &prev);
        return;
    }

    let shares = settlement_shares(settlements);
    let mut owner = flood_settlement_owners(settlements, cells, mesh, &shares.polity);
    let positions = SettlementPositions::new(settlements);

    // Pass 1: resolve island owners & compute CSR offsets
    let (new_offsets, total_entries) = count_cell_entries(cells, mesh, &prev, &shares, &positions, &mut owner);
    // Pass 2: pack flat CSR arrays
    let (new_ids, new_weights) = pack_cell_shares(cells, &prev, &shares, &owner, &new_offsets, total_entries);

    cells.religion_share_offsets = new_offsets;
    cells.religion_share_ids = new_ids;
    cells.religion_share_weights = new_weights;
}

/// Without settlements or religions: clears every unpinned cell's religion and keeps only the
/// pinned dry cells' share rows.
fn keep_pinned_shares_only(cells: &mut WorldCells, n: usize, prev: &PrevShares) {
    let (prev_offsets, prev_ids, prev_weights, has_prev_csr) = (&prev.offsets, &prev.ids, &prev.weights, prev.has_csr);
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
}

/// Each settlement's religions by falling share (then id), their weights scaled to 1..255.
fn settlement_shares(settlements: &[Settlement]) -> SettlementShares {
    let s_count = settlements.len();
    let mut s_offsets = vec![0u32; s_count + 1];
    let mut s_ids: Vec<u16> = Vec::new();
    let mut s_weights: Vec<u8> = Vec::new();
    let mut s_polity = vec![0u16; s_count];
    for (i, s) in settlements.iter().enumerate() {
        s_polity[i] = (s.polity_id as f64) as i64 as u16;
        let mut sorted: Vec<(f64, f64)> = s
            .religion_shares
            .iter()
            .map(|(k, &v)| (crate::parse_num(&k), v))
            .filter(|&(_, v)| v > 0.0)
            .collect();
        sorted.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.total_cmp(&b.0)));
        for &(rid, share) in &sorted {
            s_ids.push(rid as i64 as u16);
            s_weights.push((f64::min(255.0, f64::max(1.0, (share * 255.0).round()))) as i64 as u8);
        }
        s_offsets[i + 1] = s_ids.len() as u32;
    }
    SettlementShares { offsets: s_offsets, ids: s_ids, weights: s_weights, polity: s_polity }
}

/// Pass 1: gives every dry unpinned cell no settlement reached its nearest settlement, and counts
/// each cell's share entries. Returns the new CSR offsets and the entry total.
fn count_cell_entries(
    cells: &mut WorldCells,
    mesh: &MeshGraph,
    prev: &PrevShares,
    shares: &SettlementShares,
    positions: &SettlementPositions,
    owner: &mut [i32],
) -> (Uint32Array, u32) {
    let n = owner.len();
    let (prev_offsets, has_prev_csr, s_offsets) = (&prev.offsets, prev.has_csr, &shares.offsets);
    let cell_lon = &mesh.cell_lon;
    let cell_lat = &mesh.cell_lat;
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
            own_idx = positions.nearest(lon, lat, own_idx);
            owner[c] = own_idx;
        }
        if own_idx >= 0 {
            let o = own_idx as usize;
            total_entries += s_offsets[o + 1] - s_offsets[o];
        }
        new_offsets[c + 1] = total_entries;
    }
    (new_offsets, total_entries)
}

/// Pass 2: packs each cell's row (a pinned cell's previous row or its lone religion, another
/// cell's owner's shares) and sets the unpinned cells' leading religion.
fn pack_cell_shares(
    cells: &mut WorldCells,
    prev: &PrevShares,
    shares: &SettlementShares,
    owner: &[i32],
    new_offsets: &Uint32Array,
    total_entries: u32,
) -> (Uint16Array, Uint8Array) {
    let n = owner.len();
    let (prev_offsets, prev_ids, prev_weights, has_prev_csr) = (&prev.offsets, &prev.ids, &prev.weights, prev.has_csr);
    let (s_offsets, s_ids, s_weights) = (&shares.offsets, &shares.ids, &shares.weights);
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
    (new_ids, new_weights)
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
