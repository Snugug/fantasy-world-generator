//! Cultural naming for rivers, waterfalls, and volcanoes after polity/culture spread.

use super::try_place_capital::first_living_culture_id;
use crate::core::{create_prng, derive_seed, Settlement, WaterbodyKind, WaterfallKind, WorldState};
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{
    generate_markov_word, generate_polity_name::to_roman, generate_river_name, generate_volcano_name, NameSet,
};
use crate::gen::voronoi_geom::find_nearest_cell;
use fmg_js::math;
use rustc_hash::FxHashMap;

pub(crate) fn assign_river_waterfall_and_volcano_names(
    state: &mut WorldState,
    settlements: &[Settlement],
    n: usize,
    world_seed: u32,
) {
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

    // Sync waterfall names to their parent river's culturally assigned name (deduplicated).
    // Process downstream-most falls FIRST (`vertex_index` descending per river) so when a river
    // has two falls of the same kind, the UPSTREAM one is always named "Upper <River> Falls"!
    if let Some(ref mut waterfalls) = state.waterfalls {
        let mut river_name_by_id: FxHashMap<u32, String> = FxHashMap::default();
        for r in &state.rivers {
            river_name_by_id.insert(r.id, r.name.clone());
        }
        let mut order: Vec<usize> = (0..waterfalls.len()).collect();
        order.sort_by(|&a, &b| {
            waterfalls[a]
                .river_id
                .cmp(&waterfalls[b].river_id)
                .then_with(|| waterfalls[b].vertex_index.cmp(&waterfalls[a].vertex_index))
        });
        let mut used_wf: NameSet = NameSet::default();
        for idx in order {
            let wf = &mut waterfalls[idx];
            let base = river_name_by_id
                .get(&wf.river_id)
                .map(|s| s.trim_end_matches(" River").trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "High".to_string());
            let suffix = match wf.kind {
                WaterfallKind::Cataract => "Cataract",
                WaterfallKind::Plunge => "Falls",
                WaterfallKind::Cascade => "Cascades",
                WaterfallKind::Rapids => "Rapids",
            };
            let mut cand = format!("{base} {suffix}");
            if used_wf.contains(&cand) {
                let mut n_idx = 2usize;
                while used_wf.contains(&format!("Upper {base} {suffix}")) && n_idx == 2 {
                    n_idx += 1;
                }
                cand = if n_idx == 2 {
                    format!("Upper {base} {suffix}")
                } else {
                    format!("{base} {suffix} {}", to_roman(n_idx as f64))
                };
            }
            used_wf.insert(cand.clone());
            wf.name = cand;
        }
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
        if culture_id == 0 && !settlements.is_empty() {
            let mut best_dist = f64::INFINITY;
            for s in settlements {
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

    // Assign culturally matched, geomorphic lake names (`Tarn` strictly for alpine <= 180 km² lakes).
    assign_geomorphic_lake_names(state, settlements, n, world_seed);
}

fn assign_geomorphic_lake_names(state: &mut WorldState, settlements: &[Settlement], n: usize, world_seed: u32) {
    let mut lake_rng = create_prng(derive_seed(world_seed as f64, "stage:lake-names"));
    let mut used_lakes: NameSet = NameSet::default();
    let fallback_culture = first_living_culture_id(state);
    let m_per_deg_lat = state.meta.planet_radius_meters * std::f64::consts::PI / 180.0;

    for wi in 0..state.waterbodies.len() {
        let kind = state.waterbodies[wi].kind;
        if kind == WaterbodyKind::Ocean {
            continue;
        }
        let wid = state.waterbodies[wi].id as i32;
        let elev = state.waterbodies[wi].surface_elevation_meters;

        // Compute true polygon area in km² and centroid from rendered lake rings.
        let mut area_km2 = 0.0_f64;
        let mut cx = 0.0_f64;
        let mut cy = 0.0_f64;
        let mut pt_cnt = 0usize;
        for ring in &state.waterbodies[wi].polygon_rings {
            if ring.len() < 3 {
                continue;
            }
            let r_lat = ring.iter().map(|p| p[1]).sum::<f64>() / ring.len() as f64;
            let m_lon = m_per_deg_lat * (r_lat * std::f64::consts::PI / 180.0).cos().max(0.15);
            let mut sum = 0.0_f64;
            for i in 0..ring.len() {
                let a = ring[i];
                let b = ring[(i + 1) % ring.len()];
                sum += (a[0] * m_lon) * (b[1] * m_per_deg_lat) - (b[0] * m_lon) * (a[1] * m_per_deg_lat);
                cx += a[0];
                cy += a[1];
                pt_cnt += 1;
            }
            area_km2 += (sum.abs() * 0.5) / 1e6;
        }
        if pt_cnt > 0 {
            cx /= pt_cnt as f64;
            cy /= pt_cnt as f64;
        }

        // Find dominant adjacent culture along the lake shore.
        let mut culture_counts: FxHashMap<u32, usize> = FxHashMap::default();
        for c in 0..n {
            if state.cells.waterbody_id[c] != wid {
                continue;
            }
            let s = state.mesh.cell_neighbor_offsets[c] as usize;
            let e = state.mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                let nb = state.mesh.cell_neighbor_ids[i] as usize;
                let cid = state.cells.culture_id[nb] as u32;
                if cid > 0 {
                    *culture_counts.entry(cid).or_insert(0) += 1;
                }
            }
        }
        let mut culture_id = culture_counts
            .into_iter()
            .max_by_key(|&(_, cnt)| cnt)
            .map(|(cid, _)| cid)
            .unwrap_or(0);
        if culture_id == 0 && !settlements.is_empty() && pt_cnt > 0 {
            let mut best_d = f64::INFINITY;
            for s in settlements {
                let d = math::pow(s.lon - cx, 2.0) + math::pow(s.lat - cy, 2.0);
                if d < best_d {
                    best_d = d;
                    culture_id = s.culture_id;
                }
            }
        }
        if culture_id == 0 {
            culture_id = fallback_culture;
        }

        let nb = resolve_culture_language_namebase(state, Some(culture_id));
        let stem = generate_markov_word(nb, &mut lake_rng, None);
        let title_stem = if stem.is_empty() { "Aurelia".to_string() } else { stem };

        let candidate = match kind {
            WaterbodyKind::SaltwaterLake => {
                if area_km2 >= 1400.0 {
                    format!("{title_stem} Salt Sea")
                } else {
                    let suffixes = ["Salt Lake", "Salina", "Salt Mere"];
                    let suf = suffixes[(lake_rng.next() * suffixes.len() as f64) as usize % suffixes.len()];
                    format!("{title_stem} {suf}")
                }
            }
            WaterbodyKind::FreshwaterLake | WaterbodyKind::Ocean => {
                // `Tarn` is STRICTLY restricted to small alpine cirque lakes (`elev >= 900 m && area <= 180 km²`).
                if elev >= 900.0 && area_km2 <= 180.0 {
                    if lake_rng.next() < 0.72 {
                        format!("{title_stem} Tarn")
                    } else {
                        format!("Loch {title_stem}")
                    }
                } else if area_km2 >= 1500.0 {
                    if lake_rng.next() < 0.65 {
                        format!("Lake {title_stem}")
                    } else {
                        format!("{title_stem} Water")
                    }
                } else if elev >= 450.0 {
                    let pick = lake_rng.next();
                    if pick < 0.45 {
                        format!("Loch {title_stem}")
                    } else if pick < 0.80 {
                        format!("Lake {title_stem}")
                    } else {
                        format!("{title_stem} Water")
                    }
                } else {
                    let pick = lake_rng.next();
                    if pick < 0.50 {
                        format!("Lake {title_stem}")
                    } else if pick < 0.82 {
                        format!("{title_stem} Mere")
                    } else {
                        format!("{title_stem} Water")
                    }
                }
            }
        };

        let mut final_name = candidate.clone();
        let mut n_idx = 2usize;
        while used_lakes.contains(&final_name) {
            final_name = format!("{candidate} {}", to_roman(n_idx as f64));
            n_idx += 1;
        }
        used_lakes.insert(final_name.clone());
        state.waterbodies[wi].name = Some(final_name);
    }
}
