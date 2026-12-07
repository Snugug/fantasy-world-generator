//! Port of packages/generator/src/cultures/final-subsumed.ts.

use super::alloc_culture_id::CulturesAllocCultureId;
use super::culture_by_id::CulturesCultureById;
use super::is_style_biomically_plausible::{inspect_cell_neighborhood, is_hard_biome_style, is_style_biomically_plausible};
use super::pinned_cultures::CulturesPinnedCultures;
use super::score_cell_habitability::is_cell_too_close;
use super::score_style_ecological_fit::is_refugium_cell;
use crate::core::{is_living_culture, CultureStatus, CultureType, WorldState, BIOMES, PIN_CULTURE};
use crate::gen::det_geo::haversine_meters;
use crate::gen::min_heap::MinHeap;
use fmg_js::{max, min, round, JsMap};
use rustc_hash::{FxHashMap, FxHashSet};

/// What `culturesFinalSubsumed` hands on (arena indices).
pub struct CulturesFinalSubsumed {
    pub all_cultures: Vec<usize>,
    pub final_extinct: Vec<usize>,
    pub final_living: Vec<usize>,
    pub final_subsumed: Vec<usize>,
    pub living_adj: FxHashMap<u32, FxHashSet<u32>>,
    pub living_id_set: FxHashSet<u32>,
}

/// Part of `generateCultures`: `finalLiving`, `finalSubsumed`, `finalExtinct`, `livingIdSet`,
/// `hasUnclaimedDryLand`, `allCultures` and what goes with them.
pub fn cultures_final_subsumed(
    state: &mut WorldState,
    pc: &CulturesPinnedCultures,
    ac: &mut CulturesAllocCultureId,
    cb: &CulturesCultureById,
) -> CulturesFinalSubsumed {
    let n = pc.n;
    let planet_radius = state.meta.planet_radius_meters;
    let diag_meters = ac.diag_meters;
    if cb.unpinned_living.len() >= 3 {
        let major_count = ac.major_count;
        let wave_count = if major_count <= 5.0 {
            1
        } else if major_count <= 11.0 {
            2
        } else {
            3
        };
        let mut wave_candidates: Vec<usize> = cb.unpinned_living.clone();
        {
            let arena = &ac.arena;
            let hab = &ac.habitability;
            fmg_js::sort::v8_sort_copy(&mut wave_candidates, |ai, bi| {
                let a = &arena[ai];
                let b = &arena[bi];
                let a_pen = if is_hard_biome_style(a.architectural_style) { -0.9 } else { 0.0 };
                let b_pen = if is_hard_biome_style(b.architectural_style) { -0.9 } else { 0.0 };
                let d = b.expansionism + b_pen + hab[b.origin_cell_id as usize] as f64 * 0.5
                    - (a.expansionism + a_pen + hab[a.origin_cell_id as usize] as f64 * 0.5);
                if fmg_js::truthy(d) {
                    d
                } else {
                    a.id as f64 - b.id as f64
                }
            });
        }
        let mut wave_conquerors: Vec<usize> = Vec::new();
        let mut wave_origins: Vec<usize> = Vec::new();
        for &ci in &wave_candidates {
            if wave_conquerors.len() >= wave_count {
                break;
            }
            let oc = ac.arena[ci].origin_cell_id as usize;
            if is_cell_too_close(&state.mesh, oc, &wave_origins, diag_meters * 0.25, planet_radius) {
                continue;
            }
            wave_conquerors.push(ci);
            wave_origins.push(oc);
        }

        let wave_conqueror_set: FxHashSet<u32> = wave_conquerors.iter().map(|&i| ac.arena[i].id).collect();
        let mut taken_by_map: FxHashMap<u32, JsMap<u32, f64>> = FxHashMap::default();

        if !wave_conquerors.is_empty() {
            let mut wave_cost = vec![1e15f64; n];
            let mut wave_owner = vec![0u16; n];
            let mut wave_heap = MinHeap::new();
            let wave_budget = diag_meters * 0.085;

            for &ci in &wave_conquerors {
                let conq = &ac.arena[ci];
                let oc = conq.origin_cell_id as usize;
                if oc >= n || pc.dry_land_mask[oc] == 0 {
                    continue;
                }
                wave_cost[oc] = 0.0;
                wave_owner[oc] = conq.id as u16;
                wave_heap.push(oc as u32, 0.0);
            }

            while let Some((curr, key)) = wave_heap.pop() {
                let curr = curr as usize;
                if key > wave_cost[curr] + 1e-4 {
                    continue;
                }

                let conq_id = wave_owner[curr] as u32;
                let conq = &ac.arena[cb.culture_by_id[&conq_id]];
                let exp_factor = max(0.5, conq.expansionism * 1.25);
                let conq_type = conq.culture_type;
                let conq_style = conq.architectural_style;

                let s = state.mesh.cell_neighbor_offsets[curr] as usize;
                let e = state.mesh.cell_neighbor_offsets[curr + 1] as usize;
                for i in s..e {
                    let nb = state.mesh.cell_neighbor_ids[i] as usize;
                    let is_dry = pc.dry_land_mask[nb] == 1;
                    if !is_dry && state.cells.waterbody_id[nb] != 0 {
                        continue;
                    }
                    if is_dry && (state.cells.pinned_mask[nb] & PIN_CULTURE) != 0 {
                        continue;
                    }

                    let mesh = &state.mesh;
                    let step = haversine_meters(
                        mesh.cell_lon[curr] as f64,
                        mesh.cell_lat[curr] as f64,
                        mesh.cell_lon[nb] as f64,
                        mesh.cell_lat[nb] as f64,
                        planet_radius,
                    );
                    let hood_to = ac.neighborhoods[nb].unwrap_or_else(|| inspect_cell_neighborhood(state, nb));
                    let cells = &state.cells;
                    let mut mult: f64;
                    if !is_dry {
                        mult = if conq_type == CultureType::Naval { 1.5 } else { 4.5 };
                    } else if is_refugium_cell(state, nb, &hood_to) {
                        let elev = cells.elevation_meters[nb] as f64;
                        mult = if elev > 950.0 || hood_to.max_relief > 280.0 { 4.2 } else { 2.9 };
                    } else {
                        mult = if cells.runoff_flux[nb] as f64 >= 6.0 || hood_to.ocean_neighbors > 0 { 0.68 } else { 0.82 };
                    }
                    if is_dry
                        && is_hard_biome_style(conq_style)
                        && !is_style_biomically_plausible(
                            conq_style,
                            cells.elevation_meters[nb] as f64,
                            BIOMES[cells.biome_id[nb] as usize],
                            cells.temp_mean_c[nb] as f64,
                            cells.precip_mm[nb] as f64,
                            cells.runoff_flux[nb] as f64,
                            &hood_to,
                        )
                    {
                        mult *= 3.8;
                    }

                    let next_cost = key + (step * mult) / exp_factor;
                    if next_cost <= wave_budget && next_cost < wave_cost[nb] {
                        wave_cost[nb] = next_cost;
                        wave_owner[nb] = conq_id as u16;
                        if is_dry {
                            let cells = &mut state.cells;
                            let prev_cid = cells.culture_id[nb] as u32;
                            let prev_culture =
                                if prev_cid > 0 { cb.culture_by_id.get(&prev_cid).map(|&i| &ac.arena[i]) } else { None };
                            if prev_cid > 0
                                && prev_cid != conq_id
                                && prev_culture.is_some_and(|p| !p.pinned)
                                && !wave_conqueror_set.contains(&prev_cid)
                            {
                                let max_prev =
                                    max(1.0, cb.epoch1_max_cost.get(&prev_cid).copied().unwrap_or(diag_meters * 0.2));
                                let closeness = max(0.0, 1.0 - min(1.0, cb.epoch1_cost[nb] / max_prev));
                                let sub_strength = round(110.0 + closeness * 125.0);
                                if sub_strength > cells.substrate_strength[nb] as f64 {
                                    cells.substrate_culture_id[nb] = prev_cid as u16;
                                    cells.substrate_strength[nb] = fmg_js::to_uint8(sub_strength);
                                }
                                cells.culture_id[nb] = conq_id as u16;
                                let by_conq = taken_by_map.entry(prev_cid).or_insert_with(fmg_js::collections::js_map);
                                *by_conq.entry(conq_id).or_insert(0.0) += 1.0;
                            }
                        }
                        wave_heap.push(nb as u32, next_cost);
                    }
                }
            }
        }

        // Subsumption vs Refugium classification
        let mut post_wave_counts: FxHashMap<u32, f64> = FxHashMap::default();
        for c in 0..n {
            if pc.dry_land_mask[c] == 0 {
                continue;
            }
            let cid = state.cells.culture_id[c] as u32;
            if cid > 0 {
                *post_wave_counts.entry(cid).or_insert(0.0) += 1.0;
            }
        }

        let living_len = ac.living_cultures.len() as f64;
        let mut remaining_living_count = living_len;
        let min_living_floor = max(2.0, min(major_count, (living_len * 0.7).ceil()));
        for li in 0..ac.living_cultures.len() {
            let ci = ac.living_cultures[li];
            let c_id = ac.arena[ci].id;
            if ac.arena[ci].pinned || remaining_living_count <= min_living_floor {
                continue;
            }
            let before = cb.epoch1_counts.get(&c_id).copied().unwrap_or(0.0);
            let after = post_wave_counts.get(&c_id).copied().unwrap_or(0.0);
            let Some(taken_by) = taken_by_map.get(&c_id) else {
                continue;
            };
            if before == 0.0 || after >= before {
                continue;
            }

            if after < 8.0 && after < before * 0.15 {
                let mut dom_conq_id: u32 = 0;
                let mut dom_taken = -1.0;
                for (&conq_id, &cnt) in taken_by.iter() {
                    if cnt > dom_taken || (cnt == dom_taken && conq_id < dom_conq_id) {
                        dom_taken = cnt;
                        dom_conq_id = conq_id;
                    }
                }
                if dom_conq_id > 0 {
                    ac.arena[ci].status = Some(CultureStatus::Subsumed);
                    ac.arena[ci].subsumed_by_culture_id = Some(dom_conq_id);
                    remaining_living_count -= 1.0;
                    let cells = &mut state.cells;
                    for cell in 0..n {
                        if pc.dry_land_mask[cell] == 1
                            && (cells.pinned_mask[cell] & PIN_CULTURE) == 0
                            && cells.culture_id[cell] as u32 == c_id
                        {
                            cells.culture_id[cell] = dom_conq_id as u16;
                            if 155 > cells.substrate_strength[cell] {
                                cells.substrate_culture_id[cell] = c_id as u16;
                                cells.substrate_strength[cell] = 155;
                            }
                        }
                    }
                }
            }
        }
    }
    // Separate final living, subsumed, and extinct cultures (living-first ordering!)
    let arena = &ac.arena;
    let final_living: Vec<usize> = ac.living_cultures.iter().copied().filter(|&i| is_living_culture(&arena[i])).collect();
    let mut final_subsumed: Vec<usize> =
        ac.living_cultures.iter().copied().filter(|&i| arena[i].status == Some(CultureStatus::Subsumed)).collect();
    final_subsumed.extend(ac.pinned_non_living.iter().copied().filter(|&i| arena[i].status == Some(CultureStatus::Subsumed)));
    let mut final_extinct: Vec<usize> =
        ac.pinned_non_living.iter().copied().filter(|&i| arena[i].status == Some(CultureStatus::Extinct)).collect();
    final_extinct.extend(ac.extinct_cultures.iter().copied());
    let living_id_set: FxHashSet<u32> = final_living.iter().map(|&i| arena[i].id).collect();
    // 4. Nearest-living-culture fallback so 100% of unpinned dry-land cells carry a living culture
    let mut has_unclaimed_dry_land = false;
    {
        let cells = &mut state.cells;
        for c in 0..n {
            if pc.dry_land_mask[c] == 1
                && (cells.pinned_mask[c] & PIN_CULTURE) == 0
                && !living_id_set.contains(&(cells.culture_id[c] as u32))
            {
                cells.culture_id[c] = 0;
                has_unclaimed_dry_land = true;
            }
        }
    }
    if has_unclaimed_dry_land && !final_living.is_empty() {
        let mut fallback_dist = vec![1e15f64; n];
        let mut fallback_owner = vec![0u16; n];
        let mut fallback_heap = MinHeap::new();

        for c in 0..n {
            if pc.dry_land_mask[c] == 0 {
                continue;
            }
            let cid = state.cells.culture_id[c];
            if living_id_set.contains(&(cid as u32)) {
                fallback_dist[c] = 0.0;
                fallback_owner[c] = cid;
                fallback_heap.push(c as u32, 0.0);
            }
        }

        if fallback_heap.size() == 0 && !ac.unpinned_dry_cells.is_empty() {
            let seed_cell = ac.unpinned_dry_cells[0];
            let fallback_id = arena[final_living[0]].id as u16;
            fallback_dist[seed_cell] = 0.0;
            fallback_owner[seed_cell] = fallback_id;
            state.cells.culture_id[seed_cell] = fallback_id;
            fallback_heap.push(seed_cell as u32, 0.0);
        }

        let mesh = &state.mesh;
        let cells = &mut state.cells;
        while let Some((curr_cell, key)) = fallback_heap.pop() {
            let curr_cell = curr_cell as usize;
            if key > fallback_dist[curr_cell] + 1e-4 {
                continue;
            }
            let cid = fallback_owner[curr_cell];
            let s = mesh.cell_neighbor_offsets[curr_cell] as usize;
            let e = mesh.cell_neighbor_offsets[curr_cell + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                let step_dist = haversine_meters(
                    mesh.cell_lon[curr_cell] as f64,
                    mesh.cell_lat[curr_cell] as f64,
                    mesh.cell_lon[nb] as f64,
                    mesh.cell_lat[nb] as f64,
                    planet_radius,
                );
                let next_dist = key + step_dist;
                if next_dist < fallback_dist[nb] {
                    fallback_dist[nb] = next_dist;
                    fallback_owner[nb] = cid;
                    if pc.dry_land_mask[nb] == 1 && (cells.pinned_mask[nb] & PIN_CULTURE) == 0 && cells.culture_id[nb] == 0 {
                        cells.culture_id[nb] = cid;
                    }
                    fallback_heap.push(nb as u32, next_dist);
                }
            }
        }
    }
    let mut all_cultures: Vec<usize> = final_living.clone();
    all_cultures.extend(final_subsumed.iter().copied());
    all_cultures.extend(final_extinct.iter().copied());
    // 5. Assign 16-slot CULTURE_PALETTE living-first (minimizing adjacent living collisions)
    let living_adj: FxHashMap<u32, FxHashSet<u32>> = FxHashMap::default();
    CulturesFinalSubsumed { all_cultures, final_extinct, final_living, final_subsumed, living_adj, living_id_set }
}
