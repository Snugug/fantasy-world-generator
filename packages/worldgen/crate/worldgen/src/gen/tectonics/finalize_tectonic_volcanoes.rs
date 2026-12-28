//! Finalizes volcano elevations and cleans 1-cell coastal spikes after sea-contour calibration.

use crate::core::terrain_surface::volcanic_relief::CanonicalCellUv;
use crate::core::terrain_surface::volcanic_relief::{
    build_volcano_relief_field_from_parts, evaluate_volcanic_relief_at_canonical,
};
use crate::core::{MeshGraph, Volcano, WorldCells, WorldMeta, PIN_ELEVATION};
use crate::gen::mesh::{format_id_of, landmass_orientation, sheet_spans, sheet_uv_transform_flags};

/// 1. Gently eliminate 1-cell-wide isolated coastal land spikes surrounded by >=5 sea cells.
fn demote_coastal_spikes(mesh: &MeshGraph, elev: &mut [f32], pinned: &[u16]) {
    let n = mesh.cell_count as usize;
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
}

/// 2. Two-ring offshore trench guard.
fn guard_offshore_trench(mesh: &MeshGraph, elev: &mut [f32], pinned: &[u16]) {
    let n = mesh.cell_count as usize;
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
}

/// The highest inland neighbour (within 1 ring, falling back to 2 rings) of `cid` standing 15 m
/// or more above the sea, excluding already occupied cells.
fn highest_land_neighbor(mesh: &MeshGraph, elev: &[f32], cid: usize, occupied: &[usize]) -> Option<usize> {
    let mut best_nb: Option<(usize, f64)> = None;
    let s = mesh.cell_neighbor_offsets[cid] as usize;
    let e = mesh.cell_neighbor_offsets[cid + 1] as usize;
    for &raw_nb in &mesh.cell_neighbor_ids[s..e] {
        let nb = raw_nb as usize;
        if mesh.cell_boundary_flags[nb] == 1 || occupied.contains(&nb) {
            continue;
        }
        let el = elev[nb] as f64;
        if el > 15.0 && best_nb.is_none_or(|(_, b)| el > b) {
            best_nb = Some((nb, el));
        }
    }
    if let Some((nb, _)) = best_nb {
        return Some(nb);
    }
    for &raw_nb1 in &mesh.cell_neighbor_ids[s..e] {
        let nb1 = raw_nb1 as usize;
        let s2 = mesh.cell_neighbor_offsets[nb1] as usize;
        let e2 = mesh.cell_neighbor_offsets[nb1 + 1] as usize;
        for &raw_nb2 in &mesh.cell_neighbor_ids[s2..e2] {
            let nb2 = raw_nb2 as usize;
            if nb2 == cid || mesh.cell_boundary_flags[nb2] == 1 || occupied.contains(&nb2) {
                continue;
            }
            let el = elev[nb2] as f64;
            if el > 15.0 && best_nb.is_none_or(|(_, b)| el > b) {
                best_nb = Some((nb2, el));
            }
        }
    }
    best_nb.map(|(nb, _)| nb)
}

/// Moves each volcano off the sea onto its highest land neighbour (dropping it when there is
/// none) and lifts low sites; returns the kept volcanoes and each one's ground elevation.
fn reseat_volcanoes(mesh: &MeshGraph, elev: &mut [f32], plate_id: &[u8], volcanoes: &[Volcano]) -> (Vec<Volcano>, Vec<f64>) {
    let mut kept: Vec<Volcano> = Vec::new();
    let mut pre_elev: Vec<f64> = Vec::new();
    let mut occupied: Vec<usize> = Vec::new();
    for v in volcanoes.iter() {
        let mut cid = v.cell_id as usize;
        if (elev[cid] as f64) < 15.0 || occupied.contains(&cid) {
            let Some(nb) = highest_land_neighbor(mesh, elev, cid, &occupied) else {
                continue;
            };
            cid = nb;
        }
        occupied.push(cid);

        if (elev[cid] as f64) < 240.0 {
            elev[cid] = f64::max(elev[cid] as f64, 320.0 + ((v.id as f64 * 137.0) % 480.0)) as f32;
        }

        pre_elev.push(elev[cid] as f64);
        kept.push(Volcano {
            id: kept.len() as u32 + 1,
            cell_id: cid as u32,
            lon: mesh.cell_lon[cid] as f64,
            lat: mesh.cell_lat[cid] as f64,
            elevation_meters: (elev[cid] as f64).round(),
            plate_id: plate_id[cid] as u32,
            ..v.clone()
        });
    }
    (kept, pre_elev)
}

/// Raises the volcanic relief of the kept volcanoes on unpinned land, and sets each volcano's
/// elevation to its ground elevation plus its rim height.
fn raise_volcanic_relief(meta: &WorldMeta, mesh: &MeshGraph, elev: &mut [f32], pinned: &[u16], kept: &mut [Volcano], pre_elev: &[f64]) {
    let n = mesh.cell_count as usize;
    if let (Some(cu), Some(cv)) = (mesh.canonical_cell_u.as_ref(), mesh.canonical_cell_v.as_ref()) {
        let (span_x, span_y) = sheet_spans(format_id_of(meta), landmass_orientation(meta));
        let aspect_ratio = span_x / span_y;
        let rot = sheet_uv_transform_flags(meta);
        let field = build_volcano_relief_field_from_parts(
            kept, meta.world_seed, meta.params.template, aspect_ratio, rot, &meta.bounds,
            CanonicalCellUv { u: Some(cu.as_slice()), v: Some(cv.as_slice()) },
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
            kept[i].elevation_meters = (pre_elev[i] + field.specs[i].rim_height_meters).round();
        }
    }
}

/// Finalizes volcano elevations and cleans 1-cell coastal spikes after sea-contour calibration.
pub fn finalize_tectonic_volcanoes(
    meta: &WorldMeta,
    mesh: &MeshGraph,
    cells: &mut WorldCells,
    volcanoes: &mut Vec<Volcano>,
) {
    let elev = &mut cells.elevation_meters;
    let pinned = &cells.pinned_mask;
    demote_coastal_spikes(mesh, elev, pinned);
    guard_offshore_trench(mesh, elev, pinned);

    if volcanoes.is_empty() {
        return;
    }

    let (mut kept, pre_elev) = reseat_volcanoes(mesh, elev, &cells.plate_id, volcanoes);

    if !kept.is_empty() {
        raise_volcanic_relief(meta, mesh, elev, pinned, &mut kept, &pre_elev);
    }
    *volcanoes = kept;
}
