//! Port of packages/generator/src/cultures/culture-by-id.ts.

use super::alloc_culture_id::CulturesAllocCultureId;
use super::culture_step_multiplier::culture_step_multiplier;
use super::is_style_biomically_plausible::{
    inspect_cell_neighborhood, is_forest_biome, is_hard_biome_style, is_style_biomically_plausible, NICHE_ORDER,
};
use super::pinned_cultures::CulturesPinnedCultures;
use super::score_cell_habitability::is_cell_too_close;
use super::score_style_ecological_fit::{derive_culture_type, score_style_ecological_fit, select_namebase_id_for_style};
use crate::core::{Biome, Culture, CultureStatus, CultureType, WorldState, BIOMES, CULTURE_PALETTE, PIN_CULTURE};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_pow;
use crate::gen::min_heap::MinHeap;
use fmg_js::{max, min};
use rustc_hash::FxHashMap;

/// What `culturesCultureById` hands on.
pub struct CulturesCultureById {
    /// `cultureById`: culture id -> arena index.
    pub culture_by_id: FxHashMap<u32, usize>,
    pub epoch1_cost: Vec<f64>,
    pub epoch1_counts: FxHashMap<u32, f64>,
    pub epoch1_max_cost: FxHashMap<u32, f64>,
    pub unpinned_living: Vec<usize>,
}

/// Part of `generateCultures`: `cultureById`, `riverThreshold`, `majorRiverFlux`, `epoch1Cost`,
/// `epoch1Owner`, `waterBudgetUsed` and what goes with them.
pub fn cultures_culture_by_id(
    state: &mut WorldState,
    pc: &mut CulturesPinnedCultures,
    ac: &mut CulturesAllocCultureId,
) -> CulturesCultureById {
    let n = pc.n;
    let planet_radius = state.meta.planet_radius_meters;
    for m in 0..ac.minority_needed {
        let mut chosen_cell: Option<usize> = None;
        let mut offset = 0;
        while offset < NICHE_ORDER.len() && chosen_cell.is_none() {
            let niche_idx = (ac.start_niche_idx + m + offset) % NICHE_ORDER.len();
            offset += 1;
            let bucket = &ac.niche_buckets[niche_idx];
            if bucket.is_empty() {
                continue;
            }
            for factor in [1.0, 0.65, 0.35, 0.0] {
                let spacing = ac.minority_spacing * factor;
                for entry in bucket {
                    if ac.placed_origin_set.contains(&entry.cell_id) {
                        continue;
                    }
                    if is_cell_too_close(&state.mesh, entry.cell_id, &ac.placed_origins, spacing, planet_radius) {
                        continue;
                    }
                    chosen_cell = Some(entry.cell_id);
                    break;
                }
                if chosen_cell.is_some() {
                    break;
                }
            }
        }
        if chosen_cell.is_none() {
            for factor in [0.65, 0.3, 0.0] {
                let spacing = ac.minority_spacing * factor;
                for &c in &ac.unpinned_dry_cells {
                    if ac.placed_origin_set.contains(&c) {
                        continue;
                    }
                    if is_cell_too_close(&state.mesh, c, &ac.placed_origins, spacing, planet_radius) {
                        continue;
                    }
                    chosen_cell = Some(c);
                    break;
                }
                if chosen_cell.is_some() {
                    break;
                }
            }
        }
        if let Some(c) = chosen_cell {
            ac.placed_origins.push(c);
            ac.placed_origin_set.insert(c);
            ac.planned_origins.push((c, false));
        }
    }
    // Instantiate Early Settler living cultures inheriting macro sphere styles
    for i in 0..ac.planned_origins.len() {
        let (cell_id, is_major) = ac.planned_origins[i];
        let hood = ac.neighborhoods[cell_id].unwrap_or_else(|| inspect_cell_neighborhood(state, cell_id));
        let sid: u32 = {
            let cs = ac.cell_sphere_id[cell_id] as u32;
            if cs != 0 {
                cs
            } else {
                match ac.spheres.first().map(|s| s.id) {
                    Some(id) if id != 0 => id,
                    _ => 1,
                }
            }
        };
        let sphere = match ac.sphere_by_id.get(&sid) {
            Some(&i) => &ac.spheres[i],
            None => &ac.spheres[0],
        };
        let mut architectural_style = sphere.architectural_style;

        let cells = &state.cells;
        let elev = cells.elevation_meters[cell_id] as f64;
        let biome = BIOMES[cells.biome_id[cell_id] as usize];
        let temp = cells.temp_mean_c[cell_id] as f64;
        let precip = cells.precip_mm[cell_id] as f64;
        let flux = cells.runoff_flux[cell_id] as f64;
        let inherited_plausible = is_style_biomically_plausible(architectural_style, elev, biome, temp, precip, flux, &hood);
        let is_specialist_site = !is_major
            || elev > 850.0
            || hood.max_relief > 260.0
            || biome == Biome::Alpine
            || biome == Biome::Desert
            || biome == Biome::Wetland
            || is_forest_biome(biome)
            || (hood.ocean_neighbors > 0 && hood.land_neighbors <= 2);

        if (!inherited_plausible || is_specialist_site) && ac.style_pool.len() > 1 {
            let sphere_fit = if inherited_plausible {
                score_style_ecological_fit(architectural_style, elev, biome, temp, precip, flux, &hood)
            } else {
                -10.0
            };
            let mut best_alt = architectural_style;
            let mut best_alt_fit = f64::NEG_INFINITY;
            for &candidate in ac.style_pool {
                if !is_style_biomically_plausible(candidate, elev, biome, temp, precip, flux, &hood) {
                    continue;
                }
                if inherited_plausible && candidate == architectural_style {
                    continue;
                }
                let mut fit = score_style_ecological_fit(candidate, elev, biome, temp, precip, flux, &hood);
                if !is_major && is_hard_biome_style(candidate) {
                    fit += 0.45;
                }
                if fit > best_alt_fit {
                    best_alt_fit = fit;
                    best_alt = candidate;
                }
            }
            if !inherited_plausible && best_alt_fit > f64::NEG_INFINITY {
                architectural_style = best_alt;
            } else if best_alt != architectural_style
                && best_alt_fit >= sphere_fit + 0.75
                && pc.epoch_rng.next() < (if is_major { 0.3 } else { 0.55 })
            {
                architectural_style = best_alt;
            }
        }

        let culture_type = derive_culture_type(state, cell_id, &hood, architectural_style, &mut pc.epoch_rng);
        let namebase_id = select_namebase_id_for_style(state, architectural_style, &mut pc.epoch_rng);
        let expansionism = if is_major { pc.epoch_rng.range(1.15, 1.75) } else { pc.epoch_rng.range(0.35, 0.65) };
        let id = ac.alloc.alloc();

        ac.arena.push(Culture {
            id,
            name: String::new(),
            status: Some(CultureStatus::Living),
            sphere_id: Some(sid),
            primary_language_id: 0,
            namebase_id,
            architectural_style,
            culture_type,
            expansionism,
            color_hex: CULTURE_PALETTE[0].to_string(),
            origin_cell_id: cell_id as u32,
            pinned: false,
            parent_culture_id: None,
            subsumed_by_culture_id: None,
            secondary_language_ids: None,
        });
        ac.living_cultures.push(ac.arena.len() - 1);
    }
    // Pass 1: Early Settlers flood fill
    let mut culture_by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for &ci in &ac.living_cultures {
        culture_by_id.insert(ac.arena[ci].id, ci);
    }
    let river_threshold = min(26.0, max(9.5, 13.5 * det_pow(max(1.0, n as f64) / 4000.0, -0.22)));
    let major_river_flux = river_threshold * 1.5;
    let mut epoch1_cost = vec![1e15f64; n];
    let mut epoch1_owner = vec![0u16; n];
    let mut water_budget_used = vec![0f64; n];
    let mut heap = MinHeap::new();
    {
        let cells = &mut state.cells;
        for &ci in &ac.living_cultures {
            let culture = &ac.arena[ci];
            let oc = culture.origin_cell_id as usize;
            if oc >= n || pc.dry_land_mask[oc] == 0 {
                continue;
            }
            let is_pinned_other = (cells.pinned_mask[oc] & PIN_CULTURE) != 0
                && cells.culture_id[oc] > 0
                && cells.culture_id[oc] as u32 != culture.id;
            if is_pinned_other {
                continue;
            }

            epoch1_cost[oc] = 0.0;
            epoch1_owner[oc] = culture.id as u16;
            water_budget_used[oc] = 0.0;
            if (cells.pinned_mask[oc] & PIN_CULTURE) == 0 {
                cells.culture_id[oc] = culture.id as u16;
            }
            heap.push(oc as u32, 0.0);
        }
    }
    while let Some((curr_cell, curr_cost)) = heap.pop() {
        let curr_cell = curr_cell as usize;
        if curr_cost > epoch1_cost[curr_cell] + 1e-4 {
            continue;
        }

        let cid = epoch1_owner[curr_cell] as u32;
        let Some(&ci) = culture_by_id.get(&cid) else {
            continue;
        };
        let culture = &ac.arena[ci];

        let max_water_dist = if culture.culture_type == CultureType::Naval { ac.diag_meters * 0.48 } else { ac.diag_meters * 0.16 };
        let exp_factor = max(0.2, culture.expansionism);

        let s = state.mesh.cell_neighbor_offsets[curr_cell] as usize;
        let e = state.mesh.cell_neighbor_offsets[curr_cell + 1] as usize;
        for i in s..e {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            let is_dry_land = pc.dry_land_mask[nb] == 1;
            if is_dry_land && (state.cells.pinned_mask[nb] & PIN_CULTURE) != 0 {
                continue;
            }

            let mesh = &state.mesh;
            let step_dist = haversine_meters(
                mesh.cell_lon[curr_cell] as f64,
                mesh.cell_lat[curr_cell] as f64,
                mesh.cell_lon[nb] as f64,
                mesh.cell_lat[nb] as f64,
                planet_radius,
            );

            let next_water_dist = if is_dry_land { 0.0 } else { water_budget_used[curr_cell] + step_dist };
            if !is_dry_land && next_water_dist > max_water_dist {
                continue;
            }

            let hood_to = ac.neighborhoods[nb].unwrap_or_else(|| inspect_cell_neighborhood(state, nb));
            let mult = culture_step_multiplier(
                state,
                culture.culture_type,
                curr_cell,
                nb,
                major_river_flux,
                &hood_to,
                Some(culture.architectural_style),
            );
            let next_cost = curr_cost + (step_dist * mult) / exp_factor;

            if next_cost < epoch1_cost[nb] {
                epoch1_cost[nb] = next_cost;
                epoch1_owner[nb] = cid as u16;
                water_budget_used[nb] = next_water_dist;
                if is_dry_land {
                    state.cells.culture_id[nb] = cid as u16;
                }
                heap.push(nb as u32, next_cost);
            }
        }
    }
    // Record Epoch 1 counts & max core costs per culture
    let mut epoch1_counts: FxHashMap<u32, f64> = FxHashMap::default();
    let mut epoch1_max_cost: FxHashMap<u32, f64> = FxHashMap::default();
    for c in 0..n {
        if pc.dry_land_mask[c] == 0 {
            continue;
        }
        let cid = state.cells.culture_id[c] as u32;
        if cid == 0 {
            continue;
        }
        *epoch1_counts.entry(cid).or_insert(0.0) += 1.0;
        let prev_max = epoch1_max_cost.get(&cid).copied().unwrap_or(0.0);
        if epoch1_cost[c] < 1e14 && epoch1_cost[c] > prev_max {
            epoch1_max_cost.insert(cid, epoch1_cost[c]);
        }
    }
    // Pass 2: Expansion / Conquest Waves along low-friction corridors (producing refugia & subsumed cultures)
    let unpinned_living: Vec<usize> = ac.living_cultures.iter().copied().filter(|&i| !ac.arena[i].pinned).collect();
    CulturesCultureById { culture_by_id, epoch1_cost, epoch1_counts, epoch1_max_cost, unpinned_living }
}
