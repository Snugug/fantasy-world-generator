//! Part of preserved-municipalities.ts: the provinces finished once partitioned — stray island
//! and exclave cells given to their polity's nearest province seat, each polity's provinces
//! tinted apart from their neighbours, and every unpinned province named.

use super::assign_greedy_tint_indices::assign_greedy_tint_indices;
use super::preserved_provinces::SubdivisionsPreservedProvinces;
use crate::core::geo::haversine_meters;
use crate::core::{derive_subdivision_color_hex, SubdivisionTier, WorldState, PIN_PROVINCE};
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_province_name, NameSet, ProvinceNamingOptions};
use rustc_hash::{FxHashMap, FxHashSet};

/// Island / exclave fallback + water/unclaimed cleanup.
pub(super) fn claim_stray_cells(state: &mut WorldState, pp: &SubdivisionsPreservedProvinces) {
    let cells = &mut state.cells;
    for c in 0..pp.n {
        if (cells.pinned_mask[c] & PIN_PROVINCE) != 0 {
            continue;
        }
        let pid = cells.polity_id[c] as u32;
        if pp.dry_mask[c] == 0 || pid == 0 {
            cells.province_id[c] = 0;
            continue;
        }
        if cells.province_id[c] == 0 {
            let best_id = nearest_province_seat(&state.mesh, pp, pid, c);
            if best_id > 0 {
                cells.province_id[c] = best_id as u16;
            }
        }
    }
}

/// The province of polity `pid` whose seat is nearest cell `c` (the lower id on a tie; `0` = none).
fn nearest_province_seat(mesh: &crate::core::MeshGraph, pp: &SubdivisionsPreservedProvinces, pid: u32, c: usize) -> u32 {
    let Some(p_provs) = pp.provinces_by_polity.get(&pid) else {
        return 0;
    };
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
        let d = haversine_meters(lon_c, lat_c, mesh.cell_lon[sc] as f64, mesh.cell_lat[sc] as f64, pp.radius_m);
        if d < best_dist || (d == best_dist && prov.id < best_id) {
            best_dist = d;
            best_id = prov.id;
        }
    }
    best_id
}

/// Border detection + intra-polity province adjacency: which provinces touch another polity
/// (by province id), and which provinces of the same polity touch.
pub(super) struct ProvinceContacts {
    pub(super) is_border_prov: Vec<u8>,
    pub(super) prov_adjacency: FxHashMap<u32, FxHashSet<u32>>,
}

pub(super) fn province_contacts(state: &WorldState, pp: &SubdivisionsPreservedProvinces) -> ProvinceContacts {
    let max_prov_id = pp.max_prov_id as usize;
    let mut out = ProvinceContacts { is_border_prov: vec![0u8; max_prov_id + 1], prov_adjacency: FxHashMap::default() };
    for &pi in &pp.provinces {
        out.prov_adjacency.insert(pp.prov_arena[pi].id, FxHashSet::default());
    }
    let (mesh, cells) = (&state.mesh, &state.cells);
    for c in 0..pp.n {
        let p_a = cells.province_id[c] as u32;
        if pp.dry_mask[c] == 0 || p_a == 0 {
            continue;
        }
        let pol_a = cells.polity_id[c];
        for &nb in &mesh.cell_neighbor_ids[mesh.cell_neighbor_offsets[c] as usize..mesh.cell_neighbor_offsets[c + 1] as usize] {
            let nb = nb as usize;
            if pp.dry_mask[nb] == 0 {
                continue;
            }
            let pol_b = cells.polity_id[nb];
            if pol_b > 0 && pol_b != pol_a {
                if p_a as usize <= max_prov_id {
                    out.is_border_prov[p_a as usize] = 1;
                }
            } else if pol_b == pol_a {
                let p_b = cells.province_id[nb] as u32;
                if p_b > 0 && p_b != p_a {
                    if let Some(set) = out.prov_adjacency.get_mut(&p_a) {
                        set.insert(p_b);
                    }
                    if let Some(set) = out.prov_adjacency.get_mut(&p_b) {
                        set.insert(p_a);
                    }
                }
            }
        }
    }
    out
}

/// Tints each polity's provinces apart from their neighbours, starting at its capital province.
pub(super) fn tint_provinces(pp: &mut SubdivisionsPreservedProvinces, prov_adjacency: &FxHashMap<u32, FxHashSet<u32>>) {
    for (&pid, p_provs) in pp.provinces_by_polity.iter() {
        let cap_prov = p_provs.iter().copied().find(|&p| pp.prov_arena[p].is_capital_province).or_else(|| p_provs.first().copied());
        let anchor = cap_prov.map(|p| pp.prov_arena[p].id);
        assign_greedy_tint_indices(&mut pp.prov_arena, p_provs, prov_adjacency, anchor);
        for &pi in p_provs {
            let prov = &mut pp.prov_arena[pi];
            if !prov.pinned {
                prov.color_hex = derive_subdivision_color_hex(pid as f64, prov.tint_index as f64, SubdivisionTier::Province);
            }
        }
    }
}

/// Names every unpinned province after its seat, in its seat culture's language, never reusing a
/// polity's or a kept province's name.
pub(super) fn name_provinces(state: &WorldState, pp: &mut SubdivisionsPreservedProvinces, is_border_prov: &[u8]) {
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
        let seat_culture = if seat.culture_id > 0 { seat.culture_id } else { state.cells.culture_id[seat.cell_id as usize] as u32 };
        let namebase = resolve_culture_language_namebase(state, Some(seat_culture));
        let is_city_state = pol.name.starts_with("Free City") && pp.provinces_by_polity.get(&pol.id).map_or(0, |v| v.len()) == 1;
        let options = ProvinceNamingOptions {
            is_capital_province: prov.is_capital_province,
            is_border_province: is_border_prov.get(prov.id as usize).copied() == Some(1),
            is_city_state,
            used_names: Some(&mut used_province_names),
        };
        let named = generate_province_name(namebase, pol.regime, &seat.name, &mut pp.rng, options);
        let prov = &mut pp.prov_arena[pi];
        prov.name = named.name;
        prov.form = named.form;
        prov.full_name = named.full_name;
    }
}
