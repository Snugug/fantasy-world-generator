//! Port of packages/generator/src/subdivisions/preserved-municipalities.ts.
//!
//! Like the provinces, every `Municipality` lives once in `muni_arena`; the lists hold arena indices.

use super::preserved_provinces::SubdivisionsPreservedProvinces;
use super::province_finish::{claim_stray_cells, name_provinces, province_contacts, tint_provinces};
use super::seat_partition::{grow_from_seats, Seat, SeatGrowth};
use crate::core::{
    derive_subdivision_color_hex, AdministrativeTier, Municipality, Province, Settlement, SubdivisionTier, WorldState, PIN_MUNICIPALITY,
};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

/// What `subdivisionsPreservedMunicipalities` hands on.
pub struct SubdivisionsPreservedMunicipalities {
    pub muni_seat_cell_arr: Vec<i32>,
    pub muni_arena: Vec<Municipality>,
    /// `municipalities`: arena indices, sorted by id.
    pub municipalities: Vec<usize>,
    pub municipalities_by_prov: BTreeMap<u32, Vec<usize>>,
    pub preserved_municipalities: Vec<usize>,
}

/// Every municipality: the pinned ones kept from before, then new ones seated per province.
struct MuniSet {
    muni_arena: Vec<Municipality>,
    preserved_municipalities: Vec<usize>,
    preserved_muni_seat_ids: FxHashSet<u32>,
    municipalities: Vec<usize>,
    municipalities_by_prov: BTreeMap<u32, Vec<usize>>,
    next_muni_id: u32,
}

/// The pinned municipalities whose province and seat still exist, the seat still in the province.
fn preserve_pinned_municipalities(state: &WorldState, pp: &mut SubdivisionsPreservedProvinces) -> MuniSet {
    let mut set = MuniSet {
        muni_arena: Vec::new(),
        preserved_municipalities: Vec::new(),
        preserved_muni_seat_ids: FxHashSet::default(),
        municipalities: Vec::new(),
        municipalities_by_prov: BTreeMap::new(),
        next_muni_id: 0,
    };
    let mut max_reserved_muni_id = pp.max_reserved_muni_id;
    for prev in state.municipalities.iter().filter(|m| m.pinned) {
        let Some(&parent_i) = pp.prov_by_id.get(&prev.province_id) else {
            continue;
        };
        let Some(&seat_i) = pp.settlement_by_id.get(&prev.seat_settlement_id) else {
            continue;
        };
        if state.cells.province_id[state.settlements[seat_i].cell_id as usize] as u32 != pp.prov_arena[parent_i].id {
            continue;
        }
        set.muni_arena.push(prev.clone());
        set.preserved_municipalities.push(set.muni_arena.len() - 1);
        set.preserved_muni_seat_ids.insert(prev.seat_settlement_id);
        max_reserved_muni_id = max_reserved_muni_id.max(prev.id);
    }
    pp.max_reserved_muni_id = max_reserved_muni_id;
    set.next_muni_id = max_reserved_muni_id + 1;
    set.municipalities = set.preserved_municipalities.clone();
    for &mi in &set.preserved_municipalities {
        set.municipalities_by_prov.entry(set.muni_arena[mi].province_id).or_default().push(mi);
    }
    set
}

/// The seats of a province's new municipalities: its seat, then its municipal seats by id,
/// skipping seats or seat cells a municipality already holds and settlements outside it.
fn municipality_anchors(
    state: &WorldState,
    prov: &Province,
    (list, set): (&[usize], &MuniSet),
    settlement_by_id: &FxHashMap<u32, usize>,
    local_municipals: &[usize],
) -> Vec<usize> {
    let settlements = &state.settlements;
    let mut used_seat_ids: FxHashSet<u32> = list.iter().map(|&m| set.muni_arena[m].seat_settlement_id).collect();
    let mut used_seat_cells: FxHashSet<u32> = FxHashSet::default();
    for &m in list {
        if let Some(&si) = settlement_by_id.get(&set.muni_arena[m].seat_settlement_id) {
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
    push_muni_anchor(settlement_by_id.get(&prov.seat_settlement_id).copied(), &mut anchors);
    let mut local_municipals = local_municipals.to_vec();
    local_municipals.sort_by_key(|&a| settlements[a].id);
    for &s in &local_municipals {
        push_muni_anchor(Some(s), &mut anchors);
    }
    anchors
}

/// The municipal-tier seats of each province (by province id).
fn municipal_seats_by_province(state: &WorldState) -> FxHashMap<u32, Vec<usize>> {
    let mut by_prov: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    for (i, s) in state.settlements.iter().enumerate() {
        if s.administrative_tier != AdministrativeTier::Municipal || s.polity_id == 0 {
            continue;
        }
        let p_id = state.cells.province_id[s.cell_id as usize] as u32;
        if p_id != 0 {
            by_prov.entry(p_id).or_default().push(i);
        }
    }
    by_prov
}

/// Seats the new municipalities of every province, in province id order.
fn seat_new_municipalities(state: &WorldState, pp: &SubdivisionsPreservedProvinces, set: &mut MuniSet) {
    let settlements: &[Settlement] = &state.settlements;
    let municipal_seats_by_prov = municipal_seats_by_province(state);
    for &pi in &pp.provinces {
        let prov = &pp.prov_arena[pi];
        let list: &[usize] = set.municipalities_by_prov.get(&prov.id).map_or(&[], |v| v);
        let local = municipal_seats_by_prov.get(&prov.id).map_or(&[][..], |v| v);
        let anchors = municipality_anchors(state, prov, (list, set), &pp.settlement_by_id, local);
        let list = set.municipalities_by_prov.entry(prov.id).or_default();
        for &seat_i in &anchors {
            let seat = &settlements[seat_i];
            if set.preserved_muni_seat_ids.contains(&seat.id) {
                continue;
            }
            set.muni_arena.push(Municipality {
                id: set.next_muni_id,
                polity_id: prov.polity_id,
                province_id: prov.id,
                seat_settlement_id: seat.id,
                name: String::new(),
                form: String::new(),
                full_name: String::new(),
                color_hex: derive_subdivision_color_hex(prov.polity_id as f64, 0.0, SubdivisionTier::Municipality),
                tint_index: 0,
                pinned: false,
            });
            set.next_muni_id += 1;
            set.municipalities.push(set.muni_arena.len() - 1);
            list.push(set.muni_arena.len() - 1);
        }
    }
    let arena = &set.muni_arena;
    set.municipalities.sort_by_key(|&a| arena[a].id);
}

/// Clears every unpinned cell's municipality, then grows each municipality from its seat within
/// its province; returns each municipality's seat cell (by id).
fn partition_municipalities(state: &mut WorldState, pp: &mut SubdivisionsPreservedProvinces, set: &MuniSet) -> Vec<i32> {
    let max_muni_id = set.municipalities.last().map_or(0, |&m| set.muni_arena[m].id) as usize;
    let mut muni_prov_arr = vec![0u16; max_muni_id + 1];
    let mut muni_seat_cell_arr = vec![-1i32; max_muni_id + 1];
    for &mi in &set.municipalities {
        let muni = &set.muni_arena[mi];
        muni_prov_arr[muni.id as usize] = muni.province_id as u16;
        if let Some(&si) = pp.settlement_by_id.get(&muni.seat_settlement_id) {
            muni_seat_cell_arr[muni.id as usize] = state.settlements[si].cell_id as i32;
        }
    }
    let cells = &mut state.cells;
    for c in 0..pp.n {
        if (cells.pinned_mask[c] & PIN_MUNICIPALITY) == 0 {
            cells.municipality_id[c] = 0;
        }
    }
    let g = SeatGrowth {
        mesh: &state.mesh,
        dry_mask: &pp.dry_mask,
        pinned_mask: &cells.pinned_mask,
        pin: PIN_MUNICIPALITY,
        elevation_meters: &cells.elevation_meters,
        parent_of_cell: &cells.province_id,
        parent_of_region: &muni_prov_arr,
    };
    let seats = set.municipalities.iter().map(|&mi| {
        let muni = &set.muni_arena[mi];
        Seat { region: muni.id, cell: muni_seat_cell_arr[muni.id as usize], parent: muni.province_id }
    });
    let edge = (&mut pp.edge_costs, &mut pp.growth);
    grow_from_seats(&g, seats, edge, &mut cells.municipality_id, |_, _, base_cost| base_cost);
    muni_seat_cell_arr
}

/// Part of `generateSubdivisions`: `isBorderProv`, `provAdjacency`, `usedProvinceNames`,
/// `preservedMunicipalities`, `preservedMuniSeatIds`, `nextMuniId` and what goes with them.
pub fn subdivisions_preserved_municipalities(
    state: &mut WorldState,
    pp: &mut SubdivisionsPreservedProvinces,
) -> SubdivisionsPreservedMunicipalities {
    claim_stray_cells(state, pp);
    let contacts = province_contacts(state, pp);
    tint_provinces(pp, &contacts.prov_adjacency);
    name_provinces(state, pp, &contacts.is_border_prov);
    // =========================================================================
    // Phase 2 — Unified Multi-Source Municipality Partition (strictly within province)
    // =========================================================================
    let mut set = preserve_pinned_municipalities(state, pp);
    seat_new_municipalities(state, pp, &mut set);
    let muni_seat_cell_arr = partition_municipalities(state, pp, &set);
    SubdivisionsPreservedMunicipalities {
        muni_seat_cell_arr,
        muni_arena: set.muni_arena,
        municipalities: set.municipalities,
        municipalities_by_prov: set.municipalities_by_prov,
        preserved_municipalities: set.preserved_municipalities,
    }
}
