//! Port of packages/generator/src/polities/settlements-and-polities-part3.ts.

use super::place_candidate_burg::SettlementsAndPolitiesPlaceCandidateBurg;
use super::resolve_settlement_anchor::is_coastal_land_cell;
use super::try_place_capital::{max_neighbor_elev, SettlementsAndPolitiesTryPlaceCapital};
use crate::core::{haversine_meters, AdministrativeTier, WorldState};
use crate::gen::subdivisions::generate_subdivisions;
use fmg_js::{max, min, round};

/// Part of `generateSettlementsAndPolities`: Set-up.
pub fn settlements_and_polities_part3(
    state: &mut WorldState,
    tp: SettlementsAndPolitiesTryPlaceCapital,
    pcb: SettlementsAndPolitiesPlaceCandidateBurg,
) {
    let SettlementsAndPolitiesTryPlaceCapital { polities, scores, mut settlements, .. } = tp;
    let SettlementsAndPolitiesPlaceCandidateBurg { base_town_spacing, max_provincials_per_polity, settlements_by_polity_id } =
        pcb;
    {
        let state: &WorldState = state;
        let cells = &state.cells;
        let planet_radius = state.meta.planet_radius_meters;
        for p in &polities {
            let Some(p_setts) = settlements_by_polity_id.get(&p.id) else {
                continue;
            };
            if p_setts.len() < 3 {
                continue;
            }
            let mut existing_major: Vec<usize> = p_setts
                .iter()
                .copied()
                .filter(|&i| {
                    let t = settlements[i].administrative_tier;
                    t == AdministrativeTier::Capital || t == AdministrativeTier::Provincial
                })
                .collect();
            let mut prov_count = existing_major
                .iter()
                .filter(|&&i| settlements[i].administrative_tier == AdministrativeTier::Provincial)
                .count() as f64;
            let desired_total_prov = min(max_provincials_per_polity, max(2.0, round(p_setts.len() as f64 * 0.09)));
            if prov_count >= desired_total_prov {
                continue;
            }

            let mut min_lon = f64::INFINITY;
            let mut max_lon = f64::NEG_INFINITY;
            let mut min_lat = f64::INFINITY;
            let mut max_lat = f64::NEG_INFINITY;
            let mut sum_lon = 0.0;
            let mut sum_lat = 0.0;
            for &i in p_setts {
                let s = &settlements[i];
                if s.lon < min_lon {
                    min_lon = s.lon;
                }
                if s.lon > max_lon {
                    max_lon = s.lon;
                }
                if s.lat < min_lat {
                    min_lat = s.lat;
                }
                if s.lat > max_lat {
                    max_lat = s.lat;
                }
                sum_lon += s.lon;
                sum_lat += s.lat;
            }
            let cent_lon = sum_lon / p_setts.len() as f64;
            let cent_lat = sum_lat / p_setts.len() as f64;
            let polity_span_meters = haversine_meters(min_lon, min_lat, max_lon, max_lat, planet_radius);
            let heartland_bonus = |i: usize| -> f64 {
                if polity_span_meters < 1000.0 {
                    return 0.0;
                }
                let s = &settlements[i];
                let d_cent = haversine_meters(s.lon, s.lat, cent_lon, cent_lat, planet_radius);
                max(0.0, 1.0 - d_cent / (polity_span_meters * 0.45)) * 0.32
            };
            let settle_score = |i: usize| -> f64 {
                let cid = settlements[i].cell_id as usize;
                scores[cid] as f64 + min(0.35, cells.runoff_flux[cid] as f64 / 24.0)
                    - (if cells.elevation_meters[cid] as f64 > 500.0 { 0.25 } else { 0.0 })
                    + heartland_bonus(i)
            };

            let mut inland_all: Vec<usize> = p_setts
                .iter()
                .copied()
                .filter(|&i| {
                    let s = &settlements[i];
                    !s.pinned
                        && s.administrative_tier != AdministrativeTier::Capital
                        && s.administrative_tier != AdministrativeTier::Provincial
                        && !is_coastal_land_cell(state, s.cell_id as usize)
                })
                .collect();
            fmg_js::sort::v8_sort_copy(&mut inland_all, |x, y| {
                let sx = settle_score(x);
                let sy = settle_score(y);
                let d = sy - sx;
                if fmg_js::truthy(d) {
                    d
                } else {
                    settlements[x].id as f64 - settlements[y].id as f64
                }
            });
            let is_lowland = |i: usize| -> bool {
                let cid = settlements[i].cell_id as usize;
                cells.elevation_meters[cid] as f64 <= 380.0 && max_neighbor_elev(state, cid) <= 560.0
            };
            let lowland_inland: Vec<usize> = inland_all.iter().copied().filter(|&i| is_lowland(i)).collect();
            let upland_fallback: Vec<usize> = inland_all.iter().copied().filter(|&i| !is_lowland(i)).collect();

            let target_sep = max(base_town_spacing * 1.15, polity_span_meters * 0.22);
            // `promoteFromPool`: the promotions are collected and applied once the pool is done.
            let mut promoted: Vec<usize> = Vec::new();
            let mut promote_from_pool = |pool: &[usize], limit: f64, prov_count: &mut f64, existing_major: &mut Vec<usize>| {
                for spacing_mult in [1.0, 0.68, 0.42] {
                    let min_sep = target_sep * spacing_mult;
                    for &cand in pool {
                        if *prov_count >= limit {
                            break;
                        }
                        if settlements[cand].administrative_tier == AdministrativeTier::Provincial
                            || promoted.contains(&cand)
                        {
                            continue;
                        }
                        let cs = &settlements[cand];
                        let too_close = existing_major.iter().any(|&m| {
                            let ms = &settlements[m];
                            haversine_meters(cs.lon, cs.lat, ms.lon, ms.lat, planet_radius) < min_sep
                        });
                        if too_close {
                            continue;
                        }
                        promoted.push(cand);
                        existing_major.push(cand);
                        *prov_count += 1.0;
                    }
                }
            };
            promote_from_pool(&lowland_inland, desired_total_prov, &mut prov_count, &mut existing_major);
            let min_fallback_prov = min(2.0, desired_total_prov);
            if prov_count < min_fallback_prov {
                promote_from_pool(&upland_fallback, min_fallback_prov, &mut prov_count, &mut existing_major);
            }
            for i in promoted {
                settlements[i].administrative_tier = AdministrativeTier::Provincial;
            }
        }
    }
    for s in settlements.iter_mut() {
        if !s.pinned || s.culture_id == 0 {
            s.culture_id = state.cells.culture_id[s.cell_id as usize] as u32;
        }
    }
    state.polities = polities;
    state.settlements = settlements;
    generate_subdivisions(state);
}
