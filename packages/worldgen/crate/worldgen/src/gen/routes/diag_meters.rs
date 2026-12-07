//! Port of packages/generator/src/routes/diag-meters.ts.

use super::emit_sea_route::{pair_key_for, RoutesEmitSeaRoute};
use super::find_sea_path::{find_sea_path, shortest_land_network_distance};
use super::generate_routes_args::GenerateRoutesArgs;
use crate::core::{AdministrativeTier, RouteMedium, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use fmg_js::{JsMap, JsSet};

fn tier_weight(s: &Settlement) -> f64 {
    match s.administrative_tier {
        AdministrativeTier::Capital => 4.0,
        AdministrativeTier::Provincial => 3.0,
        AdministrativeTier::Municipal => 2.0,
        _ => 1.0,
    }
}

struct LandmassPorts<'s> {
    ports: Vec<&'s Settlement>,
}

struct PairCand<'s> {
    a: &'s Settlement,
    b: &'s Settlement,
    dist: f64,
    score: f64,
}

/// Part of `generateRoutes`: `diagMeters`.
pub fn routes_diag_meters<'s>(args: &GenerateRoutesArgs<'s>, part: &mut RoutesEmitSeaRoute<'s>) -> f64 {
    let state: &'s WorldState = args.state;
    let meta = &state.meta;
    let mesh = &state.mesh;
    let r = meta.planet_radius_meters;
    // 2B-ii. Inter-continental & cross-sea maritime trade corridors.
    if part.harbors.len() >= 2 {
        let n = mesh.cell_count as usize;
        let mut cell_land_comp = vec![-1i32; n];
        let mut next_land_comp = 0;
        let is_land = |c: usize| state.cells.elevation_meters[c] >= 0.0 && state.cells.waterbody_id[c] == -1;
        let mut lq: Vec<usize> = Vec::new();
        for c in 0..n {
            if cell_land_comp[c] != -1 || !is_land(c) {
                continue;
            }
            let cid = next_land_comp;
            next_land_comp += 1;
            cell_land_comp[c] = cid;
            lq.clear();
            lq.push(c);
            let mut qi = 0;
            while qi < lq.len() {
                let u = lq[qi];
                qi += 1;
                let s = mesh.cell_neighbor_offsets[u] as usize;
                let e = mesh.cell_neighbor_offsets[u + 1] as usize;
                for k in s..e {
                    let nb = mesh.cell_neighbor_ids[k] as usize;
                    if cell_land_comp[nb] == -1 && is_land(nb) {
                        cell_land_comp[nb] = cid;
                        lq.push(nb);
                    }
                }
            }
        }
        let map_scale_km = fmg_js::max(800.0, {
            let w = meta.params.map_width_km.unwrap_or(f64::NAN);
            if fmg_js::truthy(w) {
                w
            } else {
                3200.0
            }
        });
        let scale_boost = if map_scale_km >= 8000.0 {
            1.65
        } else if map_scale_km >= 5000.0 {
            1.3
        } else {
            1.0
        };

        let basins: Vec<Vec<&'s Settlement>> = part.harbors_by_basin.values().cloned().collect();
        for basin_harbors in &basins {
            let mut by_landmass: JsMap<i32, Vec<&'s Settlement>> = JsMap::default();
            for &h in basin_harbors {
                let lid = cell_land_comp.get(h.cell_id as usize).copied().unwrap_or(-1);
                if lid < 0 {
                    continue;
                }
                by_landmass.entry(lid).or_default().push(h);
            }
            if by_landmass.len() < 2 {
                continue;
            }
            let mut landmasses: Vec<LandmassPorts<'s>> = by_landmass
                .values()
                .map(|list| {
                    let mut ports = list.clone();
                    fmg_js::sort::sort_by(&mut ports, |a, b| {
                        let d = tier_weight(b) - tier_weight(a);
                        if fmg_js::truthy(d) {
                            d
                        } else {
                            b.population - a.population
                        }
                    });
                    LandmassPorts { ports }
                })
                .collect();
            fmg_js::sort::sort_by(&mut landmasses, |a, b| b.ports.len() as f64 - a.ports.len() as f64);
            landmasses.truncate(8);

            for i in 0..landmasses.len() {
                for j in i + 1..landmasses.len() {
                    let lm_a = &landmasses[i];
                    let lm_b = &landmasses[j];
                    if lm_a.ports.len() < 2 && lm_b.ports.len() < 2 {
                        continue;
                    }
                    let min_ports = lm_a.ports.len().min(lm_b.ports.len()) as f64;
                    let is_major_pair = lm_a.ports.len() >= 3 && lm_b.ports.len() >= 3;
                    let target_crossings = if is_major_pair {
                        fmg_js::min(8.0, fmg_js::max(3.0, fmg_js::round(fmg_js::min(5.0, (min_ports * 0.65).ceil()) * scale_boost)))
                    } else {
                        fmg_js::min(3.0, fmg_js::max(1.0, fmg_js::round(fmg_js::min(2.0, min_ports) * if scale_boost > 1.2 { 1.4 } else { 1.0 })))
                    };

                    let top_a = &lm_a.ports[..lm_a.ports.len().min(8)];
                    let top_b = &lm_b.ports[..lm_b.ports.len().min(8)];
                    let mut pair_cands: Vec<PairCand<'s>> = Vec::new();
                    for &a in top_a {
                        for &b in top_b {
                            let dist = haversine_meters(a.lon, a.lat, b.lon, b.lat, r);
                            let prominence = (tier_weight(a) + tier_weight(b)) * 0.5
                                + fmg_js::math::log10(fmg_js::max(100.0, a.population + b.population)) * 0.18;
                            pair_cands.push(PairCand { a, b, dist, score: prominence / fmg_js::math::pow(fmg_js::max(50_000.0, dist), 0.55) });
                        }
                    }
                    fmg_js::sort::sort_by(&mut pair_cands, |x, y| y.score - x.score);

                    let mut used_a: JsSet<u32> = JsSet::default();
                    let mut used_b: JsSet<u32> = JsSet::default();
                    let mut existing_crossings = 0.0;
                    for &a in &lm_a.ports {
                        for &b in &lm_b.ports {
                            if part.connected_pairs.contains(&pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64)) {
                                existing_crossings += 1.0;
                                used_a.insert(a.id);
                                used_b.insert(b.id);
                            }
                        }
                    }
                    if existing_crossings >= target_crossings {
                        continue;
                    }

                    let min_port_spacing_m = fmg_js::max(120_000.0, (map_scale_km * 1000.0) * 0.075);
                    let is_well_spaced = |cand: &Settlement, used_ids: &JsSet<u32>, pool: &[&Settlement]| -> bool {
                        for &uid in used_ids {
                            if uid == cand.id {
                                return false;
                            }
                            if let Some(other) = pool.iter().find(|p| p.id == uid) {
                                if haversine_meters(cand.lon, cand.lat, other.lon, other.lat, r) < min_port_spacing_m {
                                    return false;
                                }
                            }
                        }
                        true
                    };

                    let mut path_attempts = 0.0;
                    let max_path_attempts = target_crossings * 3.0 + 4.0;
                    for require_spread in [true, false] {
                        for cand in &pair_cands {
                            let (a, b, cand_dist) = (cand.a, cand.b, cand.dist);
                            if existing_crossings >= target_crossings || path_attempts >= max_path_attempts {
                                break;
                            }
                            let sea_key = pair_key_for(RouteMedium::Sea, a.id as i64, b.id as i64);
                            if part.connected_pairs.contains(&sea_key) {
                                continue;
                            }
                            if require_spread && (!is_well_spaced(a, &used_a, &lm_a.ports) || !is_well_spaced(b, &used_b, &lm_b.ports)) {
                                continue;
                            }
                            let deg_a = part.sea_network_adj.get(&(a.id as i64)).map_or(0, |l| l.len());
                            let deg_b = part.sea_network_adj.get(&(b.id as i64)).map_or(0, |l| l.len());
                            let cap = |s: &Settlement| match s.administrative_tier {
                                AdministrativeTier::Capital => 6,
                                AdministrativeTier::Provincial => 5,
                                _ => 4,
                            };
                            if deg_a >= cap(a) || deg_b >= cap(b) {
                                continue;
                            }
                            let detour_factor = if map_scale_km >= 8000.0 {
                                1.08
                            } else if map_scale_km >= 5000.0 {
                                1.16
                            } else {
                                1.26
                            };
                            let existing_sea_dist_pre = shortest_land_network_distance(&part.sea_network_adj, a.id as i64, b.id as i64);
                            if existing_sea_dist_pre <= cand_dist * detour_factor {
                                continue;
                            }
                            path_attempts += 1.0;
                            let Some(sea_result) = find_sea_path(
                                state,
                                a,
                                b,
                                &part.existing_sea_edges,
                                cand_dist * 3.8,
                                Some(&mut part.route_scratch),
                                None,
                                None,
                                Some(&mut part.harbor_cache),
                            ) else {
                                continue;
                            };
                            if sea_result.ocean_path.is_empty() {
                                continue;
                            }
                            if existing_sea_dist_pre <= sea_result.length_meters * detour_factor {
                                continue;
                            }
                            part.emit_sea_route(state, a, b, &sea_result);
                            used_a.insert(a.id);
                            used_b.insert(b.id);
                            existing_crossings += 1.0;
                        }
                    }
                }
            }
        }
    }
    // 2C. Navigable major-river estuary shipping.
    haversine_meters(meta.bounds.min_lon, meta.bounds.min_lat, meta.bounds.max_lon, meta.bounds.max_lat, r)
}
