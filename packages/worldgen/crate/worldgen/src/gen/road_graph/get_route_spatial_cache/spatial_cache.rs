//! Implements `get_route_spatial_cache` for get route spatial cache.

use super::find_terrain_deflected_land_crossing::{is_dry_land_cell, is_ocean_cell, RouteSpatialCache};
use crate::core::WorldState;
use crate::core::geo::haversine_meters;
use std::cell::RefCell;
use std::sync::{Arc, Mutex, OnceLock};

type Identity = (usize, usize, usize, u64, u64);

static LAST_SPATIAL: Mutex<Option<(Identity, Arc<RouteSpatialCache>)>> = Mutex::new(None);

thread_local! {
    static TLS_SPATIAL: RefCell<Option<(Identity, Arc<RouteSpatialCache>)>> = const { RefCell::new(None) };
}

pub(crate) fn clear_route_spatial_cache_tls() {
    TLS_SPATIAL.with(|cell| *cell.borrow_mut() = None);
}

pub(crate) fn clear_route_spatial_cache_global() {
    *LAST_SPATIAL.lock().unwrap_or_else(|e| e.into_inner()) = None;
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
        state.meta.world_seed as u64,
        state.meta.planet_radius_meters.to_bits(),
    )
}

fn stamp_values_of(state: &WorldState) -> [f64; 7] {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let last = n.saturating_sub(1);
    [
        n as f64,
        mesh.cell_lon.first().map_or(0.0, |&v| v as f64),
        mesh.cell_lat.first().map_or(0.0, |&v| v as f64),
        mesh.cell_lon.get(last).map_or(0.0, |&v| v as f64),
        mesh.cell_lat.get(last).map_or(0.0, |&v| v as f64),
        cells.waterbody_id.first().map_or(-2.0, |&v| v as f64),
        cells.waterbody_id.get(last).map_or(-2.0, |&v| v as f64),
    ]
}

pub fn get_route_spatial_cache(state: &WorldState) -> Arc<RouteSpatialCache> {
    let id = identity(state);
    let stamp_values = stamp_values_of(state);
    if let Some(hit) = TLS_SPATIAL.with(|cell| {
        cell.borrow().as_ref().and_then(|(i, arc)| {
            (*i == id && arc.stamp_values.iter().zip(stamp_values.iter()).all(|(a, b)| same_number(*a, *b)))
                .then(|| arc.clone())
        })
    }) {
        return hit;
    }
    let cached = LAST_SPATIAL.lock().unwrap().as_ref().filter(|(i, _)| *i == id).map(|(_, arc)| arc.clone());
    if let Some(cached) = cached {
        if cached.stamp_values.iter().zip(stamp_values.iter()).all(|(a, b)| same_number(*a, *b)) {
            TLS_SPATIAL.with(|cell| *cell.borrow_mut() = Some((id, cached.clone())));
            return cached;
        }
    }
    let built = Arc::new(build(state, stamp_values));
    *LAST_SPATIAL.lock().unwrap() = Some((id, built.clone()));
    TLS_SPATIAL.with(|cell| *cell.borrow_mut() = Some((id, built.clone())));
    built
}

/// The per-cell and per-half-edge measures taken in one walk over the cells.
struct CellMeasures {
    /// Ocean cells (off the map edge) whose neighbours are all ocean.
    ocean1_ring: Vec<u8>,
    /// Dry cells (off the map edge) whose neighbours are all dry.
    dry1_ring: Vec<u8>,
    is_coastal_land: Vec<u8>,
    peak_class: Vec<u8>,
    cell_visual_elev: Vec<f32>,
    half_edge_dist_meters: Vec<f32>,
}

impl CellMeasures {
    fn of(state: &WorldState) -> Self {
        let mesh = &state.mesh;
        let n = mesh.cell_count as usize;
        let mut measures = Self {
            ocean1_ring: vec![0u8; n],
            dry1_ring: vec![0u8; n],
            is_coastal_land: vec![0u8; n],
            peak_class: vec![0u8; n],
            cell_visual_elev: vec![0f32; n],
            half_edge_dist_meters: vec![0f32; mesh.cell_neighbor_ids.len()],
        };
        for c in 0..n {
            measures.measure_cell(state, c);
        }
        measures
    }

    /// Measures cell `c`: the length of its half-edges, its relief when dry, and whether it and
    /// all its neighbours are ocean, or dry.
    fn measure_cell(&mut self, state: &WorldState, c: usize) {
        let mesh = &state.mesh;
        let nb_ids = &mesh.cell_neighbor_ids;
        let offs = &mesh.cell_neighbor_offsets;
        let lon_c = mesh.cell_lon[c] as f64;
        let lat_c = mesh.cell_lat[c] as f64;
        let s = offs[c] as usize;
        let e = offs[c + 1] as usize;
        for i in s..e {
            let nb = nb_ids[i] as usize;
            self.half_edge_dist_meters[i] =
                haversine_meters(lon_c, lat_c, mesh.cell_lon[nb] as f64, mesh.cell_lat[nb] as f64, state.meta.planet_radius_meters) as f32;
        }

        if is_dry_land_cell(state, c) {
            self.measure_dry_relief(state, c);
        }

        if mesh.cell_boundary_flags[c] != 0 {
            return;
        }
        if is_ocean_cell(state, c) {
            if (s..e).all(|i| is_ocean_cell(state, nb_ids[i] as usize)) {
                self.ocean1_ring[c] = 1;
            }
        } else if is_dry_land_cell(state, c) && (s..e).all(|i| is_dry_land_cell(state, nb_ids[i] as usize)) {
            self.dry1_ring[c] = 1;
        }
    }

    /// For dry cell `c`: whether it is on the coast, its visual elevation, and (from 500 m up)
    /// its class of peak against its neighbours.
    fn measure_dry_relief(&mut self, state: &WorldState, c: usize) {
        let cells = &state.cells;
        let nb_ids = &state.mesh.cell_neighbor_ids;
        let s = state.mesh.cell_neighbor_offsets[c] as usize;
        let e = state.mesh.cell_neighbor_offsets[c + 1] as usize;
        let elev = cells.elevation_meters[c] as f64;
        let mut higher_count = 0u32;
        let mut dry_sum = 0.0f64;
        let mut dry_cnt = 0u32;
        let mut min_dry_nb_elev = f64::INFINITY;
        let mut max_dry_nb_elev = f64::max(0.0, elev);
        for i in s..e {
            let nb = nb_ids[i] as usize;
            if cells.waterbody_id[nb] == 0 {
                self.is_coastal_land[c] = 1;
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
        self.cell_visual_elev[c] = f64::max(elev, elev * 0.82 + max_dry_nb_elev * 0.18) as f32;
        if elev >= 500.0 {
            let mean_nb_elev = if dry_cnt > 0 { dry_sum / dry_cnt as f64 } else { 0.0 };
            let max_drop = elev - if min_dry_nb_elev.is_finite() { min_dry_nb_elev } else { 0.0 };
            self.peak_class[c] = if higher_count == 0 && max_drop >= 65.0 {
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
}

/// The effective elevation of each half-edge between two dry cells: the higher of the two cells'
/// visual elevations, raised toward the dry cells flanking the edge.
fn half_edge_effective_elevations(state: &WorldState, cell_visual_elev: &[f32]) -> Vec<f32> {
    let mesh = &state.mesh;
    let cells = &state.cells;
    let n = mesh.cell_count as usize;
    let nb_ids = &mesh.cell_neighbor_ids;
    let offs = &mesh.cell_neighbor_offsets;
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
            let base_e = f64::max(vis_c, cell_visual_elev[nb] as f64);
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
                let w_elev = f64::max(0.0, cells.elevation_meters[w] as f64);
                if w_elev > max_flank {
                    max_flank = w_elev;
                }
                if w_elev < min_flank {
                    min_flank = w_elev;
                }
            }
            half_edge_eff_elev[i] = f64::max(base_e, base_e * 0.65 + max_flank * 0.25 + min_flank * 0.1) as f32;
        }
    }
    half_edge_eff_elev
}

/// The cells two rings deep in ocean, and two rings deep in dry land: `(deep_ocean, deep_dry)`.
fn deep_cells(state: &WorldState, ocean1_ring: &[u8], dry1_ring: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let n = state.mesh.cell_count as usize;
    let nb_ids = &state.mesh.cell_neighbor_ids;
    let offs = &state.mesh.cell_neighbor_offsets;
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
    (deep_ocean, deep_dry)
}

fn build(state: &WorldState, stamp_values: [f64; 7]) -> RouteSpatialCache {
    let measures = CellMeasures::of(state);
    let half_edge_eff_elev = half_edge_effective_elevations(state, &measures.cell_visual_elev);
    let (deep_ocean, deep_dry) = deep_cells(state, &measures.ocean1_ring, &measures.dry1_ring);
    let mesh = &state.mesh;
    let deg = super::find_terrain_deflected_land_crossing::DEG_TO_RAD;
    let unit_xyz: Vec<[f64; 3]> = (0..mesh.cell_count as usize)
        .map(|c| {
            let lon = mesh.cell_lon[c] as f64 * deg;
            let lat = mesh.cell_lat[c] as f64 * deg;
            let cl = lat.cos();
            [cl * lon.cos(), cl * lon.sin(), lat.sin()]
        })
        .collect();

    let max_half_edge_dist_meters = measures.half_edge_dist_meters.iter().copied().fold(0.0_f32, f32::max);
    RouteSpatialCache {
        stamp_values,
        ocean_crossings: Mutex::default(),
        landmass_index: Mutex::default(),
        ocean_clearance: std::sync::OnceLock::new(),
        deep_ocean,
        deep_dry,
        is_coastal_land: measures.is_coastal_land,
        peak_class: measures.peak_class,
        cell_visual_elev: measures.cell_visual_elev,
        half_edge_dist_meters: measures.half_edge_dist_meters,
        max_half_edge_dist_meters,
        half_edge_eff_elev,
        unit_xyz,
        sea_step: (0..state.mesh.cell_neighbor_ids.len()).map(|_| std::sync::atomic::AtomicI8::new(0)).collect(),
        half_edge_memo: std::array::from_fn(|_| OnceLock::new()),
    }
}
