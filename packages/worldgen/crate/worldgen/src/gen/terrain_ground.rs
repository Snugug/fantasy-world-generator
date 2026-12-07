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
    compute_ground_field, get_ground_candidates_table, ground_candidates_of, smooth_ground_elevation_with_candidates,
    GroundCandidates, GroundCandidatesTable,
};
use crate::core::WorldState;
use crate::gen::voronoi_geom::find_nearest_cell;
use std::cell::{Cell, OnceCell, RefCell};

/// The per-world ground: the field, its candidates table, and the nearest-cell walk hint.
pub struct Ground {
    pub field: GroundField,
    pub table: GroundCandidatesTable,
    pub hint: Cell<usize>,
}

/// The cache of one world's `Ground` (the TS module-level WeakMap entry), built on first use.
#[derive(Default)]
pub struct TerrainGround {
    ground: OnceCell<Ground>,
    /// Scratch for `rail_ground::ground_profile_of_piece` (its per-call `h` array).
    pub(crate) profile_scratch: RefCell<Vec<f64>>,
}

impl TerrainGround {
    pub fn new() -> Self {
        Self::default()
    }

    /// `getGround(state)`.
    pub fn get(&self, state: &WorldState) -> &Ground {
        self.ground.get_or_init(|| {
            let field = compute_ground_field(state);
            Ground { field, table: get_ground_candidates_table(state), hint: Cell::new(0) }
        })
    }
}

/// Drops the ground kept for the world: its cells have moved.
pub fn forget_ground(tg: &mut TerrainGround) {
    tg.ground = OnceCell::new();
}

/// Elevation of the ground at (lon, lat), metres.
pub fn ground_elevation_at(tg: &TerrainGround, state: &WorldState, lon: f64, lat: f64) -> f64 {
    let g = tg.get(state);
    let mesh = &state.mesh;
    let cells = &state.cells;
    let c = find_nearest_cell(mesh, lon, lat, g.hint.get() as f64);
    g.hint.set(c);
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
        let c = find_nearest_cell(mesh, lon, lat, g.hint.get() as f64);
        g.hint.set(c);
        if c != self.last_cell {
            self.last_cell = c;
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
