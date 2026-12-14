//! Port of packages/generator/src/rural-economy/spur-priority.ts.

use super::b::RuralEconomyB;
use super::default_radius_meters_for::{default_radius_meters_for, or_num, spur_priority};
use super::describe_rural_site::describe_rural_site;
use super::generate_rural_economy_args::GenerateRuralEconomyArgs;
use super::is_too_close::{RuralEconomyIsTooClose, SiteCandidate};
use super::resolve_mine_deposit::{resolve_agrarian_regime, FOREST_BIOMES};
use super::route_clearance::RouteClearanceIndex;
use super::routes::RuralEconomyRoutes;
use crate::core::{
    create_prng, derive_seed, rural_site_category_of, ArchitecturalStyle, RouteMedium, RuralSite, RuralSiteContext,
    RuralSiteKind, TradeGood, BIOMES,
};
use crate::gen::naming::generate_polity_name::generate_burg_name;
use fmg_js::num::{number_to_string, string_to_number, to_fixed};
use fmg_js::{max, min, round, JsSet};
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// Part of `generateRuralEconomy`: the values `ruralEconomySpurPriority` creates.
/// `settlementByCell` maps a cell to an index into `state.settlements` (last settlement on the
/// cell wins, as `new Map(entries)` does); `sitesForSpurs` holds indexes into `ruralSites`.
pub struct RuralEconomySpurPriority {
    pub max_spur_hops: u8,
    pub r: f64,
    pub dist_arr: Vec<f64>,
    pub hops_arr: Vec<u8>,
    pub network_coord_by_cell: FxHashMap<u32, [f64; 2]>,
    pub network_sett_by_cell: FxHashMap<u32, i32>,
    pub parent_arr: Vec<i32>,
    pub search_gen: u32,
    pub seen_arr: Vec<u32>,
    pub settlement_by_cell: FxHashMap<u32, usize>,
    pub sites_for_spurs: Vec<usize>,
}

/// Part of `generateRuralEconomy`: `nextSiteId`, `usedNames`, `usedSiteCells`, `placedOreMineCells`,
/// `seenGemSpecialties`, `settlementByCell` and what goes with them.
pub fn rural_economy_spur_priority(
    args: &mut GenerateRuralEconomyArgs,
    routes_part: &RuralEconomyRoutes,
    b_part: &mut RuralEconomyB,
    is_too_close_part: &mut RuralEconomyIsTooClose,
) -> RuralEconomySpurPriority {
    let state = &*args.state;
    let n = routes_part.n;
    let (mesh, cells) = (&state.mesh, &state.cells);
    let RuralEconomyIsTooClose { buckets, is_too_close, occupied_cells, quotas, rural_sites } = is_too_close_part;
    let mut next_site_id = routes_part.pinned_sites.iter().fold(0.0, |m, s| max(m, s.id as f64)) + 1.0;
    let mut used_names: FxHashSet<String> = routes_part.pinned_sites.iter().map(|s| s.name.clone()).collect();
    let mut used_site_cells: FxHashSet<u32> = occupied_cells.clone();
    let mut placed_ore_mine_cells: Vec<u32> = Vec::new();
    let mut seen_gem_specialties: FxHashSet<&'static str> = FxHashSet::default();
    let route_clear = RouteClearanceIndex::new(state);
    for &(kind, quota) in quotas.iter() {
        // Smelters / bloomeries are sited strictly within 1-2 cells of an actual placed ore mine
        if kind == RuralSiteKind::Smelter && !placed_ore_mine_cells.is_empty() {
            let mut smelter_seen: FxHashSet<u32> = FxHashSet::default();
            for &mine_cell in &placed_ore_mine_cells {
                let mut ring1: Vec<u32> = Vec::new();
                let s1 = mesh.cell_neighbor_offsets[mine_cell as usize] as usize;
                let e1 = mesh.cell_neighbor_offsets[mine_cell as usize + 1] as usize;
                for k in s1..e1 {
                    let nb = mesh.cell_neighbor_ids[k];
                    if cells.elevation_meters[nb as usize] as f64 >= 0.0 && cells.waterbody_id[nb as usize] == -1 {
                        ring1.push(nb);
                    }
                }
                let mut candidates2: JsSet<u32> = ring1.iter().copied().collect();
                for &r1 in &ring1 {
                    let s2 = mesh.cell_neighbor_offsets[r1 as usize] as usize;
                    let e2 = mesh.cell_neighbor_offsets[r1 as usize + 1] as usize;
                    for k in s2..e2 {
                        let nb2 = mesh.cell_neighbor_ids[k];
                        if cells.elevation_meters[nb2 as usize] as f64 >= 0.0 && cells.waterbody_id[nb2 as usize] == -1 {
                            candidates2.insert(nb2);
                        }
                    }
                }
                for &c in &candidates2 {
                    if c == mine_cell
                        || smelter_seen.contains(&c)
                        || used_site_cells.contains(&c)
                        || b_part.is_settlement_cell[c as usize] == 1
                    {
                        continue;
                    }
                    smelter_seen.insert(c);
                    let b_name = BIOMES[cells.biome_id[c as usize] as usize];
                    let is_wooded = FOREST_BIOMES.contains(&b_name);
                    let has_stream = cells.runoff_flux[c as usize] as f64 >= 5.0;
                    if !is_wooded && !has_stream && b_part.on_land_route[c as usize] != 1 {
                        continue;
                    }
                    let is_adj1 = ring1.contains(&c);
                    let score = (if is_adj1 { 1.3 } else { 0.95 })
                        + (if is_wooded { 0.35 } else { 0.0 })
                        + (if has_stream { 0.35 } else { 0.0 })
                        + (if b_part.on_land_route[c as usize] == 1 { 0.25 } else { 0.0 })
                        + b_part.rng.next() * 0.2;
                    buckets[RuralSiteKind::Smelter as usize].push(SiteCandidate { cell_id: c, kind: RuralSiteKind::Smelter, score });
                }
            }
        }

        let list = &mut buckets[kind as usize];
        fmg_js::sort::sort_by(list, |a, b2| or_num(b2.score - a.score, a.cell_id as f64 - b2.cell_id as f64));
        let mut placed_for_kind = 0.0;
        let spacing_mult = match kind {
            RuralSiteKind::Mine | RuralSiteKind::Saltworks => 0.72,
            RuralSiteKind::Smelter => 0.45,
            _ => 1.0,
        };

        let mut i = 0;
        while i < list.len() && placed_for_kind < quota {
            let cand = list[i];
            i += 1;
            let orig_c = cand.cell_id;
            if used_site_cells.contains(&orig_c) {
                continue;
            }
            let (raw_lon, raw_lat) = (mesh.cell_lon[orig_c as usize] as f64, mesh.cell_lat[orig_c as usize] as f64);
            let Some((c, lon, lat, waterfront_orient, on_river, on_coast_opt)) =
                route_clear.resolve_rural_site_coords(state, kind, raw_lon, raw_lat, orig_c)
            else {
                continue;
            };
            let cu = c as usize;
            if used_site_cells.contains(&c) || is_too_close.call(lon, lat, spacing_mult) {
                continue;
            }

            let culture_id = cells.culture_id[cu] as u32;
            let culture = b_part.culture_by_id.get(&culture_id).map(|&i| &state.cultures[i]);
            let style: ArchitecturalStyle =
                culture.map(|c| c.architectural_style).unwrap_or(ArchitecturalStyle::MedievalEuropean);
            let biome = BIOMES[cells.biome_id[cu] as usize];
            let elev = cells.elevation_meters[cu] as f64;
            let temp = cells.temp_mean_c[cu] as f64;
            let precip = cells.precip_mm[cu] as f64;
            let flux = cells.runoff_flux[cu] as f64;
            let slope = b_part.slope_grade[cu] as f64;
            let on_coast = on_coast_opt.unwrap_or(b_part.touches_coast[cu] == 1);
            let regime = resolve_agrarian_regime(style, biome, precip, flux, slope);

            let site_seed = derive_seed(b_part.seed as f64, &format!("rural-site:{}:{}", c, kind.as_str()));
            let mut site_rng = create_prng(site_seed);
            let seismic = if b_part.has_seismic { cells.seismic_hazard[cu] as f64 } else { 0.0 };
            let has_tectonics = b_part.has_tectonics;
            let mut desc = describe_rural_site(
                kind,
                regime,
                biome,
                style,
                elev,
                temp,
                seismic,
                on_coast,
                has_tectonics,
                site_rng.next(),
            );
            if kind == RuralSiteKind::Mine && desc.goods.contains(&TradeGood::Gems) {
                if seen_gem_specialties.contains(desc.specialty) {
                    let max_gem_roll = if seismic >= 95.0 || elev >= 1100.0 {
                        0.45
                    } else if has_tectonics {
                        0.39
                    } else {
                        0.31
                    };
                    for _attempt in 0..12 {
                        let alt = describe_rural_site(
                            kind,
                            regime,
                            biome,
                            style,
                            elev,
                            temp,
                            seismic,
                            on_coast,
                            has_tectonics,
                            site_rng.next() * max_gem_roll,
                        );
                        if alt.goods.contains(&TradeGood::Gems) && !seen_gem_specialties.contains(alt.specialty) {
                            desc = alt;
                            break;
                        }
                    }
                }
                seen_gem_specialties.insert(desc.specialty);
            }

            let nb = culture
                .and_then(|c| b_part.namebase_by_id.get(&c.namebase_id).copied())
                .or(b_part.default_nb)
                .map(|i| &state.namebases[i]);
            let suffix_idx = (site_rng.next() * desc.suffixes.len() as f64).floor();
            let suffix = desc.suffixes.get(suffix_idx as usize).copied().unwrap_or("Works");
            let mut base_name = match nb {
                Some(nb) => generate_burg_name(nb, &mut site_rng, Some(&mut used_names)),
                None => format!("Site {}", number_to_string(next_site_id)),
            };
            let mut full_name = format!("{base_name} {suffix}");
            if used_names.contains(&full_name) {
                base_name = match nb {
                    Some(nb) => generate_burg_name(nb, &mut site_rng, Some(&mut used_names)),
                    None => format!("Site {}", number_to_string(next_site_id)),
                };
                full_name = format!("{base_name} {suffix}");
            }
            used_names.insert(full_name.clone());

            // Canonical waterfront orientation (+y waterward) or terrain/flow alignment
            let orientation_rad = if let Some(fang) = waterfront_orient {
                fang
            } else if on_river {
                b_part.flow_angle[cu] as f64
            } else if slope >= 0.025 {
                b_part.flow_angle[cu] as f64 + PI * 0.5
            } else {
                (site_rng.next() - 0.5) * PI
            };

            let id = next_site_id as u32;
            next_site_id += 1.0;
            let radius_meters = round(default_radius_meters_for(kind) * (0.88 + site_rng.next() * 0.24));
            let on_land_route = b_part.on_land_route[cu] == 1;
            let goods = desc.goods;
            rural_sites.push(RuralSite {
                id,
                name: full_name,
                kind,
                category: rural_site_category_of(kind),
                specialty: desc.specialty.to_string(),
                technique: desc.technique.to_string(),
                regime,
                cell_id: c,
                lon,
                lat,
                polity_id: cells.polity_id[cu] as u32,
                culture_id,
                style,
                nearest_settlement_id: b_part.nearest_sett_id[cu] as u32,
                orientation_rad,
                radius_meters,
                site_seed,
                goods: goods.clone(),
                site_context: RuralSiteContext {
                    on_river,
                    on_coast,
                    near_road: on_land_route,
                    slope_grade: string_to_number(&to_fixed(slope, 4)),
                    elevation_meters: round(elev),
                },
                pinned: false,
            });

            used_site_cells.insert(orig_c);
            used_site_cells.insert(c);
            if kind == RuralSiteKind::Mine && goods.contains(&TradeGood::Ore) {
                placed_ore_mine_cells.push(c);
            }
            is_too_close.placed_coords.push([lon, lat]);
            placed_for_kind += 1.0;
        }
    }
    // 7. Build first-class terrain-routed `Route` spurs
    let mut settlement_by_cell: FxHashMap<u32, usize> = FxHashMap::default();
    let mut network_coord_by_cell: FxHashMap<u32, [f64; 2]> = FxHashMap::default();
    let mut network_sett_by_cell: FxHashMap<u32, i32> = FxHashMap::default();
    for &si in &b_part.sorted_settlements {
        let s = &state.settlements[si];
        settlement_by_cell.insert(s.cell_id, si);
    }
    for &si in &b_part.sorted_settlements {
        let s = &state.settlements[si];
        network_coord_by_cell.insert(s.cell_id, [s.lon, s.lat]);
        network_sett_by_cell.insert(s.cell_id, s.id as i32);
    }
    for r in &state.routes {
        if r.medium != RouteMedium::Land || r.to_rural_site_id.is_some() {
            continue;
        }
        let path = &r.cell_path;
        let coords = &r.coordinates;
        let pt_count = coords.len() >> 1;
        if path.is_empty() || pt_count == 0 {
            continue;
        }
        for i in 0..path.len() {
            let c = path[i];
            if c as usize >= n || network_coord_by_cell.contains_key(&c) {
                continue;
            }
            let cx = mesh.cell_lon[c as usize] as f64;
            let cy = mesh.cell_lat[c as usize] as f64;
            let ptc = pt_count as f64;
            let approx_idx =
                min(ptc - 1.0, round((i as f64 / max(1.0, path.len() as f64 - 1.0)) * (ptc - 1.0)));
            let lo = max(0.0, approx_idx - 4.0) as usize;
            let hi = min(ptc - 1.0, approx_idx + 4.0) as usize;
            let mut best_x = cx;
            let mut best_y = cy;
            let mut best_d2 = f64::INFINITY;
            for k in lo..=hi {
                let px = coords[k * 2] as f64;
                let py = coords[k * 2 + 1] as f64;
                let d2 = (px - cx) * (px - cx) + (py - cy) * (py - cy);
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_x = px;
                    best_y = py;
                }
            }
            network_coord_by_cell.insert(c, [best_x, best_y]);
            let ns = b_part.nearest_sett_id[c as usize];
            network_sett_by_cell.insert(c, if ns >= 0 { ns } else { r.from_settlement_id });
        }
    }
    let mut sites_for_spurs: Vec<usize> = (0..rural_sites.len()).collect();
    fmg_js::sort::v8_sort_copy(&mut sites_for_spurs, |a, b2| {
        let (a, b2) = (&rural_sites[a], &rural_sites[b2]);
        or_num(spur_priority(a.kind) - spur_priority(b2.kind), a.id as f64 - b2.id as f64)
    });
    RuralEconomySpurPriority {
        max_spur_hops: 24,
        r: state.meta.planet_radius_meters,
        dist_arr: vec![0.0; n],
        hops_arr: vec![0; n],
        network_coord_by_cell,
        network_sett_by_cell,
        parent_arr: vec![0; n],
        search_gen: 0,
        seen_arr: vec![0; n],
        settlement_by_cell,
        sites_for_spurs,
    }
}
