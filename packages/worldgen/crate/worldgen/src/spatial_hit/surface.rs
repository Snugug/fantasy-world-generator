//! Continuous surface elevation sampling (Renka-Shepard smooth ground + waterfall escarpment
//! relief) and landmass/lake/ocean stencil mask reconciliation.

use super::SpatialHitIndex;
use crate::core::terrain_surface::compute_cell_elevation_gradients::GroundField;
use crate::core::terrain_surface::ground_candidates_of::{
    compute_ground_field, get_ground_candidates_table, ground_candidates_of,
    smooth_ground_elevation_with_candidates, GroundCandidatesTable,
};
use crate::core::{Biome, WorldState};
use crate::terrain_tile::escarpment::{
    apply_waterfall_escarpment_elevation, build_world_escarpments, WaterfallEscarpmentRecord,
};

pub struct SurfaceQueryCache {
    ground: GroundField,
    cand_table: GroundCandidatesTable,
    escarpments: Vec<WaterfallEscarpmentRecord>,
}

impl SurfaceQueryCache {
    pub fn build(state: &WorldState) -> Self {
        let ground = compute_ground_field(state);
        let cand_table = get_ground_candidates_table(state);
        let escarpments = build_world_escarpments(
            state,
            &ground,
            &cand_table,
            state.cells.elevation_meters.as_slice(),
        );
        Self { ground, cand_table, escarpments }
    }

    pub fn sample_elevation(&self, state: &WorldState, nearest_cell: usize, lon: f64, lat: f64) -> f64 {
        let mesh = &state.mesh;
        let cells = &state.cells;
        if mesh.cell_count == 0 || nearest_cell >= mesh.cell_count as usize {
            return cells.elevation_meters.get(nearest_cell).copied().unwrap_or(0.0) as f64;
        }
        let cands = ground_candidates_of(state, &self.ground, nearest_cell as u32, &self.cand_table);
        let base_elev = smooth_ground_elevation_with_candidates(
            cands,
            mesh.cell_lon[nearest_cell] as f64,
            mesh.cell_lat[nearest_cell] as f64,
            cells.elevation_meters[nearest_cell] as f64,
            lon,
            lat,
        );
        if self.escarpments.is_empty() {
            return base_elev;
        }
        let refs: Vec<&WaterfallEscarpmentRecord> = self
            .escarpments
            .iter()
            .filter(|e| e.active && lon >= e.min_lon && lon <= e.max_lon && lat >= e.min_lat && lat <= e.max_lat)
            .collect();
        if refs.is_empty() {
            return base_elev;
        }
        apply_waterfall_escarpment_elevation(base_elev, &refs, lon, lat)
    }
}

/// Reconciles `cell_id` strictly with the rendered landmass / lake / ocean polygon masks.
pub fn reconcile_cell_with_surface_masks(
    index: &SpatialHitIndex,
    state: &WorldState,
    cell_id: &mut usize,
    lon: f64,
    lat: f64,
    q_nx: f64,
    q_ny: f64,
) -> Option<Biome> {
    if !index.has_landmass_polygons {
        return None;
    }
    let cells = &state.cells;
    let in_lake = index.is_point_in_lake(lon, lat);
    let in_dry_land = !in_lake && index.is_point_in_landmass(lon, lat);

    if in_dry_land {
        if cells.elevation_meters[*cell_id] < 0.0 || cells.waterbody_id[*cell_id] != -1 {
            if let Some(dry_cid) = index.find_closest_matching_cell(state, q_nx, q_ny, |c| {
                cells.elevation_meters[c] >= 0.0 && cells.waterbody_id[c] == -1
            }) {
                *cell_id = dry_cid;
            }
        }
        return None;
    }
    if in_lake {
        if cells.elevation_meters[*cell_id] < 0.0 || cells.waterbody_id[*cell_id] == -1 {
            if let Some(lake_cid) = index.find_closest_matching_cell(state, q_nx, q_ny, |c| {
                cells.elevation_meters[c] >= 0.0 && cells.waterbody_id[c] != -1
            }) {
                *cell_id = lake_cid;
            } else {
                return Some(Biome::Lake);
            }
        }
        return None;
    }
    if cells.elevation_meters[*cell_id] >= 0.0 {
        if let Some(ocean_cid) = index.find_closest_matching_cell(state, q_nx, q_ny, |c| {
            cells.elevation_meters[c] < 0.0
        }) {
            *cell_id = ocean_cid;
        } else {
            return Some(Biome::Ocean);
        }
    }
    None
}
