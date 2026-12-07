//! Port of packages/generator/src/subdivisions/preserved-provinces.ts.
//!
//! The TS keeps each `Province` in `provinces` and in a `provincesByPolity` list at once; here
//! every province lives once in `prov_arena` and the lists hold arena indices.

use super::assign_greedy_tint_indices::biome_mult_table;
use crate::core::{
    create_prng, deg_to_rad, MeshGraph, derive_seed, derive_subdivision_color_hex, AdministrativeTier, Prng, Province,
    SubdivisionTier, WorldState, PIN_MUNICIPALITY, PIN_PROVINCE,
};
use crate::gen::det_math::{det_cos, det_pow};
use crate::gen::min_heap::MinHeap;
use crate::gen::namebases::clone_built_in_namebases;
use fmg_js::{max, min, JsMap};
use rustc_hash::{FxHashMap, FxHashSet};

/// What `subdivisionsPreservedProvinces` hands on (`meta`, `mesh`, `cells`, `polities`,
/// `settlements` are read from the state).
pub struct SubdivisionsPreservedProvinces {
    pub best_cost: Vec<f64>,
    /// `cachedEdgeCost` (a `Float32Array`; `0` = uncomputed).
    pub cached_edge_cost: Vec<f32>,
    pub cell_static_mult: Vec<f32>,
    pub cos_lat_arr: Vec<f32>,
    pub deg_to_meters: f64,
    pub dry_mask: Vec<u8>,
    pub heap: MinHeap,
    pub max_prov_id: u32,
    pub max_reserved_muni_id: u32,
    pub n: usize,
    /// `polityById`: polity id -> index into `state.polities`.
    pub polity_by_id: FxHashMap<u32, usize>,
    pub preserved_provinces: Vec<usize>,
    pub prov_arena: Vec<Province>,
    /// `provById`: province id -> arena index.
    pub prov_by_id: FxHashMap<u32, usize>,
    pub prov_seat_cell_arr: Vec<i32>,
    /// `provinces`: arena indices, sorted by id.
    pub provinces: Vec<usize>,
    pub provinces_by_polity: JsMap<u32, Vec<usize>>,
    pub radius_m: f64,
    pub rng: Prng,
    /// `settlementById`: settlement id -> index into `state.settlements`.
    pub settlement_by_id: FxHashMap<u32, usize>,
}

/// The per-directed-edge base step cost shared by both partitions (unrounded; the caller caches it
/// as a float32).
#[allow(clippy::too_many_arguments)]
pub fn subdivision_edge_base_cost(
    mesh: &MeshGraph,
    elevation_meters: &[f32],
    cos_lat_arr: &[f32],
    cell_static_mult: &[f32],
    deg_to_meters: f64,
    cur: usize,
    nb: usize,
    elev_from: f64,
) -> f64 {
    let lon_cur = mesh.cell_lon[cur] as f64;
    let lat_cur = mesh.cell_lat[cur] as f64;
    let cos_cur = cos_lat_arr[cur] as f64;
    let d_lat_m = (mesh.cell_lat[nb] as f64 - lat_cur) * deg_to_meters;
    let d_lon_m = (mesh.cell_lon[nb] as f64 - lon_cur) * deg_to_meters * (cos_cur + cos_lat_arr[nb] as f64) * 0.5;
    let step_dist = (d_lon_m * d_lon_m + d_lat_m * d_lat_m).sqrt();
    let elev_to = elevation_meters[nb] as f64;
    let climb = if elev_to >= elev_from { elev_to - elev_from } else { elev_from - elev_to };
    let elev_factor = if elev_to <= 550.0 {
        0.85 + climb / 900.0
    } else if elev_to <= 1300.0 {
        1.15 + (elev_to - 550.0) / 650.0 + climb / 750.0
    } else {
        min(8.0, 3.6 + (elev_to - 1300.0) / 360.0 + climb / 500.0)
    };
    max(1e-3, step_dist * elev_factor * cell_static_mult[nb] as f64)
}

/// Part of `generateSubdivisions`: `meta`, `mesh`, `cells`, `polities`, `settlements`, `n` and what
/// goes with them.
pub fn subdivisions_preserved_provinces(state: &mut WorldState) -> SubdivisionsPreservedProvinces {
    let n = state.mesh.cell_count as usize;
    if state.namebases.is_empty() {
        state.namebases = clone_built_in_namebases();
    }
    let rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:subdivisions"));
    let radius_m = state.meta.planet_radius_meters;
    let deg_to_meters = (std::f64::consts::PI / 180.0) * radius_m;
    let mut polity_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, p) in state.polities.iter().enumerate() {
        polity_by_id.insert(p.id, i);
    }
    let mut settlement_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, s) in state.settlements.iter().enumerate() {
        settlement_by_id.insert(s.id, i);
    }
    let river_threshold = min(26.0, max(9.5, 13.5 * det_pow(max(1.0, n as f64) / 4000.0, -0.22)));
    let major_river_flux = river_threshold * 1.5;
    let inv_major_river2 = 1.0 / (major_river_flux * 2.0);
    let biome_mult = biome_mult_table();
    // Precompute dry-land mask, cosLat (engine-independent detCos), and per-cell biome*river multiplier once
    let mut dry_mask = vec![0u8; n];
    let mut cos_lat_arr = vec![0f32; n];
    let mut cell_static_mult = vec![0f32; n];
    let mut dry_count_by_polity: FxHashMap<u32, u32> = FxHashMap::default();
    let mut max_reserved_prov_id: u32 = 0;
    let mut max_reserved_muni_id: u32 = 0;
    {
        let cells = &state.cells;
        for c in 0..n {
            let pin = cells.pinned_mask[c];
            if (pin & PIN_PROVINCE) != 0 {
                let id = cells.province_id[c] as u32;
                if id > max_reserved_prov_id {
                    max_reserved_prov_id = id;
                }
            }
            if (pin & PIN_MUNICIPALITY) != 0 {
                let id = cells.municipality_id[c] as u32;
                if id > max_reserved_muni_id {
                    max_reserved_muni_id = id;
                }
            }
            if cells.elevation_meters[c] as f64 >= 0.0 && cells.waterbody_id[c] == -1 {
                dry_mask[c] = 1;
                let pid = cells.polity_id[c] as u32;
                if pid > 0 {
                    *dry_count_by_polity.entry(pid).or_insert(0) += 1;
                    cos_lat_arr[c] = det_cos(deg_to_rad(state.mesh.cell_lat[c] as f64)) as f32;
                    let bm = biome_mult.get(cells.biome_id[c] as usize).copied().unwrap_or(1.0) as f64;
                    let flux = cells.runoff_flux[c] as f64;
                    let rf = if flux > major_river_flux {
                        min(5.5, 3.2 + (flux - major_river_flux) * inv_major_river2)
                    } else {
                        1.0
                    };
                    cell_static_mult[c] = (bm * rf) as f32;
                }
            }
        }
    }
    // =========================================================================
    // Phase 1 — Unified Multi-Source Province Partition (strictly within polity)
    // =========================================================================
    let mut prov_arena: Vec<Province> = Vec::new();
    let mut preserved_provinces: Vec<usize> = Vec::new();
    let mut preserved_prov_seat_ids: FxHashSet<u32> = FxHashSet::default();
    for prev in &state.provinces {
        if !prev.pinned {
            continue;
        }
        let Some(&pol_i) = polity_by_id.get(&prev.polity_id) else {
            continue;
        };
        let Some(&seat_i) = settlement_by_id.get(&prev.seat_settlement_id) else {
            continue;
        };
        if state.settlements[seat_i].polity_id != state.polities[pol_i].id {
            continue;
        }
        prov_arena.push(prev.clone());
        preserved_provinces.push(prov_arena.len() - 1);
        preserved_prov_seat_ids.insert(prev.seat_settlement_id);
        if prev.id > max_reserved_prov_id {
            max_reserved_prov_id = prev.id;
        }
    }
    let mut next_prov_id = max_reserved_prov_id + 1;
    let mut settlements_by_polity: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    for (i, s) in state.settlements.iter().enumerate() {
        if s.polity_id == 0 {
            continue;
        }
        settlements_by_polity.entry(s.polity_id).or_default().push(i);
    }
    let mut provinces: Vec<usize> = preserved_provinces.clone();
    let mut provinces_by_polity: JsMap<u32, Vec<usize>> = fmg_js::collections::js_map();
    for &pi in &preserved_provinces {
        provinces_by_polity.entry(prov_arena[pi].polity_id).or_default().push(pi);
    }
    let mut sorted_polities: Vec<usize> = (0..state.polities.len()).collect();
    {
        let polities = &state.polities;
        fmg_js::sort::v8_sort_copy(&mut sorted_polities, |a, b| polities[a].id as f64 - polities[b].id as f64);
    }
    let settlements = &state.settlements;
    for &pol_i in &sorted_polities {
        let pol = &state.polities[pol_i];
        if dry_count_by_polity.get(&pol.id).copied().unwrap_or(0) == 0 {
            continue;
        }
        let Some(p_setts) = settlements_by_polity.get(&pol.id) else {
            continue;
        };
        if p_setts.is_empty() {
            continue;
        }

        let cap = settlement_by_id.get(&pol.capital_settlement_id).copied();
        let mut anchors: Vec<usize> = Vec::new();
        let mut used_anchor_ids: FxHashSet<u32> = FxHashSet::default();
        let mut used_anchor_cells: FxHashSet<u32> = FxHashSet::default();

        for &existing in provinces_by_polity.get(&pol.id).map(|v| v.as_slice()).unwrap_or(&[]) {
            let seat_id = prov_arena[existing].seat_settlement_id;
            used_anchor_ids.insert(seat_id);
            if let Some(&si) = settlement_by_id.get(&seat_id) {
                used_anchor_cells.insert(settlements[si].cell_id);
            }
        }

        let mut push_anchor = |s: Option<usize>, anchors: &mut Vec<usize>| {
            let Some(si) = s else {
                return;
            };
            let st = &settlements[si];
            if st.polity_id != pol.id {
                return;
            }
            if used_anchor_ids.contains(&st.id) || used_anchor_cells.contains(&st.cell_id) {
                return;
            }
            used_anchor_ids.insert(st.id);
            used_anchor_cells.insert(st.cell_id);
            anchors.push(si);
        };

        if let Some(ci) = cap {
            if settlements[ci].polity_id == pol.id {
                push_anchor(Some(ci), &mut anchors);
            }
        }
        let mut provincials: Vec<usize> = p_setts
            .iter()
            .copied()
            .filter(|&i| {
                settlements[i].administrative_tier == AdministrativeTier::Provincial
                    && settlements[i].id != pol.capital_settlement_id
            })
            .collect();
        fmg_js::sort::v8_sort_copy(&mut provincials, |a, b| settlements[a].id as f64 - settlements[b].id as f64);
        for &s in &provincials {
            push_anchor(Some(s), &mut anchors);
        }

        if anchors.is_empty() && provinces_by_polity.get(&pol.id).map_or(0, |v| v.len()) == 0 {
            let mut sorted: Vec<usize> = p_setts.clone();
            fmg_js::sort::v8_sort_copy(&mut sorted, |a, b| settlements[a].id as f64 - settlements[b].id as f64);
            push_anchor(sorted.first().copied(), &mut anchors);
        }

        let list = provinces_by_polity.entry(pol.id).or_default();
        let has_capital_prov_already = list.iter().any(|&p| prov_arena[p].is_capital_province);

        for (i, &seat_i) in anchors.iter().enumerate() {
            let seat = &settlements[seat_i];
            if preserved_prov_seat_ids.contains(&seat.id) {
                continue;
            }
            let is_capital_province =
                !has_capital_prov_already && (seat.id == pol.capital_settlement_id || (i == 0 && cap.is_none()));
            let prov = Province {
                id: next_prov_id,
                polity_id: pol.id,
                seat_settlement_id: seat.id,
                name: String::new(),
                form: String::new(),
                full_name: String::new(),
                color_hex: derive_subdivision_color_hex(pol.id as f64, 0.0, SubdivisionTier::Province),
                tint_index: 0,
                is_capital_province,
                pinned: false,
            };
            next_prov_id += 1;
            prov_arena.push(prov);
            provinces.push(prov_arena.len() - 1);
            list.push(prov_arena.len() - 1);
        }
    }
    fmg_js::sort::v8_sort_copy(&mut provinces, |a, b| prov_arena[a].id as f64 - prov_arena[b].id as f64);
    let max_prov_id = provinces.last().map_or(0, |&p| prov_arena[p].id);
    let mp = max_prov_id as usize + 1;
    let mut prov_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    let mut prov_polity_arr = vec![0u16; mp];
    let mut prov_culture_arr = vec![0u16; mp];
    let mut prov_seat_cell_arr = vec![-1i32; mp];
    let cells = &mut state.cells;
    for &pi in &provinces {
        let prov = &prov_arena[pi];
        let id = prov.id as usize;
        prov_by_id.insert(prov.id, pi);
        prov_polity_arr[id] = prov.polity_id as u16;
        if let Some(&si) = settlement_by_id.get(&prov.seat_settlement_id) {
            let seat = &settlements[si];
            prov_seat_cell_arr[id] = seat.cell_id as i32;
            prov_culture_arr[id] =
                if seat.culture_id > 0 { seat.culture_id as u16 } else { cells.culture_id[seat.cell_id as usize] };
        }
    }
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_PROVINCE) == 0 {
            cells.province_id[c] = 0;
        }
    }
    let mut best_cost = vec![1e15f64; n];
    let mut owner_prov = vec![0u16; n];
    let mut heap = MinHeap::new();
    for &pi in &provinces {
        let prov = &prov_arena[pi];
        let seat_cell = prov_seat_cell_arr[prov.id as usize];
        if seat_cell < 0 {
            continue;
        }
        let sc = seat_cell as usize;
        if dry_mask[sc] == 0
            || cells.polity_id[sc] as u32 != prov.polity_id
            || (cells.pinned_mask[sc] & PIN_PROVINCE) != 0
            || owner_prov[sc] != 0
        {
            continue;
        }
        best_cost[sc] = 0.0;
        owner_prov[sc] = prov.id as u16;
        cells.province_id[sc] = prov.id as u16;
        heap.push(sc as u32, 0.0);
    }
    // Cache per-directed-edge base step cost from Phase 1 to reuse verbatim in Phase 2 (0 = uncomputed)
    let mut cached_edge_cost = vec![0f32; state.mesh.cell_neighbor_ids.len()];
    let mesh = &state.mesh;
    while heap.size() > 0 {
        let cur_cost = heap.peek_key();
        let cur = heap.pop_id() as usize;
        if cur_cost > best_cost[cur] + 1e-4 {
            continue;
        }

        let prov_id = owner_prov[cur];
        let pid = prov_polity_arr[prov_id as usize];
        if pid == 0 {
            continue;
        }
        let seat_culture = prov_culture_arr[prov_id as usize];

        let ns = mesh.cell_neighbor_offsets[cur] as usize;
        let ne = mesh.cell_neighbor_offsets[cur + 1] as usize;
        let e_cur = cells.elevation_meters[cur] as f64;
        let elev_from = if e_cur > 0.0 { e_cur } else { 0.0 };

        for i in ns..ne {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if dry_mask[nb] == 0 || cells.polity_id[nb] != pid || (cells.pinned_mask[nb] & PIN_PROVINCE) != 0 {
                continue;
            }

            let mut base_cost = cached_edge_cost[i] as f64;
            if base_cost == 0.0 {
                base_cost = subdivision_edge_base_cost(
                    mesh,
                    &cells.elevation_meters,
                    &cos_lat_arr,
                    &cell_static_mult,
                    deg_to_meters,
                    cur,
                    nb,
                    elev_from,
                );
                cached_edge_cost[i] = base_cost as f32;
            }

            let nb_culture = cells.culture_id[nb];
            let step_cost =
                if seat_culture > 0 && nb_culture > 0 && nb_culture != seat_culture { base_cost * 1.25 } else { base_cost };
            let next_cost = cur_cost + step_cost;
            if next_cost < best_cost[nb] {
                best_cost[nb] = next_cost;
                owner_prov[nb] = prov_id;
                cells.province_id[nb] = prov_id;
                heap.push(nb as u32, next_cost);
            }
        }
    }
    SubdivisionsPreservedProvinces {
        best_cost,
        cached_edge_cost,
        cell_static_mult,
        cos_lat_arr,
        deg_to_meters,
        dry_mask,
        heap,
        max_prov_id,
        max_reserved_muni_id,
        n,
        polity_by_id,
        preserved_provinces,
        prov_arena,
        prov_by_id,
        prov_seat_cell_arr,
        provinces,
        provinces_by_polity,
        radius_m,
        rng,
        settlement_by_id,
    }
}
