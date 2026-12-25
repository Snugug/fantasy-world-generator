//! Selects spaced volcano peaks from tectonic candidate scores and assigns initial names.

use super::build_warp_grid::generate_initial_volcano_name;
use crate::core::{MeshGraph, Prng, Volcano, VolcanoActivity, VolcanoKind, VolcanoTectonicSetting};
use rustc_hash::FxHashSet;

const SETTING_MAP: [VolcanoTectonicSetting; 5] = [
    VolcanoTectonicSetting::SubductionArc,
    VolcanoTectonicSetting::SubductionArc,
    VolcanoTectonicSetting::IslandArc,
    VolcanoTectonicSetting::Rift,
    VolcanoTectonicSetting::Hotspot,
];

/// Whether no neighbour of `c` scores clearly above its own score `sc`.
fn is_score_peak(mesh: &MeshGraph, scores: &[f32], c: usize, sc: f64) -> bool {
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
    is_peak
}

/// The cells a volcano may stand on: inland score peaks, widened to weaker-scoring high ground
/// and then to any high ground while there are fewer than `target_min`.
fn volcano_candidates(mesh: &MeshGraph, h: &[f32], scores: &[f32], target_min: f64) -> Vec<usize> {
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

        if is_score_peak(mesh, scores, c, sc) {
            candidates.push(c);
            in_cand[c] = 1;
        }
    }

    if (candidates.len() as f64) < target_min {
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

    if (candidates.len() as f64) < target_min {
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
    candidates
}

/// Picks up to `target_count` candidates in order, keeping them apart; the spacing relaxes in
/// three passes until enough are chosen.
fn space_out_volcanoes(candidates: &[usize], cell_x: &[f32], cell_y: &[f32], target_count: usize) -> Vec<usize> {
    let mut chosen: Vec<usize> = Vec::new();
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
    chosen
}

/// Rolls the kind of volcano its tectonic setting and crust favour.
fn roll_volcano_kind(rng: &mut Prng, tectonic_setting: VolcanoTectonicSetting, is_oceanic: bool) -> VolcanoKind {
    match tectonic_setting {
        VolcanoTectonicSetting::Rift => {
            if rng.next_unit() < 0.72 {
                VolcanoKind::RiftFissure
            } else {
                VolcanoKind::Caldera
            }
        }
        VolcanoTectonicSetting::Hotspot => {
            if is_oceanic {
                VolcanoKind::Shield
            } else if rng.next_unit() < 0.65 {
                VolcanoKind::Caldera
            } else {
                VolcanoKind::Shield
            }
        }
        VolcanoTectonicSetting::IslandArc => {
            if rng.next_unit() < 0.78 {
                VolcanoKind::Stratovolcano
            } else {
                VolcanoKind::Caldera
            }
        }
        _ => {
            if rng.next_unit() < 0.82 {
                VolcanoKind::Stratovolcano
            } else {
                VolcanoKind::Caldera
            }
        }
    }
}

/// The per-cell fields volcanoes are chosen from: position, height, plate, crust type, and the
/// volcano score and tectonic setting the ranges left.
#[derive(Clone, Copy)]
pub struct VolcanoFields<'p> {
    pub cell_x: &'p [f32],
    pub cell_y: &'p [f32],
    pub h: &'p [f32],
    pub plate_id_arr: &'p [u8],
    pub crust_type_arr: &'p [u8],
    pub scores: &'p [f32],
    pub settings: &'p [u8],
}

pub fn select_volcanoes(
    mesh: &MeshGraph,
    fields: VolcanoFields<'_>,
    target_range: [f64; 2],
    rng: &mut Prng,
) -> Vec<Volcano> {
    let VolcanoFields { cell_x, cell_y, h, plate_id_arr, crust_type_arr, scores, settings } = fields;
    let mut candidates = volcano_candidates(mesh, h, scores, target_range[0]);

    let pull = |c: usize| scores[c] as f64 + h[c] as f64 * 0.006;
    candidates.sort_by(|&a, &b| pull(b).total_cmp(&pull(a)));

    let target_count = rng.int(target_range[0], target_range[1]) as usize;
    let chosen = space_out_volcanoes(&candidates, cell_x, cell_y, target_count);
    let mut used_names: FxHashSet<String> = FxHashSet::default();
    let mut volcanoes: Vec<Volcano> = Vec::new();

    for (i, &c) in chosen.iter().enumerate() {
        let sc = scores[c] as f64;
        let setting_code = settings[c] as usize;
        let tectonic_setting = SETTING_MAP.get(setting_code).copied().unwrap_or(VolcanoTectonicSetting::SubductionArc);
        let is_oceanic = crust_type_arr[c] == 0;

        let kind = roll_volcano_kind(rng, tectonic_setting, is_oceanic);

        let active_prob = if sc > 0.5 {
            0.72
        } else if sc > 0.3 {
            0.5
        } else {
            0.3
        };
        let activity = if rng.next_unit() < active_prob { VolcanoActivity::Active } else { VolcanoActivity::Dormant };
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
            elevation_meters: f64::max(400.0, (h[c] as f64 * 45.0).round()),
            plate_id: plate_id_arr[c] as u32,
        });
    }

    volcanoes
}
