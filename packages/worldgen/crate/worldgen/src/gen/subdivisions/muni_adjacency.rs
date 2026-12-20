//! Implements `subdivisions_muni_adjacency` for subdivisions.

use super::assign_greedy_tint_indices::assign_greedy_tint_indices;
use super::preserved_municipalities::SubdivisionsPreservedMunicipalities;
use super::preserved_provinces::SubdivisionsPreservedProvinces;
use crate::core::geo::haversine_meters;
use crate::core::{
    derive_subdivision_color_hex, AdministrativeTier, Municipality, SubdivisionTier, WorldState, PIN_MUNICIPALITY,
};
use crate::gen::naming::{generate_municipality_name, MunicipalityNamingOptions, NameSet};
use rustc_hash::{FxHashMap, FxHashSet};

fn assign_exclave_municipalities(
    state: &mut WorldState,
    pp: &SubdivisionsPreservedProvinces,
    muni_seat_cell_arr: &[i32],
    muni_arena: &[Municipality],
    municipalities_by_prov: &std::collections::BTreeMap<u32, Vec<usize>>,
) {
    // Same-province exclave/island fallback + water/unclaimed cleanup
    let mesh = &state.mesh;
    let cells = &mut state.cells;
    for c in 0..pp.n {
        if (cells.pinned_mask[c] & PIN_MUNICIPALITY) != 0 {
            continue;
        }
        if pp.dry_mask[c] == 0 {
            cells.municipality_id[c] = 0;
            continue;
        }
        let prov_id = cells.province_id[c] as u32;
        if prov_id == 0 {
            cells.municipality_id[c] = 0;
            continue;
        }
        if cells.municipality_id[c] != 0 {
            continue;
        }
        let Some(p_munis) = municipalities_by_prov.get(&prov_id) else {
            continue;
        };
        if p_munis.is_empty() {
            continue;
        }
        let mut best_id: u32 = 0;
        let mut best_dist = f64::INFINITY;
        let lon_c = mesh.cell_lon[c] as f64;
        let lat_c = mesh.cell_lat[c] as f64;
        for &mi in p_munis {
            let muni = &muni_arena[mi];
            let sc = muni_seat_cell_arr.get(muni.id as usize).copied().unwrap_or(-1);
            if sc < 0 {
                continue;
            }
            let sc = sc as usize;
            let d = haversine_meters(lon_c, lat_c, mesh.cell_lon[sc] as f64, mesh.cell_lat[sc] as f64, pp.radius_m);
            if d < best_dist || (d == best_dist && muni.id < best_id) {
                best_dist = d;
                best_id = muni.id;
            }
        }
        if best_id > 0 {
            cells.municipality_id[c] = best_id as u16;
        }
    }
}

fn build_municipality_adjacency(
    state: &WorldState,
    pp: &SubdivisionsPreservedProvinces,
    municipalities: &[usize],
    muni_arena: &[Municipality],
) -> FxHashMap<u32, FxHashSet<u32>> {
    let mut muni_adjacency: FxHashMap<u32, FxHashSet<u32>> = FxHashMap::default();
    for &mi in municipalities {
        muni_adjacency.insert(muni_arena[mi].id, FxHashSet::default());
    }
    let mesh = &state.mesh;
    let cells = &state.cells;
    for c in 0..pp.n {
        if pp.dry_mask[c] == 0 {
            continue;
        }
        let m_a = cells.municipality_id[c] as u32;
        if m_a == 0 {
            continue;
        }
        let p_a = cells.province_id[c];
        let ns = mesh.cell_neighbor_offsets[c] as usize;
        let ne = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in ns..ne {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if pp.dry_mask[nb] == 0 || cells.province_id[nb] != p_a {
                continue;
            }
            let m_b = cells.municipality_id[nb] as u32;
            if m_b > 0 && m_b != m_a {
                if let Some(set) = muni_adjacency.get_mut(&m_a) {
                    set.insert(m_b);
                }
                if let Some(set) = muni_adjacency.get_mut(&m_b) {
                    set.insert(m_a);
                }
            }
        }
    }
    muni_adjacency
}

fn tint_province_municipalities(
    pp: &SubdivisionsPreservedProvinces,
    municipalities_by_prov: &std::collections::BTreeMap<u32, Vec<usize>>,
    muni_adjacency: &FxHashMap<u32, FxHashSet<u32>>,
    muni_arena: &mut [Municipality],
) {
    for &pi in &pp.provinces {
        let prov = &pp.prov_arena[pi];
        let Some(p_munis) = municipalities_by_prov.get(&prov.id) else {
            continue;
        };
        if p_munis.is_empty() {
            continue;
        }
        let home_muni = p_munis
            .iter()
            .copied()
            .find(|&m| muni_arena[m].seat_settlement_id == prov.seat_settlement_id)
            .unwrap_or(p_munis[0]);
        let home_id = muni_arena[home_muni].id;
        assign_greedy_tint_indices(muni_arena, p_munis, muni_adjacency, Some(home_id));
        for &mi in p_munis {
            let muni = &mut muni_arena[mi];
            if !muni.pinned {
                muni.color_hex =
                    derive_subdivision_color_hex(prov.polity_id as f64, muni.tint_index as f64, SubdivisionTier::Municipality);
            }
        }
    }
}

fn name_unpinned_municipalities(
    state: &WorldState,
    pp: &mut SubdivisionsPreservedProvinces,
    municipalities: &[usize],
    preserved_municipalities: &[usize],
    muni_arena: &mut [Municipality],
) {
    let mut used_muni_names: NameSet = preserved_municipalities.iter().map(|&m| muni_arena[m].name.clone()).collect();
    for &mi in municipalities {
        let muni = &muni_arena[mi];
        if muni.pinned {
            continue;
        }
        let Some(&pol_i) = pp.polity_by_id.get(&muni.polity_id) else {
            continue;
        };
        let Some(&seat_i) = pp.settlement_by_id.get(&muni.seat_settlement_id) else {
            continue;
        };
        let pol = &state.polities[pol_i];
        let seat = &state.settlements[seat_i];
        let named = generate_municipality_name(
            pol.regime,
            &seat.name,
            &mut pp.rng,
            MunicipalityNamingOptions {
                is_capital: seat.administrative_tier == AdministrativeTier::Capital,
                is_provincial_seat: seat.administrative_tier == AdministrativeTier::Provincial,
                used_names: Some(&mut used_muni_names),
            },
        );
        let muni = &mut muni_arena[mi];
        muni.name = named.name;
        muni.form = named.form;
        muni.full_name = named.full_name;
    }
}

/// Assigns exclave municipalities, builds intra-province adjacency, applies greedy tinting,
/// names municipalities, and writes subdivision results to `state`.
pub fn subdivisions_muni_adjacency(
    state: &mut WorldState,
    mut pp: SubdivisionsPreservedProvinces,
    pm: SubdivisionsPreservedMunicipalities,
) {
    let SubdivisionsPreservedMunicipalities {
        muni_seat_cell_arr,
        mut muni_arena,
        municipalities,
        municipalities_by_prov,
        preserved_municipalities,
    } = pm;

    assign_exclave_municipalities(state, &pp, &muni_seat_cell_arr, &muni_arena, &municipalities_by_prov);
    // Intra-province municipality adjacency & 6-color greedy tinting
    let muni_adjacency = build_municipality_adjacency(state, &pp, &municipalities, &muni_arena);
    tint_province_municipalities(&pp, &municipalities_by_prov, &muni_adjacency, &mut muni_arena);
    name_unpinned_municipalities(state, &mut pp, &municipalities, &preserved_municipalities, &mut muni_arena);

    // =========================================================================
    // Phase 3 — Settlement Back-Reference Sync
    // =========================================================================
    let cells = &state.cells;
    for s in state.settlements.iter_mut() {
        if s.polity_id > 0 {
            s.province_id = Some(cells.province_id[s.cell_id as usize] as u32);
            s.municipality_id = Some(cells.municipality_id[s.cell_id as usize] as u32);
        } else {
            s.province_id = Some(0);
            s.municipality_id = Some(0);
        }
    }
    let mut prov_slots: Vec<Option<_>> = std::mem::take(&mut pp.prov_arena).into_iter().map(Some).collect();
    state.provinces = pp.provinces.iter().map(|&i| prov_slots[i].take().expect("province listed twice")).collect();
    let mut muni_slots: Vec<Option<_>> = muni_arena.into_iter().map(Some).collect();
    state.municipalities = municipalities.iter().map(|&i| muni_slots[i].take().expect("municipality listed twice")).collect();
}
