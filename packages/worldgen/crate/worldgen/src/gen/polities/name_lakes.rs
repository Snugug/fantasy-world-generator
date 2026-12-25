//! Cultural, geomorphic naming for lakes after polity/culture spread.

use super::try_place_capital::first_living_culture_id;
use crate::core::{create_prng, derive_seed, Prng, Settlement, WaterbodyKind, WorldState};
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::{generate_markov_word, generate_polity_name::to_roman, NameSet};
use rustc_hash::FxHashMap;

/// A lake's true area in km² and the mean of its ring points (`pt_cnt` of them).
#[derive(Clone, Copy)]
struct LakeShape {
    area_km2: f64,
    cx: f64,
    cy: f64,
    pt_cnt: usize,
}

/// Compute true polygon area in km² and centroid from rendered lake rings.
fn lake_shape(rings: &[Vec<[f64; 2]>], m_per_deg_lat: f64) -> LakeShape {
    let mut area_km2 = 0.0_f64;
    let mut cx = 0.0_f64;
    let mut cy = 0.0_f64;
    let mut pt_cnt = 0usize;
    for ring in rings {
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
    LakeShape { area_km2, cx, cy, pt_cnt }
}

/// Find dominant adjacent culture along the lake shore, else the culture of the settlement
/// nearest the lake, else `fallback_culture`.
fn lake_culture(state: &WorldState, settlements: &[Settlement], n: usize, wid: i32, shape: &LakeShape, fallback_culture: u32) -> u32 {
    let LakeShape { cx, cy, pt_cnt, .. } = *shape;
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
            let d = f64::powf(s.lon - cx, 2.0) + f64::powf(s.lat - cy, 2.0);
            if d < best_d {
                best_d = d;
                culture_id = s.culture_id;
            }
        }
    }
    if culture_id == 0 {
        culture_id = fallback_culture;
    }
    culture_id
}

/// A lake's name around `title_stem`, in a form that suits its kind, area and elevation.
fn lake_name_candidate(kind: WaterbodyKind, title_stem: &str, area_km2: f64, elev: f64, lake_rng: &mut Prng) -> String {
    match kind {
        WaterbodyKind::SaltwaterLake => {
            if area_km2 >= 1400.0 {
                format!("{title_stem} Salt Sea")
            } else {
                let suffixes = ["Salt Lake", "Salina", "Salt Mere"];
                let suf = suffixes[(lake_rng.next_unit() * suffixes.len() as f64) as usize % suffixes.len()];
                format!("{title_stem} {suf}")
            }
        }
        WaterbodyKind::FreshwaterLake | WaterbodyKind::Ocean => {
            // `Tarn` is STRICTLY restricted to small alpine cirque lakes (`elev >= 900 m && area <= 180 km²`).
            if elev >= 900.0 && area_km2 <= 180.0 {
                if lake_rng.next_unit() < 0.72 {
                    format!("{title_stem} Tarn")
                } else {
                    format!("Loch {title_stem}")
                }
            } else if area_km2 >= 1500.0 {
                if lake_rng.next_unit() < 0.65 {
                    format!("Lake {title_stem}")
                } else {
                    format!("{title_stem} Water")
                }
            } else if elev >= 450.0 {
                let pick = lake_rng.next_unit();
                if pick < 0.45 {
                    format!("Loch {title_stem}")
                } else if pick < 0.80 {
                    format!("Lake {title_stem}")
                } else {
                    format!("{title_stem} Water")
                }
            } else {
                let pick = lake_rng.next_unit();
                if pick < 0.50 {
                    format!("Lake {title_stem}")
                } else if pick < 0.82 {
                    format!("{title_stem} Mere")
                } else {
                    format!("{title_stem} Water")
                }
            }
        }
    }
}

/// Assign culturally matched, geomorphic lake names (`Tarn` strictly for alpine <= 180 km² lakes).
pub(super) fn assign_geomorphic_lake_names(state: &mut WorldState, settlements: &[Settlement], n: usize, world_seed: u32) {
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

        let shape = lake_shape(&state.waterbodies[wi].polygon_rings, m_per_deg_lat);
        let culture_id = lake_culture(state, settlements, n, wid, &shape, fallback_culture);

        let nb = resolve_culture_language_namebase(state, Some(culture_id));
        let stem = generate_markov_word(nb, &mut lake_rng, None);
        let title_stem = if stem.is_empty() { "Aurelia".to_string() } else { stem };

        let candidate = lake_name_candidate(kind, &title_stem, shape.area_km2, elev, &mut lake_rng);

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
