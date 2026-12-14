//! Port of packages/generator/src/tectonics/finalize-tectonic-volcanoes.ts.

use super::build_warp_grid::generate_initial_volcano_name;
use crate::core::terrain_surface::volcanic_relief::{
    build_volcano_relief_field_from_parts, evaluate_volcanic_relief_at_canonical,
};
use crate::core::{
    MapFormatId, MapOrientation, MeshGraph, Prng, Volcano, VolcanoActivity, VolcanoKind,
    VolcanoTectonicSetting, WorldCells, WorldMeta, PIN_ELEVATION,
};
use fmg_js::sort::v8_sort_copy;
use fmg_js::{max, round};
use rustc_hash::FxHashSet;

const SETTING_MAP: [VolcanoTectonicSetting; 5] = [
    VolcanoTectonicSetting::SubductionArc,
    VolcanoTectonicSetting::SubductionArc,
    VolcanoTectonicSetting::IslandArc,
    VolcanoTectonicSetting::Rift,
    VolcanoTectonicSetting::Hotspot,
];

#[allow(clippy::too_many_arguments)]
pub fn select_volcanoes(
    mesh: &MeshGraph,
    cell_x: &[f32],
    cell_y: &[f32],
    h: &[f32],
    plate_id_arr: &[u8],
    crust_type_arr: &[u8],
    scores: &[f32],
    settings: &[u8],
    target_range: [f64; 2],
    rng: &mut Prng,
) -> Vec<Volcano> {
    let n = mesh.cell_count as usize;
    let mut candidates: Vec<usize> = Vec::new();
    let mut in_cand = vec![0u8; n];

    for c in 0..n {
        if mesh.cell_boundary_flags[c] == 1 {
            continue;
        }
        let sc = scores[c] as f64;
        if sc < 0.22 {
            continue;
        }
        if (h[c] as f64) < 21.5 {
            continue;
        }

        let mut is_peak = true;
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            let nb = mesh.cell_neighbor_ids[i] as usize;
            if scores[nb] as f64 > sc + 0.04 {
                is_peak = false;
                break;
            }
        }
        if is_peak {
            candidates.push(c);
            in_cand[c] = 1;
        }
    }

    if (candidates.len() as f64) < target_range[0] {
        for c in 0..n {
            if in_cand[c] != 0 || mesh.cell_boundary_flags[c] == 1 {
                continue;
            }
            if h[c] as f64 >= 23.0 && scores[c] as f64 >= 0.08 {
                candidates.push(c);
                in_cand[c] = 1;
            }
        }
    }

    if (candidates.len() as f64) < target_range[0] {
        for c in 0..n {
            if in_cand[c] != 0 || mesh.cell_boundary_flags[c] == 1 {
                continue;
            }
            if h[c] as f64 >= 38.0 {
                candidates.push(c);
                in_cand[c] = 1;
            }
        }
    }

    v8_sort_copy(&mut candidates, |a, b| {
        scores[b] as f64 + h[b] as f64 * 0.006 - (scores[a] as f64 + h[a] as f64 * 0.006)
    });

    let target_count = rng.int(target_range[0], target_range[1]) as usize;
    let mut chosen: Vec<usize> = Vec::new();
    let mut used_names: FxHashSet<String> = FxHashSet::default();
    let mut volcanoes: Vec<Volcano> = Vec::new();

    for min_dist in [0.115, 0.072, 0.042] {
        if chosen.len() >= target_count {
            break;
        }
        let min_dist_sq = min_dist * min_dist;
        let mut i = 0;
        while i < candidates.len() && chosen.len() < target_count {
            let c = candidates[i];
            i += 1;
            if chosen.contains(&c) {
                continue;
            }
            let cx = cell_x[c] as f64;
            let cy = cell_y[c] as f64;
            let too_close = chosen.iter().any(|&o| {
                let dx = cx - cell_x[o] as f64;
                let dy = cy - cell_y[o] as f64;
                dx * dx + dy * dy < min_dist_sq
            });
            if too_close {
                continue;
            }
            chosen.push(c);
        }
    }

    for (i, &c) in chosen.iter().enumerate() {
        let sc = scores[c] as f64;
        let setting_code = settings[c] as usize;
        let tectonic_setting = SETTING_MAP.get(setting_code).copied().unwrap_or(VolcanoTectonicSetting::SubductionArc);
        let is_oceanic = crust_type_arr[c] == 0;

        let kind = match tectonic_setting {
            VolcanoTectonicSetting::Rift => {
                if rng.next() < 0.72 {
                    VolcanoKind::RiftFissure
                } else {
                    VolcanoKind::Caldera
                }
            }
            VolcanoTectonicSetting::Hotspot => {
                if is_oceanic {
                    VolcanoKind::Shield
                } else if rng.next() < 0.65 {
                    VolcanoKind::Caldera
                } else {
                    VolcanoKind::Shield
                }
            }
            VolcanoTectonicSetting::IslandArc => {
                if rng.next() < 0.78 {
                    VolcanoKind::Stratovolcano
                } else {
                    VolcanoKind::Caldera
                }
            }
            _ => {
                if rng.next() < 0.82 {
                    VolcanoKind::Stratovolcano
                } else {
                    VolcanoKind::Caldera
                }
            }
        };

        let active_prob = if sc > 0.5 {
            0.72
        } else if sc > 0.3 {
            0.5
        } else {
            0.3
        };
        let activity = if rng.next() < active_prob { VolcanoActivity::Active } else { VolcanoActivity::Dormant };
        let name = generate_initial_volcano_name(rng, kind, &mut used_names);

        volcanoes.push(Volcano {
            id: i as u32 + 1,
            name,
            cell_id: c as u32,
            lon: mesh.cell_lon[c] as f64,
            lat: mesh.cell_lat[c] as f64,
            kind,
            activity,
            tectonic_setting,
            elevation_meters: max(400.0, round(h[c] as f64 * 45.0)),
            plate_id: plate_id_arr[c] as u32,
        });
    }

    volcanoes
}

/// Finalizes volcano elevations and cleans 1-cell coastal spikes after sea-contour calibration.
pub fn finalize_tectonic_volcanoes(
    meta: &WorldMeta,
    mesh: &MeshGraph,
    cells: &mut WorldCells,
    volcanoes: &mut Vec<Volcano>,
) {
    let n = mesh.cell_count as usize;
    let elev = &mut cells.elevation_meters;
    let pinned = &cells.pinned_mask;

    // 1. Gently eliminate 1-cell-wide isolated coastal land spikes surrounded by >=5 sea cells
    for _ in 0..2 {
        let mut demote: Vec<usize> = Vec::new();
        for c in 0..n {
            if (pinned[c] & PIN_ELEVATION) != 0 {
                continue;
            }
            if (elev[c] as f64) < 0.0 {
                continue;
            }
            let mut land_nb = 0;
            let s = mesh.cell_neighbor_offsets[c] as usize;
            let e = mesh.cell_neighbor_offsets[c + 1] as usize;
            for i in s..e {
                if elev[mesh.cell_neighbor_ids[i] as usize] as f64 >= 0.0 {
                    land_nb += 1;
                }
            }
            if land_nb <= 1 {
                demote.push(c);
            }
        }
        if demote.is_empty() {
            break;
        }
        for c in demote {
            elev[c] = -60.0;
        }
    }

    // 2. Two-ring offshore trench guard
    let mut ring1 = vec![0u8; n];
    for c in 0..n {
        if elev[c] as f64 >= 0.0 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            if elev[mesh.cell_neighbor_ids[i] as usize] as f64 >= 0.0 {
                ring1[c] = 1;
                break;
            }
        }
        if ring1[c] != 0 && (pinned[c] & PIN_ELEVATION) == 0 && (elev[c] as f64) < -160.0 {
            elev[c] = (-160.0 + (elev[c] as f64 + 160.0) * 0.08) as f32;
        }
    }
    for c in 0..n {
        if elev[c] as f64 >= 0.0 || ring1[c] != 0 {
            continue;
        }
        let s = mesh.cell_neighbor_offsets[c] as usize;
        let e = mesh.cell_neighbor_offsets[c + 1] as usize;
        for i in s..e {
            if ring1[mesh.cell_neighbor_ids[i] as usize] != 0 {
                if (pinned[c] & PIN_ELEVATION) == 0 && (elev[c] as f64) < -420.0 {
                    elev[c] = (-420.0 + (elev[c] as f64 + 420.0) * 0.12) as f32;
                }
                break;
            }
        }
    }

    if volcanoes.is_empty() {
        return;
    }

    let mut kept: Vec<Volcano> = Vec::new();
    let mut pre_elev: Vec<f64> = Vec::new();
    for v in volcanoes.iter() {
        let mut cid = v.cell_id as usize;
        if (elev[cid] as f64) < 15.0 {
            let mut best_nb: i64 = -1;
            let mut best_elev = 15.0;
            let s = mesh.cell_neighbor_offsets[cid] as usize;
            let e = mesh.cell_neighbor_offsets[cid + 1] as usize;
            for i in s..e {
                let nb = mesh.cell_neighbor_ids[i] as usize;
                if mesh.cell_boundary_flags[nb] == 1 {
                    continue;
                }
                let el = elev[nb] as f64;
                if el > best_elev {
                    best_elev = el;
                    best_nb = nb as i64;
                }
            }
            if best_nb < 0 {
                continue;
            }
            cid = best_nb as usize;
        }

        if (elev[cid] as f64) < 240.0 {
            elev[cid] = max(elev[cid] as f64, 320.0 + ((v.id as f64 * 137.0) % 480.0)) as f32;
        }

        pre_elev.push(elev[cid] as f64);
        kept.push(Volcano {
            id: kept.len() as u32 + 1,
            cell_id: cid as u32,
            lon: mesh.cell_lon[cid] as f64,
            lat: mesh.cell_lat[cid] as f64,
            elevation_meters: round(elev[cid] as f64),
            plate_id: cells.plate_id[cid] as u32,
            ..v.clone()
        });
    }

    if !kept.is_empty() {
        if let (Some(cu), Some(cv)) = (mesh.canonical_cell_u.as_ref(), mesh.canonical_cell_v.as_ref()) {
            let format_id = meta.params.format_id.unwrap_or(MapFormatId::R16x9);
            let raw_rot = meta
                .params
                .rotation_quarter_turns
                .unwrap_or(if meta.params.orientation == Some(MapOrientation::Portrait) { 1 } else { 0 });
            let rot = raw_rot % 4;
            let field = build_volcano_relief_field_from_parts(
                &kept,
                meta.world_seed,
                meta.params.template,
                format_id,
                rot,
                &meta.bounds,
                Some(cu.as_slice()),
                Some(cv.as_slice()),
            );
            let r = field.aspect_ratio;
            for c in 0..n {
                if (pinned[c] & PIN_ELEVATION) != 0 || (elev[c] as f64) < 0.0 {
                    continue;
                }
                let delta = evaluate_volcanic_relief_at_canonical(&field, cu[c] as f64 * r, cv[c] as f64);
                if delta > 0.0 {
                    elev[c] = (elev[c] as f64 + delta) as f32;
                }
            }
            for i in 0..kept.len() {
                kept[i].elevation_meters = round(pre_elev[i] + field.specs[i].rim_height_meters);
            }
        }
    }
    *volcanoes = kept;
}
