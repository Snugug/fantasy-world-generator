//! Port of packages/generator/src/polities/try-place-capital.ts.

use super::capital_placer::CapitalPlacer;
use super::resolve_settlement_anchor::{compute_auto_settlement_count, is_coastal_land_cell};
use crate::core::{
    create_prng, derive_seed, haversine_meters, is_living_culture, Polity,
    PolitySovereignty, Prng, Settlement, SettlementCountParam, WorldState, PIN_POLITY,
};
use crate::gen::cultures::{generate_cultures, score_cell_habitability};
use crate::gen::min_heap::MinHeap;
use crate::gen::namebases::clone_built_in_namebases;
use crate::gen::naming::NameSet;
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::{math, max, min, round};
use rustc_hash::{FxHashMap, FxHashSet};

/// What `settlementsAndPolitiesTryPlaceCapital` hands on (`meta`, `mesh`, `cells` are read from the state).
pub struct SettlementsAndPolitiesTryPlaceCapital {
    pub best_cost: Vec<f64>,
    pub candidates: Vec<usize>,
    pub diag_meters: f64,
    pub dominant_culture_by_polity: FxHashMap<u32, u32>,
    pub heap: MinHeap,
    pub is_city_state_map: FxHashMap<u32, bool>,
    pub major_river_flux: f64,
    pub n: usize,
    pub next_settlement_id: u32,
    pub owner_polity: Vec<u16>,
    pub placed_cell_set: FxHashSet<usize>,
    pub placed_cells: Vec<usize>,
    pub polities: Vec<Polity>,
    pub river_mouth_by_cell: FxHashMap<usize, [f64; 2]>,
    pub rng: Prng,
    pub scores: Vec<f32>,
    pub settlements: Vec<Settlement>,
    pub target_settlement_count: f64,
    pub toponym_rng: Prng,
    pub used_settlement_names: NameSet,
}

/// `maxNeighborElev`.
pub fn max_neighbor_elev(state: &WorldState, c: usize) -> f64 {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let s = mesh.cell_neighbor_offsets[c] as usize;
    let e = mesh.cell_neighbor_offsets[c + 1] as usize;
    let mut m = cells.elevation_meters[c] as f64;
    for i in s..e {
        let ne = cells.elevation_meters[mesh.cell_neighbor_ids[i] as usize] as f64;
        if ne > m {
            m = ne;
        }
    }
    m
}

/// `state.cultures.find(isLivingCulture)?.id ?? state.cultures[0]?.id ?? 0`.
pub fn first_living_culture_id(state: &WorldState) -> u32 {
    state
        .cultures
        .iter()
        .find(|c| is_living_culture(c))
        .map(|c| c.id)
        .or_else(|| state.cultures.first().map(|c| c.id))
        .unwrap_or(0)
}

/// Part of `generateSettlementsAndPolities`: `meta`, `mesh`, `cells`, `rng`, `toponymRng`, `n` and
/// what goes with them.
pub fn settlements_and_polities_try_place_capital(state: &mut WorldState) -> SettlementsAndPolitiesTryPlaceCapital {
    if state.namebases.is_empty() {
        state.namebases = clone_built_in_namebases();
    }
    if state.cultures.is_empty() {
        generate_cultures(state);
    }
    let mut rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:polities"));
    let mut toponym_rng = create_prng(derive_seed(state.meta.world_seed as f64, "stage:polities:toponyms"));
    let n = state.mesh.cell_count as usize;
    let mut scores = vec![0f32; n];
    for c in 0..n {
        scores[c] = score_cell_habitability(state, c) as f32;
    }
    // Fall-line settlement bonus: dry cells immediately downstream of navigation-blocking waterfalls
    // are historic break-of-bulk / portage / waterpower hubs.
    if let Some(ref waterfalls) = state.waterfalls {
        for wf in waterfalls {
            if !wf.blocks_navigation {
                continue;
            }
            let c_wf = find_nearest_cell(&state.mesh, wf.lon, wf.lat, 0.0);
            if c_wf < n && state.cells.waterbody_id[c_wf] == -1 && scores[c_wf] > 0.08 {
                scores[c_wf] = (scores[c_wf] * 1.48).min(1.85);
            }
            let s = state.mesh.cell_neighbor_offsets[c_wf] as usize;
            let e = state.mesh.cell_neighbor_offsets[c_wf + 1] as usize;
            for i in s..e {
                let nb = state.mesh.cell_neighbor_ids[i] as usize;
                if nb < n
                    && state.cells.waterbody_id[nb] == -1
                    && state.cells.elevation_meters[nb] <= state.cells.elevation_meters[c_wf]
                    && scores[nb] > 0.08
                {
                    scores[nb] = (scores[nb] * 1.32).min(1.80);
                }
            }
        }
    }
    let mut candidates: Vec<usize> = Vec::new();
    for c in 0..n {
        if scores[c] as f64 > 0.12 {
            candidates.push(c);
        }
    }
    fmg_js::sort::v8_sort_copy(&mut candidates, |a, b| {
        let diff = scores[b] as f64 - scores[a] as f64;
        if diff != 0.0 {
            diff
        } else {
            a as f64 - b as f64
        }
    });
    let meta = &state.meta;
    let diag_meters =
        haversine_meters(meta.bounds.min_lon, meta.bounds.min_lat, meta.bounds.max_lon, meta.bounds.max_lat, meta.planet_radius_meters);
    let polity_count = meta.params.polity_count as f64;
    let cap_spacing = diag_meters / max(3.0, polity_count * 1.35);
    let target_settlement_count = match meta.params.settlement_count {
        SettlementCountParam::Auto => compute_auto_settlement_count(state, candidates.len()),
        SettlementCountParam::Count(v) => min(candidates.len() as f64, max(0.0, round(v))),
    };
    let settlements: Vec<Settlement> = state.settlements.iter().filter(|s| s.pinned).cloned().collect();
    let polities: Vec<Polity> = state.polities.iter().filter(|p| p.pinned).cloned().collect();
    let mut placed_cells: Vec<usize> = Vec::new();
    let mut placed_cell_set: FxHashSet<usize> = FxHashSet::default();
    for s in &settlements {
        placed_cells.push(s.cell_id as usize);
        placed_cell_set.insert(s.cell_id as usize);
    }
    let used_settlement_names: NameSet = settlements.iter().map(|s| s.name.clone()).collect();
    let used_polity_names: NameSet = polities.iter().map(|p| p.name.clone()).collect();
    let next_settlement_id = settlements.iter().fold(0, |m, s| m.max(s.id)) + 1;
    let next_polity_id = polities.iter().fold(0, |m, p| m.max(p.id)) + 1;
    // Map coastal cells that host an ocean river mouth (and flanking coastal reach cells) -> exact
    // shoreline mouth point so coastal river-mouth ports anchor right onto their bank/waterfront.
    let mut river_mouth_by_cell: FxHashMap<usize, [f64; 2]> = FxHashMap::default();
    for river in &state.rivers {
        if river.mouth_waterbody_id != 0 || river.coordinates.len() < 4 {
            continue;
        }
        let vc = river.coordinates.len() >> 1;
        // Prefer exact shoreline mouth point (second-to-last vertex before seaward ext_pt) or opening span midpoint.
        let mouth_pt = river
            .mouth_opening_span
            .map(|sp| [(sp[0][0] + sp[1][0]) * 0.5, (sp[0][1] + sp[1][1]) * 0.5])
            .unwrap_or([river.coordinates[(vc - 2) * 2] as f64, river.coordinates[(vc - 2) * 2 + 1] as f64]);
        let start_v = vc.saturating_sub(5);
        for vi in (start_v..vc).rev() {
            let px = river.coordinates[vi * 2] as f64;
            let py = river.coordinates[vi * 2 + 1] as f64;
            let c_pre = find_nearest_cell(&state.mesh, px, py, 0.0);
            if is_coastal_land_cell(state, c_pre) {
                river_mouth_by_cell.entry(c_pre).or_insert(mouth_pt);
            }
        }
    }
    // 1. Place Polity Capitals, anchored in distinct cultural heartlands where possible
    let target_capitals = min(polity_count, max(1.0, (candidates.len() as f64 / 8.0).floor()));
    let mut used_capital_cultures: FxHashSet<u32> = FxHashSet::default();
    for p in &polities {
        if p.dominant_culture_id > 0 {
            used_capital_cultures.insert(p.dominant_culture_id);
        } else if let Some(cap) = settlements.iter().find(|s| s.id == p.capital_settlement_id) {
            let cc = state.cells.culture_id[cap.cell_id as usize] as u32;
            if cc > 0 {
                used_capital_cultures.insert(cc);
            }
        }
    }
    let mut placer = CapitalPlacer {
        state,
        river_mouth_by_cell: &river_mouth_by_cell,
        rng: &mut rng,
        toponym_rng: &mut toponym_rng,
        placed_cells,
        placed_cell_set,
        settlements,
        polities,
        used_settlement_names,
        used_polity_names,
        next_settlement_id,
        next_polity_id,
        city_state_count: 0,
        target_capitals,
        used_capital_cultures,
    };
    while (placer.polities.len() as f64) < target_capitals {
        let mut placed = false;
        if placer.polities.len() % 3 == 1 {
            for &c in &candidates {
                if !is_coastal_land_cell(state, c)
                    && state.cells.elevation_meters[c] as f64 <= 350.0
                    && max_neighbor_elev(state, c) <= 500.0
                    && scores[c] as f64 >= 0.95
                    && placer.try_place_capital(c, cap_spacing, true)
                {
                    placed = true;
                    break;
                }
            }
        }
        if !placed {
            for &c in &candidates {
                if placer.try_place_capital(c, cap_spacing, true) {
                    placed = true;
                    break;
                }
            }
        }
        if !placed {
            break;
        }
    }
    if (placer.polities.len() as f64) < target_capitals {
        for &c in &candidates {
            if placer.polities.len() as f64 >= target_capitals {
                break;
            }
            placer.try_place_capital(c, cap_spacing, false);
        }
    }
    if (placer.polities.len() as f64) < target_capitals {
        for &c in &candidates {
            if placer.polities.len() as f64 >= target_capitals {
                break;
            }
            placer.try_place_capital(c, cap_spacing * 0.6, false);
        }
    }
    let CapitalPlacer {
        placed_cells,
        placed_cell_set,
        settlements,
        mut polities,
        used_settlement_names,
        next_settlement_id,
        ..
    } = placer;
    // Optional vassal relation when >= 5 polities exist
    if polities.len() >= 5 {
        let suzerain_id = polities[0].id;
        let last = polities.len() - 1;
        let vassal = &mut polities[last];
        if !vassal.pinned {
            vassal.sovereignty = PolitySovereignty::Vassal;
            vassal.suzerain_polity_id = Some(suzerain_id);
        }
    }
    // 2. Dijkstra territory expansion from capitals (respecting PIN_POLITY & modulating by culture)
    let river_threshold = min(26.0, max(9.5, 13.5 * math::pow(n as f64 / 4000.0, -0.22)));
    let major_river_flux = river_threshold * 1.5;
    let mut best_cost = vec![1e15f64; n];
    let mut owner_polity = vec![0u16; n];
    let mut is_city_state_map: FxHashMap<u32, bool> = FxHashMap::default();
    let mut dominant_culture_by_polity: FxHashMap<u32, u32> = FxHashMap::default();
    for p in &polities {
        is_city_state_map.insert(p.id, p.name.starts_with("Free City"));
        dominant_culture_by_polity.insert(p.id, p.dominant_culture_id);
    }
    let cells = &mut state.cells;
    for c in 0..n {
        if (cells.pinned_mask[c] & PIN_POLITY) == 0 {
            cells.polity_id[c] = 0;
        }
    }
    let mut heap = MinHeap::new();
    for polity in &polities {
        let Some(cap) = settlements.iter().find(|s| s.id == polity.capital_settlement_id) else {
            continue;
        };
        let cc = cap.cell_id as usize;
        best_cost[cc] = 0.0;
        owner_polity[cc] = polity.id as u16;
        if (cells.pinned_mask[cc] & PIN_POLITY) == 0 {
            cells.polity_id[cc] = polity.id as u16;
        }
        heap.push(cc as u32, 0.0);
    }
    SettlementsAndPolitiesTryPlaceCapital {
        best_cost,
        candidates,
        diag_meters,
        dominant_culture_by_polity,
        heap,
        is_city_state_map,
        major_river_flux,
        n,
        next_settlement_id,
        owner_polity,
        placed_cell_set,
        placed_cells,
        polities,
        river_mouth_by_cell,
        rng,
        scores,
        settlements,
        target_settlement_count,
        toponym_rng,
        used_settlement_names,
    }
}
