//! Port of packages/generator/src/terrain-ground.ts.
//!
//! The ground the map shows (core terrain-surface: the smooth ground through every cell's
//! elevation and slope).
//!
//! The TS `WeakMap<WorldState, Ground>` becomes `TerrainGround`, which the caller creates once per
//! world (`TerrainGround::new()`) and passes by `&` to every ground query of that world. Its `hint`
//! is shared by all queries (as the TS shares `g.hint`), so ONE `TerrainGround` must serve the whole
//! stage. Interior mutability keeps the queries `&self` and allocation-free once warm.
//! `onForgetGround` callbacks have no equivalent: whoever owns other per-world caches resets them
//! where it calls `forget_ground`.

use crate::core::terrain_surface::compute_cell_elevation_gradients::GroundField;
use crate::core::terrain_surface::ground_candidates_of::{
    compute_ground_field, get_ground_candidates_table, ground_candidates_of, refresh_ground_for_dirty_cells,
    smooth_ground_elevation_with_candidates, GroundCandidates, GroundCandidatesTable,
};
use crate::core::WorldState;
use crate::gen::voronoi_geom::{find_nearest_cell_in, get_cell_spatial_grid, CellSpatialGrid};
use std::cell::Cell;
use std::sync::{Arc, OnceLock};

thread_local! {
    /// Per-thread nearest-cell walk hint (eliminates cross-core cache-line bouncing across Rayon workers).
    static GROUND_HINT: Cell<usize> = const { Cell::new(0) };
}

/// The per-world ground: the field, its candidates table and the index of the cell sites.
pub struct Ground {
    pub field: GroundField,
    pub table: GroundCandidatesTable,
    sites: Arc<CellSpatialGrid>,
}

/// The cache of one world's `Ground` (the TS module-level WeakMap entry), built on first use.
#[derive(Default)]
pub struct TerrainGround {
    ground: OnceLock<Ground>,
}

impl TerrainGround {
    pub fn new() -> Self {
        Self::default()
    }

    /// `getGround(state)`.
    pub fn get(&self, state: &WorldState) -> &Ground {
        self.ground.get_or_init(|| {
            let field = compute_ground_field(state);
            Ground { field, table: get_ground_candidates_table(state), sites: get_cell_spatial_grid(&state.mesh) }
        })
    }

    /// Incrementally refreshes cached gradients and candidate values after cell elevations changed
    /// in `dirty_cells` (no-op if the ground has not been initialized yet).
    pub fn refresh_elevations(&mut self, state: &WorldState, dirty_cells: &[usize]) {
        if let Some(g) = self.ground.get_mut() {
            refresh_ground_for_dirty_cells(state, &mut g.field, &mut g.table, dirty_cells);
        }
    }
}

/// Elevation of the ground at (lon, lat), metres.
pub fn ground_elevation_at(tg: &TerrainGround, state: &WorldState, lon: f64, lat: f64) -> f64 {
    let g = tg.get(state);
    let mesh = &state.mesh;
    let cells = &state.cells;
    let hint = GROUND_HINT.with(|h| h.get());
    let c = find_nearest_cell_in(&g.sites, mesh, lon, lat, hint as f64);
    GROUND_HINT.with(|h| h.set(c));
    let cands = ground_candidates_of(state, &g.field, c as u32, &g.table);
    smooth_ground_elevation_with_candidates(
        cands,
        mesh.cell_lon[c] as f64,
        mesh.cell_lat[c] as f64,
        cells.elevation_meters[c] as f64,
        lon,
        lat,
    )
}

/// The hoisted sampler `groundSampler(state)` returns (identical to `ground_elevation_at`).
pub struct GroundSampler<'a> {
    state: &'a WorldState,
    g: &'a Ground,
    last_cell: usize,
    last_cands: Option<&'a GroundCandidates>,
}

/// Returns a hoisted elevation sampler along a line on `state`.
pub fn ground_sampler<'a>(tg: &'a TerrainGround, state: &'a WorldState) -> GroundSampler<'a> {
    GroundSampler { state, g: tg.get(state), last_cell: usize::MAX, last_cands: None }
}

impl<'a> GroundSampler<'a> {
    pub fn sample(&mut self, lon: f64, lat: f64) -> f64 {
        let state = self.state;
        let g = self.g;
        let mesh = &state.mesh;
        let hint = if self.last_cell != usize::MAX { self.last_cell } else { GROUND_HINT.with(|h| h.get()) };
        let c = find_nearest_cell_in(&g.sites, mesh, lon, lat, hint as f64);
        if c != self.last_cell {
            self.last_cell = c;
            GROUND_HINT.with(|h| h.set(c));
            self.last_cands = Some(ground_candidates_of(state, &g.field, c as u32, &g.table));
        }
        smooth_ground_elevation_with_candidates(
            self.last_cands.unwrap(),
            mesh.cell_lon[c] as f64,
            mesh.cell_lat[c] as f64,
            state.cells.elevation_meters[c] as f64,
            lon,
            lat,
        )
    }
}
