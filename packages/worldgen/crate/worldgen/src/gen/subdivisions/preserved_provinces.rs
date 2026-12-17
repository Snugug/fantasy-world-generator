//! Port of packages/generator/src/subdivisions/preserved-provinces.ts.
//!
//! The TS keeps each `Province` in `provinces` and in a `provincesByPolity` list at once; here
//! every province lives once in `prov_arena` and the lists hold arena indices.

use super::seat_partition::{grow_from_seats, EdgeCostCache, GrowScratch, Seat, SeatGrowth};
use crate::core::{
    create_prng, derive_seed, derive_subdivision_color_hex, AdministrativeTier, Polity, Prng, Province, Settlement,
    SubdivisionTier, WorldState, PIN_MUNICIPALITY, PIN_PROVINCE,
};
use crate::gen::min_heap::MinHeap;
use crate::gen::namebases::clone_built_in_namebases;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeMap;

/// What `subdivisionsPreservedProvinces` hands on (`meta`, `mesh`, `cells`, `polities`,
/// `settlements` are read from the state).
pub struct SubdivisionsPreservedProvinces {
    pub edge_costs: EdgeCostCache,
    pub growth: GrowScratch,
    pub dry_mask: Vec<u8>,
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
    pub provinces_by_polity: BTreeMap<u32, Vec<usize>>,
    pub radius_m: f64,
    pub rng: Prng,
    /// `settlementById`: settlement id -> index into `state.settlements`.
    pub settlement_by_id: FxHashMap<u32, usize>,
}

/// The dry-land mask, dry cells per polity, and the highest pinned ids.
struct CellSurvey {
    dry_mask: Vec<u8>,
    dry_count_by_polity: FxHashMap<u32, u32>,
    max_reserved_prov_id: u32,
    max_reserved_muni_id: u32,
}

fn survey_cells(state: &WorldState, n: usize) -> CellSurvey {
    let mut sv = CellSurvey { dry_mask: vec![0u8; n], dry_count_by_polity: FxHashMap::default(), max_reserved_prov_id: 0, max_reserved_muni_id: 0 };
    let cells = &state.cells;
    for c in 0..n {
        let pin = cells.pinned_mask[c];
        if (pin & PIN_PROVINCE) != 0 {
            sv.max_reserved_prov_id = sv.max_reserved_prov_id.max(cells.province_id[c] as u32);
        }
        if (pin & PIN_MUNICIPALITY) != 0 {
            sv.max_reserved_muni_id = sv.max_reserved_muni_id.max(cells.municipality_id[c] as u32);
        }
        if cells.elevation_meters[c] as f64 >= 0.0 && cells.waterbody_id[c] == -1 {
            sv.dry_mask[c] = 1;
            let pid = cells.polity_id[c] as u32;
            if pid > 0 {
                *sv.dry_count_by_polity.entry(pid).or_insert(0) += 1;
            }
        }
    }
    sv
}

/// Every province: the pinned ones kept from before, then new ones seated per polity.
struct ProvinceSet {
    prov_arena: Vec<Province>,
    preserved_provinces: Vec<usize>,
    preserved_prov_seat_ids: FxHashSet<u32>,
    provinces: Vec<usize>,
    provinces_by_polity: BTreeMap<u32, Vec<usize>>,
    next_prov_id: u32,
}

/// The pinned provinces whose polity and seat still exist, the seat still in the polity.
fn preserve_pinned_provinces(
    state: &WorldState,
    polity_by_id: &FxHashMap<u32, usize>,
    settlement_by_id: &FxHashMap<u32, usize>,
    max_reserved_prov_id: u32,
) -> ProvinceSet {
    let mut set = ProvinceSet {
        prov_arena: Vec::new(),
        preserved_provinces: Vec::new(),
        preserved_prov_seat_ids: FxHashSet::default(),
        provinces: Vec::new(),
        provinces_by_polity: BTreeMap::new(),
        next_prov_id: 0,
    };
    let mut max_id = max_reserved_prov_id;
    for prev in state.provinces.iter().filter(|p| p.pinned) {
        let Some(&pol_i) = polity_by_id.get(&prev.polity_id) else {
            continue;
        };
        let Some(&seat_i) = settlement_by_id.get(&prev.seat_settlement_id) else {
            continue;
        };
        if state.settlements[seat_i].polity_id != state.polities[pol_i].id {
            continue;
        }
        set.prov_arena.push(prev.clone());
        set.preserved_provinces.push(set.prov_arena.len() - 1);
        set.preserved_prov_seat_ids.insert(prev.seat_settlement_id);
        max_id = max_id.max(prev.id);
    }
    set.next_prov_id = max_id + 1;
    set.provinces = set.preserved_provinces.clone();
    for &pi in &set.preserved_provinces {
        set.provinces_by_polity.entry(set.prov_arena[pi].polity_id).or_default().push(pi);
    }
    set
}

/// The seats of a polity's new provinces: its capital, then its provincial seats by id (else,
/// for a polity with no province at all, its first settlement), skipping seats or seat cells
/// a province already holds.
fn province_anchors(
    settlements: &[Settlement],
    pol: &Polity,
    p_setts: &[usize],
    cap: Option<usize>,
    (existing, set, settlement_by_id): (&[usize], &ProvinceSet, &FxHashMap<u32, usize>),
) -> Vec<usize> {
    let mut used_anchor_ids: FxHashSet<u32> = FxHashSet::default();
    let mut used_anchor_cells: FxHashSet<u32> = FxHashSet::default();
    for &p in existing {
        let seat_id = set.prov_arena[p].seat_settlement_id;
        used_anchor_ids.insert(seat_id);
        if let Some(&si) = settlement_by_id.get(&seat_id) {
            used_anchor_cells.insert(settlements[si].cell_id);
        }
    }
    let mut anchors: Vec<usize> = Vec::new();
    let mut push_anchor = |s: Option<usize>, anchors: &mut Vec<usize>| {
        let Some(si) = s else {
            return;
        };
        let st = &settlements[si];
        if st.polity_id != pol.id || used_anchor_ids.contains(&st.id) || used_anchor_cells.contains(&st.cell_id) {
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
    let is_provincial =
        |i: usize| settlements[i].administrative_tier == AdministrativeTier::Provincial && settlements[i].id != pol.capital_settlement_id;
    let mut provincials: Vec<usize> = p_setts.iter().copied().filter(|&i| is_provincial(i)).collect();
    provincials.sort_by_key(|&a| settlements[a].id);
    for &s in &provincials {
        push_anchor(Some(s), &mut anchors);
    }
    if anchors.is_empty() && existing.is_empty() {
        push_anchor(p_setts.iter().copied().min_by_key(|&a| settlements[a].id), &mut anchors);
    }
    anchors
}

/// Seats the new provinces of every polity with dry land and settlements, in polity id order.
fn seat_new_provinces(
    state: &WorldState,
    set: &mut ProvinceSet,
    settlement_by_id: &FxHashMap<u32, usize>,
    dry_count_by_polity: &FxHashMap<u32, u32>,
) {
    let settlements = &state.settlements;
    let mut settlements_by_polity: FxHashMap<u32, Vec<usize>> = FxHashMap::default();
    for (i, s) in settlements.iter().enumerate().filter(|(_, s)| s.polity_id != 0) {
        settlements_by_polity.entry(s.polity_id).or_default().push(i);
    }
    let mut sorted_polities: Vec<usize> = (0..state.polities.len()).collect();
    sorted_polities.sort_by_key(|&a| state.polities[a].id);
    for &pol_i in &sorted_polities {
        let pol = &state.polities[pol_i];
        if dry_count_by_polity.get(&pol.id).copied().unwrap_or(0) == 0 {
            continue;
        }
        let Some(p_setts) = settlements_by_polity.get(&pol.id).filter(|v| !v.is_empty()) else {
            continue;
        };
        let cap = settlement_by_id.get(&pol.capital_settlement_id).copied();
        let existing: &[usize] = set.provinces_by_polity.get(&pol.id).map_or(&[], |v| v);
        let anchors = province_anchors(settlements, pol, p_setts, cap, (existing, set, settlement_by_id));
        let list = set.provinces_by_polity.entry(pol.id).or_default();
        let has_capital_prov_already = list.iter().any(|&p| set.prov_arena[p].is_capital_province);
        for (i, &seat_i) in anchors.iter().enumerate() {
            let seat = &settlements[seat_i];
            if set.preserved_prov_seat_ids.contains(&seat.id) {
                continue;
            }
            let is_capital_province = !has_capital_prov_already && (seat.id == pol.capital_settlement_id || (i == 0 && cap.is_none()));
            set.prov_arena.push(Province {
                id: set.next_prov_id,
                polity_id: pol.id,
                seat_settlement_id: seat.id,
                name: String::new(),
                form: String::new(),
                full_name: String::new(),
                color_hex: derive_subdivision_color_hex(pol.id as f64, 0.0, SubdivisionTier::Province),
                tint_index: 0,
                is_capital_province,
                pinned: false,
            });
            set.next_prov_id += 1;
            set.provinces.push(set.prov_arena.len() - 1);
            list.push(set.prov_arena.len() - 1);
        }
    }
    let arena = &set.prov_arena;
    set.provinces.sort_by_key(|&a| arena[a].id);
}

/// Per province id: its arena index, polity, seat culture and seat cell.
struct ProvinceTables {
    prov_by_id: FxHashMap<u32, usize>,
    prov_polity_arr: Vec<u16>,
    prov_culture_arr: Vec<u16>,
    prov_seat_cell_arr: Vec<i32>,
}

fn province_tables(state: &WorldState, set: &ProvinceSet, settlement_by_id: &FxHashMap<u32, usize>, max_prov_id: u32) -> ProvinceTables {
    let mp = max_prov_id as usize + 1;
    let mut t = ProvinceTables {
        prov_by_id: FxHashMap::default(),
        prov_polity_arr: vec![0u16; mp],
        prov_culture_arr: vec![0u16; mp],
        prov_seat_cell_arr: vec![-1i32; mp],
    };
    for &pi in &set.provinces {
        let prov = &set.prov_arena[pi];
        let id = prov.id as usize;
        t.prov_by_id.insert(prov.id, pi);
        t.prov_polity_arr[id] = prov.polity_id as u16;
        if let Some(&si) = settlement_by_id.get(&prov.seat_settlement_id) {
            let seat = &state.settlements[si];
            t.prov_seat_cell_arr[id] = seat.cell_id as i32;
            t.prov_culture_arr[id] = if seat.culture_id > 0 { seat.culture_id as u16 } else { state.cells.culture_id[seat.cell_id as usize] };
        }
    }
    t
}

/// Clears every unpinned cell's province, then grows each province from its seat within its
/// polity, a step into another culture than the seat's costing a quarter more.
fn partition_provinces(state: &mut WorldState, set: &ProvinceSet, t: &ProvinceTables, dry_mask: &[u8], edge: (&mut EdgeCostCache, &mut GrowScratch)) {
    let cells = &mut state.cells;
    for c in 0..dry_mask.len() {
        if (cells.pinned_mask[c] & PIN_PROVINCE) == 0 {
            cells.province_id[c] = 0;
        }
    }
    let g = SeatGrowth {
        mesh: &state.mesh,
        dry_mask,
        pinned_mask: &cells.pinned_mask,
        pin: PIN_PROVINCE,
        elevation_meters: &cells.elevation_meters,
        parent_of_cell: &cells.polity_id,
        parent_of_region: &t.prov_polity_arr,
    };
    let seats = set.provinces.iter().map(|&pi| {
        let prov = &set.prov_arena[pi];
        Seat { region: prov.id, cell: t.prov_seat_cell_arr[prov.id as usize], parent: prov.polity_id }
    });
    let culture_id = &cells.culture_id;
    let step = |prov_id: u16, nb: usize, base_cost: f64| {
        let seat_culture = t.prov_culture_arr[prov_id as usize];
        let nb_culture = culture_id[nb];
        if seat_culture > 0 && nb_culture > 0 && nb_culture != seat_culture {
            base_cost * 1.25
        } else {
            base_cost
        }
    };
    grow_from_seats(&g, seats, edge, &mut cells.province_id, step);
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
    let polity_by_id: FxHashMap<u32, usize> = state.polities.iter().enumerate().map(|(i, p)| (p.id, i)).collect();
    let settlement_by_id: FxHashMap<u32, usize> = state.settlements.iter().enumerate().map(|(i, s)| (s.id, i)).collect();
    let sv = survey_cells(state, n);
    // =========================================================================
    // Phase 1 — Unified Multi-Source Province Partition (strictly within polity)
    // =========================================================================
    let mut set = preserve_pinned_provinces(state, &polity_by_id, &settlement_by_id, sv.max_reserved_prov_id);
    seat_new_provinces(state, &mut set, &settlement_by_id, &sv.dry_count_by_polity);
    let max_prov_id = set.provinces.last().map_or(0, |&p| set.prov_arena[p].id);
    let t = province_tables(state, &set, &settlement_by_id, max_prov_id);
    // Cache per-directed-edge base step cost from Phase 1 to reuse verbatim in Phase 2 (0 = uncomputed)
    let mut edge_costs = EdgeCostCache::new(state, &sv.dry_mask, deg_to_meters);
    let mut growth = GrowScratch { best_cost: Vec::new(), heap: MinHeap::new() };
    partition_provinces(state, &set, &t, &sv.dry_mask, (&mut edge_costs, &mut growth));
    SubdivisionsPreservedProvinces {
        edge_costs,
        growth,
        dry_mask: sv.dry_mask,
        max_prov_id,
        max_reserved_muni_id: sv.max_reserved_muni_id,
        n,
        polity_by_id,
        preserved_provinces: set.preserved_provinces,
        prov_arena: set.prov_arena,
        prov_by_id: t.prov_by_id,
        prov_seat_cell_arr: t.prov_seat_cell_arr,
        provinces: set.provinces,
        provinces_by_polity: set.provinces_by_polity,
        radius_m,
        rng,
        settlement_by_id,
    }
}
