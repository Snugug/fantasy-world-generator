//! Port of packages/generator/src/polities/place-candidate-burg.ts.

use super::create_stub_settlement::create_stub_settlement;
use super::enforce_polity_culture_majority::enforce_polity_culture_majority;
use super::resolve_settlement_anchor::{is_coastal_land_cell, resolve_settlement_anchor, terrain_expansion_multiplier};
use super::try_place_capital::{first_living_culture_id, SettlementsAndPolitiesTryPlaceCapital};
use crate::core::{create_prng, derive_seed, haversine_meters, AdministrativeTier, WorldState, PIN_POLITY};
use crate::gen::cultures::is_cell_too_close;
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_burg_name, generate_river_name, generate_volcano_name, NameSet};
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::{math, max, min, round, JsMap};
use rustc_hash::FxHashMap;

/// What `settlementsAndPolitiesPlaceCandidateBurg` hands on.
pub struct SettlementsAndPolitiesPlaceCandidateBurg {
    pub base_town_spacing: f64,
    pub max_provincials_per_polity: f64,
    /// `settlementsByPolityId`: polity id -> indices into `settlements`, in insertion order.
    pub settlements_by_polity_id: JsMap<u32, Vec<usize>>,
}

/// Part of `generateSettlementsAndPolities`: `riverRng`, `usedRiverNames`, `habitableAreaFrac`,
/// `baseTownSpacing`, `provincialCountByPolity`, `municipalCount` and what goes with them.
pub fn settlements_and_polities_place_candidate_burg(
    state: &mut WorldState,
    tp: &mut SettlementsAndPolitiesTryPlaceCapital,
) -> SettlementsAndPolitiesPlaceCandidateBurg {
    let n = tp.n;
    let planet_radius = state.meta.planet_radius_meters;
    let world_seed = state.meta.world_seed;
    while let Some((curr_cell, curr_cost)) = tp.heap.pop() {
        let curr_cell = curr_cell as usize;
        if curr_cost > tp.best_cost[curr_cell] + 1e-4 {
            continue;
        }

        let pid = tp.owner_polity[curr_cell] as u32;
        let max_budget =
            if tp.is_city_state_map.get(&pid).copied().unwrap_or(false) { tp.diag_meters * 0.16 } else { tp.diag_meters * 3.1 };
        if curr_cost > max_budget {
            continue;
        }

        let dom_culture = tp.dominant_culture_by_polity.get(&pid).copied().unwrap_or(0);
        let s = state.mesh.cell_neighbor_offsets[curr_cell] as usize;
        let e = state.mesh.cell_neighbor_offsets[curr_cell + 1] as usize;
        for i in s..e {
            let nb = state.mesh.cell_neighbor_ids[i] as usize;
            let cells = &state.cells;
            let is_dry_land = cells.elevation_meters[nb] as f64 >= 0.0 && cells.waterbody_id[nb] == -1;
            if is_dry_land && (cells.pinned_mask[nb] & PIN_POLITY) != 0 {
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
            let mut mult = terrain_expansion_multiplier(state, curr_cell, nb, tp.major_river_flux);
            if is_dry_land && dom_culture > 0 {
                let nb_culture = cells.culture_id[nb] as u32;
                if nb_culture > 0 {
                    mult *= if nb_culture == dom_culture { 0.90 } else { 1.42 };
                }
            }
            let next_cost = curr_cost + step_dist * mult;

            if next_cost <= max_budget && next_cost < tp.best_cost[nb] {
                tp.best_cost[nb] = next_cost;
                tp.owner_polity[nb] = pid as u16;
                if is_dry_land {
                    state.cells.polity_id[nb] = pid as u16;
                }
                tp.heap.push(nb as u32, next_cost);
            }
        }
    }
    // Enforce > 50% primary culture share per unpinned polity around its capital core
    enforce_polity_culture_majority(state, &mut tp.polities, &tp.settlements, &tp.best_cost);
    // Assign culturally matched Markov river names post-culture spread using a decoupled PRNG
    let mut river_rng = create_prng(derive_seed(world_seed as f64, "stage:river-names"));
    let mut used_river_names: NameSet = state.rivers.iter().filter(|r| r.pinned).map(|r| r.name.clone()).collect();
    for ri in 0..state.rivers.len() {
        let river = &state.rivers[ri];
        if river.pinned || river.coordinates.len() < 2 {
            continue;
        }
        let len = river.coordinates.len();
        let sample_idx = if len >= 4 { len - 4 } else { 0 };
        let river_cell = find_nearest_cell(
            &state.mesh,
            river.coordinates[sample_idx] as f64,
            river.coordinates[sample_idx + 1] as f64,
            0.0,
        );
        let mut culture_id = state.cells.culture_id[river_cell] as u32;
        if culture_id == 0 {
            let mid_idx = (len / 4) * 2;
            let mid_cell = find_nearest_cell(
                &state.mesh,
                river.coordinates[mid_idx] as f64,
                river.coordinates[mid_idx + 1] as f64,
                river_cell as f64,
            );
            culture_id = state.cells.culture_id[mid_cell] as u32;
        }
        if culture_id == 0 {
            culture_id = first_living_culture_id(state);
        }
        let name = generate_river_name(
            resolve_culture_language_namebase(state, Some(culture_id)),
            &mut river_rng,
            Some(&mut used_river_names),
        );
        state.rivers[ri].name = name;
    }
    // Assign culturally matched Markov volcano names post-culture spread using a decoupled PRNG
    let mut volcano_rng = create_prng(derive_seed(world_seed as f64, "stage:volcano-names"));
    let mut used_volcano_names: NameSet = NameSet::default();
    let fallback_volcano_culture_id = first_living_culture_id(state);
    for vi in 0..state.volcanoes.len() {
        let volcano = &state.volcanoes[vi];
        let vc = volcano.cell_id as usize;
        let mut culture_id: u32 = if vc < n { state.cells.culture_id[vc] as u32 } else { 0 };
        if culture_id == 0 && vc < n {
            let s = state.mesh.cell_neighbor_offsets[vc] as usize;
            let e = state.mesh.cell_neighbor_offsets[vc + 1] as usize;
            for i in s..e {
                let nb = state.mesh.cell_neighbor_ids[i] as usize;
                let nb_culture = state.cells.culture_id[nb] as u32;
                if nb_culture > 0 {
                    culture_id = nb_culture;
                    break;
                }
            }
        }
        if culture_id == 0 && !tp.settlements.is_empty() {
            let mut best_dist = f64::INFINITY;
            for s in &tp.settlements {
                let d = math::pow(s.lon - volcano.lon, 2.0) + math::pow(s.lat - volcano.lat, 2.0);
                if d < best_dist {
                    best_dist = d;
                    culture_id = s.culture_id;
                }
            }
        }
        if culture_id == 0 {
            culture_id = fallback_volcano_culture_id;
        }
        let kind = volcano.kind;
        let name = generate_volcano_name(
            resolve_culture_language_namebase(state, Some(culture_id)),
            kind,
            &mut volcano_rng,
            Some(&mut used_volcano_names),
        );
        state.volcanoes[vi].name = name;
    }
    // 3. Place secondary settlements (provincial -> municipal -> none) with adaptive landmass spacing
    //    AND dedicated Christaller agricultural market-town distribution across fertile inland plains/savannas
    let state: &WorldState = state;
    let candidates = &tp.candidates;
    let target_settlement_count = tp.target_settlement_count;
    let habitable_area_frac = max(0.06, candidates.len() as f64 / max(1.0, n as f64)).sqrt();
    let base_town_spacing =
        (tp.diag_meters * habitable_area_frac) / max(8.0, max(1.0, target_settlement_count).sqrt() * 1.85);
    let mut provincial_count_by_polity: FxHashMap<u32, f64> = FxHashMap::default();
    let mut municipal_count = 0.0;
    for s in &tp.settlements {
        if s.administrative_tier == AdministrativeTier::Provincial {
            *provincial_count_by_polity.entry(s.polity_id).or_insert(0.0) += 1.0;
        } else if s.administrative_tier == AdministrativeTier::Municipal {
            municipal_count += 1.0;
        }
    }
    let polity_len = tp.polities.len() as f64;
    let max_provincials_per_polity =
        min(6.0, max(3.0, round((target_settlement_count / max(1.0, polity_len)) * 0.085)));
    let max_municipals_total = max(polity_len * 3.0, round(target_settlement_count * 0.34));
    // `new Map(settlements.map((s) => [s.id, s]))`: the last settlement with an id wins.
    let mut capital_by_settlement_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, s) in tp.settlements.iter().enumerate() {
        capital_by_settlement_id.insert(s.id, i);
    }
    let mut capital_is_coastal_by_polity: FxHashMap<u32, bool> = FxHashMap::default();
    for p in &tp.polities {
        if let Some(&ci) = capital_by_settlement_id.get(&p.capital_settlement_id) {
            capital_is_coastal_by_polity.insert(p.id, is_coastal_land_cell(state, tp.settlements[ci].cell_id as usize));
        }
    }
    let mut coastal_prov_count_by_polity: FxHashMap<u32, f64> = FxHashMap::default();
    for s in &tp.settlements {
        if s.administrative_tier == AdministrativeTier::Provincial && is_coastal_land_cell(state, s.cell_id as usize) {
            *coastal_prov_count_by_polity.entry(s.polity_id).or_insert(0.0) += 1.0;
        }
    }
    let top40_hab_threshold = if !candidates.is_empty() {
        let idx = min(candidates.len() as f64 - 1.0, (candidates.len() as f64 * 0.4).floor()) as usize;
        tp.scores[candidates[idx]] as f64
    } else {
        0.0
    };
    let fallback_living_culture_id = first_living_culture_id(state);
    let mut place_candidate_burg = |tp: &mut SettlementsAndPolitiesTryPlaceCapital, c: usize| {
        let cells = &state.cells;
        let [lon, lat] = resolve_settlement_anchor(state, c, &tp.river_mouth_by_cell);
        let pid = cells.polity_id[c] as u32;
        let prov_count = provincial_count_by_polity.get(&pid).copied().unwrap_or(0.0);
        let c_is_coastal = is_coastal_land_cell(state, c);
        let coastal_prov_count = coastal_prov_count_by_polity.get(&pid).copied().unwrap_or(0.0);
        let max_coastal_prov = if capital_is_coastal_by_polity.get(&pid).copied().unwrap_or(false) { 1.0 } else { 2.0 };
        let score = tp.scores[c] as f64;
        let mut tier = AdministrativeTier::None;
        if pid > 0
            && prov_count < max_provincials_per_polity
            && score > 0.65
            && (!c_is_coastal || coastal_prov_count < max_coastal_prov)
        {
            tier = AdministrativeTier::Provincial;
            provincial_count_by_polity.insert(pid, prov_count + 1.0);
            if c_is_coastal {
                coastal_prov_count_by_polity.insert(pid, coastal_prov_count + 1.0);
            }
        } else if municipal_count < max_municipals_total && score > 0.52 {
            tier = AdministrativeTier::Municipal;
            municipal_count += 1.0;
        }

        let burg_culture_id = cells.culture_id[c] as u32;
        let sub_cid = cells.substrate_culture_id[c] as u32;
        let sub_str = cells.substrate_strength[c];
        let use_substrate_toponym = sub_cid > 0
            && sub_str >= 150
            && (tier == AdministrativeTier::Provincial || score >= top40_hab_threshold)
            && tp.toponym_rng.next() < 0.55;
        let burg_namebase = resolve_culture_language_namebase(
            state,
            Some(if use_substrate_toponym {
                sub_cid
            } else if burg_culture_id > 0 {
                burg_culture_id
            } else {
                fallback_living_culture_id
            }),
        );
        let burg_name = generate_burg_name(burg_namebase, &mut tp.rng, Some(&mut tp.used_settlement_names));

        tp.placed_cells.push(c);
        tp.placed_cell_set.insert(c);
        let sid = tp.next_settlement_id;
        tp.next_settlement_id += 1;
        tp.settlements.push(create_stub_settlement(
            sid,
            burg_name,
            c,
            lon,
            lat,
            pid,
            burg_culture_id,
            world_seed,
            tier,
        ));
    };
    let mesh = &state.mesh;
    let candidates = tp.candidates.clone();
    // Stage 3A: Sparse regional hubs followed by interior agricultural market-towns (non-river, non-coast)
    if (tp.settlements.len() as f64) < target_settlement_count {
        let spacing0 = base_town_spacing * 0.95;
        for &c in &candidates {
            if tp.settlements.len() as f64 >= target_settlement_count {
                break;
            }
            if tp.placed_cell_set.contains(&c) {
                continue;
            }
            if is_cell_too_close(mesh, c, &tp.placed_cells, spacing0, planet_radius) {
                continue;
            }
            place_candidate_burg(tp, c);
        }
    }
    let hinterland_cap = (target_settlement_count * 0.78).floor();
    if (tp.settlements.len() as f64) < hinterland_cap {
        let market_spacing = base_town_spacing * 0.74;
        for &c in &candidates {
            if tp.settlements.len() as f64 >= hinterland_cap {
                break;
            }
            if tp.placed_cell_set.contains(&c) {
                continue;
            }
            if (tp.scores[c] as f64) < 0.58
                || state.cells.runoff_flux[c] as f64 >= 8.0
                || is_coastal_land_cell(state, c)
            {
                continue;
            }
            if is_cell_too_close(mesh, c, &tp.placed_cells, market_spacing, planet_radius) {
                continue;
            }
            place_candidate_burg(tp, c);
        }
    }
    // Stage 3B: Relax spacing to fill out exact targetSettlementCount
    for factor in [0.72, 0.52, 0.36, 0.22, 0.12, 0.06] {
        if tp.settlements.len() as f64 >= target_settlement_count {
            break;
        }
        let spacing = base_town_spacing * factor;
        for &c in &candidates {
            if tp.settlements.len() as f64 >= target_settlement_count {
                break;
            }
            if tp.placed_cell_set.contains(&c) {
                continue;
            }
            if is_cell_too_close(mesh, c, &tp.placed_cells, spacing, planet_radius) {
                continue;
            }
            place_candidate_burg(tp, c);
        }
    }
    // Guarantee major interior river/savanna/agricultural towns achieve `'provincial'` status
    // so kingdoms aren't governed exclusively from coastal ports.
    let mut settlements_by_polity_id: JsMap<u32, Vec<usize>> = fmg_js::collections::js_map();
    for (i, s) in tp.settlements.iter().enumerate() {
        if s.polity_id == 0 {
            continue;
        }
        settlements_by_polity_id.entry(s.polity_id).or_default().push(i);
    }
    SettlementsAndPolitiesPlaceCandidateBurg { base_town_spacing, max_provincials_per_polity, settlements_by_polity_id }
}
