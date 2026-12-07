//! Port of packages/generator/src/subdivisions/preserved-municipalities.ts.
//!
//! Like the provinces, every `Municipality` lives once in `muni_arena`; the lists hold arena indices.

use super::assign_greedy_tint_indices::assign_greedy_tint_indices;
use super::preserved_provinces::{subdivision_edge_base_cost, SubdivisionsPreservedProvinces};
use crate::core::{
    derive_subdivision_color_hex, AdministrativeTier, Municipality, SubdivisionTier, WorldState, PIN_MUNICIPALITY,
    PIN_PROVINCE,
};
use crate::gen::det_geo::haversine_meters;
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_province_name, NameSet, ProvinceNamingOptions};
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// What `subdivisionsPreservedMunicipalities` hands on.
pub struct SubdivisionsPreservedMunicipalities {
    pub muni_seat_cell_arr: Vec<i32>,
    pub muni_arena: Vec<Municipality>,
    /// `municipalities`: arena indices, sorted by id.
    pub municipalities: Vec<usize>,
    pub municipalities_by_prov: JsMap<u32, Vec<usize>>,
    pub preserved_municipalities: Vec<usize>,
}

/// Part of `generateSubdivisions`: `isBorderProv`, `provAdjacency`, `usedProvinceNames`,
/// `preservedMunicipalities`, `preservedMuniSeatIds`, `nextMuniId` and what goes with them.
pub fn subdivisions_preserved_municipalities(
    state: &mut WorldState,
    pp: &mut SubdivisionsPreservedProvinces,
) -> SubdivisionsPreservedMunicipalities {
    let n = pp.n;
    let radius_m = pp.radius_m;
    // Island / exclave fallback + water/unclaimed cleanup
    {
        let mesh = &state.mesh;
        let cells = &mut state.cells;
        for c in 0..n {
            if (cells.pinned_mask[c] & PIN_PROVINCE) != 0 {
                continue;
            }
            if pp.dry_mask[c] == 0 {
                cells.province_id[c] = 0;
                continue;
            }
            let pid = cells.polity_id[c] as u32;
            if pid == 0 {
                cells.province_id[c] = 0;
                continue;
            }
            if cells.province_id[c] == 0 {
                let Some(p_provs) = pp.provinces_by_polity.get(&pid) else {
                    continue;
                };
                if p_provs.is_empty() {
                    continue;
                }
                let mut best_id: u32 = 0;
                let mut best_dist = f64::INFINITY;
                let lon_c = mesh.cell_lon[c] as f64;
                let lat_c = mesh.cell_lat[c] as f64;
                for &pi in p_provs {
                    let prov = &pp.prov_arena[pi];
                    let sc = pp.prov_seat_cell_arr.get(prov.id as usize).copied().unwrap_or(-1);
                    if sc < 0 {
                        continue;
                    }
                    let sc = sc as usize;
                    let d = haversine_meters(lon_c, lat_c, mesh.cell_lon[sc] as f64, mesh.cell_lat[sc] as f64, radius_m);
                    if d < best_dist || (d == best_dist && prov.id < best_id) {
                        best_dist = d;
                        best_id = prov.id;
                    }
                }
                if best_id > 0 {
                    cells.province_id[c] = best_id as u16;
                }
            }
        }
    }
    // Border detection + intra-polity province adjacency
    let max_prov_id = pp.max_prov_id as usize;
    let mut is_border_prov = vec![0u8; max_prov_id + 1];
    let mut prov_adjacency: FxHashMap<u32, FxHashSet<u32>> = FxHashMap::default();
    for &pi in &pp.provinces {
        prov_adjacency.insert(pp.prov_arena[pi].id, FxHashSet::default());
    }
    {
        let mesh = &state.mesh;
        let cells = &state.cells;
        for c in 0..n {
            if pp.dry_mask[c] == 0 {
                continue;
            }
            let p_a = cells.province_id[c] as u32;
            if p_a == 0 {
                continue;
            }
            let pol_a = cells.polity_id[c];
            let ns = mesh.cell_neighbor_offsets[c] as usize;
            let ne = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in ns..ne {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if pp.dry_mask[nb] == 0 {
                    continue;
                }
                let pol_b = cells.polity_id[nb];
                if pol_b > 0 && pol_b != pol_a {
                    if p_a as usize <= max_prov_id {
                        is_border_prov[p_a as usize] = 1;
                    }
                } else if pol_b == pol_a {
                    let p_b = cells.province_id[nb] as u32;
                    if p_b > 0 && p_b != p_a {
                        if let Some(set) = prov_adjacency.get_mut(&p_a) {
                            set.insert(p_b);
                        }
                        if let Some(set) = prov_adjacency.get_mut(&p_b) {
                            set.insert(p_a);
                        }
                    }
                }
            }
        }
    }
    for (&pid, p_provs) in pp.provinces_by_polity.iter() {
        let cap_prov = p_provs
            .iter()
            .copied()
            .find(|&p| pp.prov_arena[p].is_capital_province)
            .or_else(|| p_provs.first().copied());
        let anchor = cap_prov.map(|p| pp.prov_arena[p].id);
        assign_greedy_tint_indices(&mut pp.prov_arena, p_provs, &prov_adjacency, anchor);
        for &pi in p_provs {
            let prov = &mut pp.prov_arena[pi];
            if !prov.pinned {
                prov.color_hex = derive_subdivision_color_hex(pid as f64, prov.tint_index as f64, SubdivisionTier::Province);
            }
        }
    }
    let mut used_province_names: NameSet = state.polities.iter().map(|p| p.name.clone()).collect();
    for &pi in &pp.preserved_provinces {
        used_province_names.insert(pp.prov_arena[pi].name.clone());
    }
    for k in 0..pp.provinces.len() {
        let pi = pp.provinces[k];
        let prov = &pp.prov_arena[pi];
        if prov.pinned {
            continue;
        }
        let Some(&pol_i) = pp.polity_by_id.get(&prov.polity_id) else {
            continue;
        };
        let Some(&seat_i) = pp.settlement_by_id.get(&prov.seat_settlement_id) else {
            continue;
        };
        let pol = &state.polities[pol_i];
        let seat = &state.settlements[seat_i];
        let seat_culture =
            if seat.culture_id > 0 { seat.culture_id } else { state.cells.culture_id[seat.cell_id as usize] as u32 };
        let namebase = resolve_culture_language_namebase(state, Some(seat_culture));
        let is_city_state = pol.name.starts_with("Free City")
            && pp.provinces_by_polity.get(&pol.id).map_or(0, |v| v.len()) == 1;
        let named = generate_province_name(
            namebase,
            pol.regime,
            &seat.name,
            &mut pp.rng,
            ProvinceNamingOptions {
                is_capital_province: prov.is_capital_province,
                is_border_province: is_border_prov.get(prov.id as usize).copied() == Some(1),
                is_city_state,
                used_names: Some(&mut used_province_names),
            },
        );
        let prov = &mut pp.prov_arena[pi];
        prov.name = named.name;
        prov.form = named.form;
        prov.full_name = named.full_name;
    }
    // =========================================================================
    // Phase 2 — Unified Multi-Source Municipality Partition (strictly within province)
    // =========================================================================
    let mut muni_arena: Vec<Municipality> = Vec::new();
    let mut preserved_municipalities: Vec<usize> = Vec::new();
    let mut preserved_muni_seat_ids: FxHashSet<u32> = FxHashSet::default();
    let mut max_reserved_muni_id = pp.max_reserved_muni_id;
    for prev in &state.municipalities {
        if !prev.pinned {
            continue;
        }
        let Some(&parent_i) = pp.prov_by_id.get(&prev.province_id) else {
            continue;
        };
        let Some(&seat_i) = pp.settlement_by_id.get(&prev.seat_settlement_id) else {
            continue;
        };
        if state.cells.province_id[state.settlements[seat_i].cell_id as usize] as u32 != pp.prov_arena[parent_i].id {
            continue;
        }
        muni_arena.push(prev.clone());
        preserved_municipalities.push(muni_arena.len() - 1);
        preserved_muni_seat_ids.insert(prev.seat_settlement_id);
        if prev.id > max_reserved_muni_id {
            max_reserved_muni_id = prev.id;
        }
    }
    pp.max_reserved_muni_id = max_reserved_muni_id;
    let mut next_muni_id = max_reserved_muni_id + 1;
    let settlements = &state.settlements;
    let mut municipal_seats_by_prov: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    for (i, s) in settlements.iter().enumerate() {
        if s.administrative_tier != AdministrativeTier::Municipal || s.polity_id == 0 {
            continue;
        }
        let p_id = state.cells.province_id[s.cell_id as usize] as u32;
        if p_id == 0 {
            continue;
        }
        municipal_seats_by_prov.entry(p_id).or_default().push(i);
    }
    let mut municipalities: Vec<usize> = preserved_municipalities.clone();
    let mut municipalities_by_prov: JsMap<u32, Vec<usize>> = fmg_js::collections::js_map();
    for &mi in &preserved_municipalities {
        municipalities_by_prov.entry(muni_arena[mi].province_id).or_default().push(mi);
    }
    for &pi in &pp.provinces {
        let prov = &pp.prov_arena[pi];
        let list = municipalities_by_prov.entry(prov.id).or_default();
        let mut used_seat_ids: FxHashSet<u32> = list.iter().map(|&m| muni_arena[m].seat_settlement_id).collect();
        let mut used_seat_cells: FxHashSet<u32> = FxHashSet::default();
        for &m in list.iter() {
            if let Some(&si) = pp.settlement_by_id.get(&muni_arena[m].seat_settlement_id) {
                used_seat_cells.insert(settlements[si].cell_id);
            }
        }

        let mut anchors: Vec<usize> = Vec::new();
        let mut push_muni_anchor = |s: Option<usize>, anchors: &mut Vec<usize>| {
            let Some(si) = s else {
                return;
            };
            let st = &settlements[si];
            if used_seat_ids.contains(&st.id) || used_seat_cells.contains(&st.cell_id) {
                return;
            }
            if state.cells.province_id[st.cell_id as usize] as u32 != prov.id && st.id != prov.seat_settlement_id {
                return;
            }
            used_seat_ids.insert(st.id);
            used_seat_cells.insert(st.cell_id);
            anchors.push(si);
        };

        let prov_seat = pp.settlement_by_id.get(&prov.seat_settlement_id).copied();
        push_muni_anchor(prov_seat, &mut anchors);
        let mut local_municipals: Vec<usize> = municipal_seats_by_prov.get(&prov.id).cloned().unwrap_or_default();
        fmg_js::sort::v8_sort_copy(&mut local_municipals, |a, b| settlements[a].id as f64 - settlements[b].id as f64);
        for &s in &local_municipals {
            push_muni_anchor(Some(s), &mut anchors);
        }

        for &seat_i in &anchors {
            let seat = &settlements[seat_i];
            if preserved_muni_seat_ids.contains(&seat.id) {
                continue;
            }
            let muni = Municipality {
                id: next_muni_id,
                polity_id: prov.polity_id,
                province_id: prov.id,
                seat_settlement_id: seat.id,
                name: String::new(),
                form: String::new(),
                full_name: String::new(),
                color_hex: derive_subdivision_color_hex(prov.polity_id as f64, 0.0, SubdivisionTier::Municipality),
                tint_index: 0,
                pinned: false,
            };
            next_muni_id += 1;
            muni_arena.push(muni);
            municipalities.push(muni_arena.len() - 1);
            list.push(muni_arena.len() - 1);
        }
    }
    fmg_js::sort::v8_sort_copy(&mut municipalities, |a, b| muni_arena[a].id as f64 - muni_arena[b].id as f64);
    let max_muni_id = municipalities.last().map_or(0, |&m| muni_arena[m].id) as usize;
    let mut muni_prov_arr = vec![0u16; max_muni_id + 1];
    let mut muni_seat_cell_arr = vec![-1i32; max_muni_id + 1];
    for &mi in &municipalities {
        let muni = &muni_arena[mi];
        muni_prov_arr[muni.id as usize] = muni.province_id as u16;
        if let Some(&si) = pp.settlement_by_id.get(&muni.seat_settlement_id) {
            muni_seat_cell_arr[muni.id as usize] = settlements[si].cell_id as i32;
        }
    }
    let mesh = &state.mesh;
    let cells = &mut state.cells;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_MUNICIPALITY) == 0 {
            cells.municipality_id[c] = 0;
        }
    }
    pp.best_cost.fill(1e15);
    let best_cost = &mut pp.best_cost;
    let mut owner_muni = vec![0u16; n];
    for &mi in &municipalities {
        let muni = &muni_arena[mi];
        let seat_cell = muni_seat_cell_arr[muni.id as usize];
        if seat_cell < 0 {
            continue;
        }
        let sc = seat_cell as usize;
        if pp.dry_mask[sc] == 0
            || cells.province_id[sc] as u32 != muni.province_id
            || (cells.pinned_mask[sc] & PIN_MUNICIPALITY) != 0
            || owner_muni[sc] != 0
        {
            continue;
        }
        best_cost[sc] = 0.0;
        owner_muni[sc] = muni.id as u16;
        cells.municipality_id[sc] = muni.id as u16;
        pp.heap.push(sc as u32, 0.0);
    }
    while pp.heap.size() > 0 {
        let cur_cost = pp.heap.peek_key();
        let cur = pp.heap.pop_id() as usize;
        if cur_cost > best_cost[cur] + 1e-4 {
            continue;
        }

        let muni_id = owner_muni[cur];
        let prov_id = muni_prov_arr[muni_id as usize];
        if prov_id == 0 {
            continue;
        }

        let ns = mesh.cell_neighbor_offsets[cur] as usize;
        let ne = mesh.cell_neighbor_offsets[cur + 1] as usize;
        let e_cur = cells.elevation_meters[cur] as f64;
        let elev_from = if e_cur > 0.0 { e_cur } else { 0.0 };

        for i in ns..ne {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if pp.dry_mask[nb] == 0 || cells.province_id[nb] != prov_id || (cells.pinned_mask[nb] & PIN_MUNICIPALITY) != 0 {
                continue;
            }

            let mut base_cost = pp.cached_edge_cost[i] as f64;
            if base_cost == 0.0 {
                base_cost = subdivision_edge_base_cost(
                    mesh,
                    &cells.elevation_meters,
                    &pp.cos_lat_arr,
                    &pp.cell_static_mult,
                    pp.deg_to_meters,
                    cur,
                    nb,
                    elev_from,
                );
                pp.cached_edge_cost[i] = base_cost as f32;
            }

            let next_cost = cur_cost + base_cost;
            if next_cost < best_cost[nb] {
                best_cost[nb] = next_cost;
                owner_muni[nb] = muni_id;
                cells.municipality_id[nb] = muni_id;
                pp.heap.push(nb as u32, next_cost);
            }
        }
    }
    SubdivisionsPreservedMunicipalities {
        muni_seat_cell_arr,
        muni_arena,
        municipalities,
        municipalities_by_prov,
        preserved_municipalities,
    }
}
