//! Port of packages/generator/src/road-graph/get-route-spatial-cache/get-route-spatial-cache.ts.
//!
//! The TS keeps one cache per `WorldState` object (a WeakMap plus the last state asked about),
//! validated by a stamp of the mesh's first/last cell and waterbody ids. Here the state's identity is
//! the address of its `cellLon` / `waterbodyId` / `elevationMeters` buffers, with the same stamp check;
//! the cache lives in a thread-local slot.

use super::find_terrain_deflected_land_crossing::{is_dry_land_cell, is_ocean_cell, RouteSpatialCache};
use crate::core::WorldState;
use crate::gen::det_geo::haversine_meters;
use std::cell::RefCell;
use std::rc::Rc;

type Identity = (usize, usize, usize);

thread_local! {
    static LAST_SPATIAL: RefCell<Option<(Identity, Rc<RouteSpatialCache>)>> = const { RefCell::new(None) };
}

/// Object.is for two numbers.
fn same_number(a: f64, b: f64) -> bool {
    if a == b {
        a != 0.0 || (1.0 / a) == (1.0 / b)
    } else {
        a.is_nan() && b.is_nan()
    }
}

fn identity(state: &WorldState) -> Identity {
    (
        state.mesh.cell_lon.as_ptr() as usize,
        state.cells.waterbody_id.as_ptr() as usize,
        state.cells.elevation_meters.as_ptr() as usize,
    )
}

fn stamp_values_of(state: &WorldState) -> [f64; 7] {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let last = n.saturating_sub(1);
    [
        n as f64,
        mesh.cell_lon.get(0).map_or(0.0, |&v| v as f64),
        mesh.cell_lat.get(0).map_or(0.0, |&v| v as f64),
        mesh.cell_lon.get(last).map_or(0.0, |&v| v as f64),
        mesh.cell_lat.get(last).map_or(0.0, |&v| v as f64),
        cells.waterbody_id.get(0).map_or(-2.0, |&v| v as f64),
        cells.waterbody_id.get(last).map_or(-2.0, |&v| v as f64),
    ]
}

pub fn get_route_spatial_cache(state: &WorldState) -> Rc<RouteSpatialCache> {
    let id = identity(state);
    let cached = LAST_SPATIAL.with(|c| c.borrow().as_ref().filter(|(i, _)| *i == id).map(|(_, rc)| rc.clone()));
    let stamp_values = stamp_values_of(state);
    if let Some(cached) = cached {
        if cached.stamp_values.iter().zip(stamp_values.iter()).all(|(a, b)| same_number(*a, *b)) {
            return cached;
        }
    }
    let built = Rc::new(build(state, stamp_values));
    LAST_SPATIAL.with(|c| *c.borrow_mut() = Some((id, built.clone())));
    built
}

fn build(state: &WorldState, stamp_values: [f64; 7]) -> RouteSpatialCache {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let meta = &state.meta;
    let n = mesh.cell_count as usize;
    let nb_ids = &mesh.cell_neighbor_ids;
    let offs = &mesh.cell_neighbor_offsets;

    let mut ocean1_ring = vec![0u8; n];
    let mut dry1_ring = vec![0u8; n];
    let mut is_coastal_land = vec![0u8; n];
    let mut peak_class = vec![0u8; n];
    let mut cell_visual_elev = vec![0f32; n];
    let mut half_edge_dist_meters = vec![0f32; nb_ids.len()];
    for c in 0..n {
        let lon_c = mesh.cell_lon[c] as f64;
        let lat_c = mesh.cell_lat[c] as f64;
        let s = offs[c] as usize;
        let e = offs[c + 1] as usize;
        for i in s..e {
            let nb = nb_ids[i] as usize;
            half_edge_dist_meters[i] =
                haversine_meters(lon_c, lat_c, mesh.cell_lon[nb] as f64, mesh.cell_lat[nb] as f64, meta.planet_radius_meters) as f32;
        }

        if is_dry_land_cell(state, c) {
            let elev = cells.elevation_meters[c] as f64;
            let mut higher_count = 0u32;
            let mut dry_sum = 0.0f64;
            let mut dry_cnt = 0u32;
            let mut min_dry_nb_elev = f64::INFINITY;
            let mut max_dry_nb_elev = fmg_js::max(0.0, elev);
            for i in s..e {
                let nb = nb_ids[i] as usize;
                if cells.waterbody_id[nb] == 0 {
                    is_coastal_land[c] = 1;
                }
                let nb_elev = cells.elevation_meters[nb] as f64;
                if nb_elev > elev {
                    higher_count += 1;
                }
                if is_dry_land_cell(state, nb) {
                    dry_sum += nb_elev;
                    dry_cnt += 1;
                    if nb_elev < min_dry_nb_elev {
                        min_dry_nb_elev = nb_elev;
                    }
                    if nb_elev > max_dry_nb_elev {
                        max_dry_nb_elev = nb_elev;
                    }
                }
            }
            cell_visual_elev[c] = fmg_js::max(elev, elev * 0.82 + max_dry_nb_elev * 0.18) as f32;
            if elev >= 500.0 {
                let mean_nb_elev = if dry_cnt > 0 { dry_sum / dry_cnt as f64 } else { 0.0 };
                let max_drop = elev - if min_dry_nb_elev.is_finite() { min_dry_nb_elev } else { 0.0 };
                peak_class[c] = if higher_count == 0 && max_drop >= 65.0 {
                    4
                } else if higher_count == 1 && (elev > mean_nb_elev + 55.0 || max_drop >= 110.0) {
                    3
                } else if higher_count >= 2 && elev <= mean_nb_elev + 25.0 {
                    1
                } else {
                    2
                };
            }
        }

        if mesh.cell_boundary_flags[c] != 0 {
            continue;
        }
        if is_ocean_cell(state, c) {
            if (s..e).all(|i| is_ocean_cell(state, nb_ids[i] as usize)) {
                ocean1_ring[c] = 1;
            }
        } else if is_dry_land_cell(state, c) && (s..e).all(|i| is_dry_land_cell(state, nb_ids[i] as usize)) {
            dry1_ring[c] = 1;
        }
    }

    let mut half_edge_eff_elev = vec![0f32; nb_ids.len()];
    for c in 0..n {
        if !is_dry_land_cell(state, c) {
            continue;
        }
        let vis_c = cell_visual_elev[c] as f64;
        let s = offs[c] as usize;
        let e = offs[c + 1] as usize;
        for i in s..e {
            let nb = nb_ids[i] as usize;
            if !is_dry_land_cell(state, nb) {
                continue;
            }
            let base_e = fmg_js::max(vis_c, cell_visual_elev[nb] as f64);
            let mut max_flank = base_e;
            let mut min_flank = base_e;
            let s_nb = offs[nb] as usize;
            let e_nb = offs[nb + 1] as usize;
            for a in s..e {
                let w = nb_ids[a] as usize;
                if w == nb || !is_dry_land_cell(state, w) {
                    continue;
                }
                let common = (s_nb..e_nb).any(|b| nb_ids[b] as usize == w);
                if !common {
                    continue;
                }
                let w_elev = fmg_js::max(0.0, cells.elevation_meters[w] as f64);
                if w_elev > max_flank {
                    max_flank = w_elev;
                }
                if w_elev < min_flank {
                    min_flank = w_elev;
                }
            }
            half_edge_eff_elev[i] = fmg_js::max(base_e, base_e * 0.65 + max_flank * 0.25 + min_flank * 0.1) as f32;
        }
    }

    let mut deep_ocean = vec![0u8; n];
    let mut deep_dry = vec![0u8; n];
    for c in 0..n {
        let s = offs[c] as usize;
        let e = offs[c + 1] as usize;
        if ocean1_ring[c] == 1 {
            if (s..e).all(|i| ocean1_ring[nb_ids[i] as usize] == 1) {
                deep_ocean[c] = 1;
            }
        } else if dry1_ring[c] == 1 && (s..e).all(|i| dry1_ring[nb_ids[i] as usize] == 1) {
            deep_dry[c] = 1;
        }
    }

    RouteSpatialCache {
        stamp_values,
        ocean_crossings: RefCell::default(),
        deep_ocean,
        deep_dry,
        is_coastal_land,
        peak_class,
        cell_visual_elev,
        half_edge_dist_meters,
        half_edge_eff_elev,
        sea_step: (0..nb_ids.len()).map(|_| std::cell::Cell::new(0)).collect(),
    }
}
