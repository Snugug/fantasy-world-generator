//! Terrain ground (`Ground`, `TerrainGround`, `ground_elevation_at`, `ground_sampler`) for gen.

use crate::core::terrain_surface::compute_cell_elevation_gradients::GroundField;
use crate::core::terrain_surface::ground_candidates_of::{
    compute_ground_field, get_ground_candidates_table, ground_candidates_of, refresh_ground_for_dirty_cells,
    smooth_ground_elevation_with_candidates, GroundCandidates, GroundCandidatesTable,
};
use crate::core::WorldState;
use std::cell::Cell;
use std::sync::OnceLock;

thread_local! {
    /// Per-thread nearest-cell walk hint (eliminates cross-core cache-line bouncing across Rayon workers).
    static GROUND_HINT: Cell<usize> = const { Cell::new(0) };
}

/// The per-world ground: the field and its candidates table.
pub struct Ground {
    pub field: GroundField,
    pub table: GroundCandidatesTable,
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
            Ground { field, table: get_ground_candidates_table(state) }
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
    let c = mesh.nearest_cell(lon, lat, hint);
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
        let mesh = &self.state.mesh;
        let hint = if self.last_cell != usize::MAX { self.last_cell } else { GROUND_HINT.with(|h| h.get()) };
        let c = mesh.nearest_cell(lon, lat, hint);
        self.sample_at_cell(c, lon, lat)
    }

    /// Evaluates continuous ground elevation when nearest cell `c` is already known, reusing the
    /// cached `GroundCandidates` while consecutive points stay in the same cell.
    #[inline]
    pub fn sample_at_cell(&mut self, c: usize, lon: f64, lat: f64) -> f64 {
        let state = self.state;
        let g = self.g;
        let mesh = &state.mesh;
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

    /// True if continuous ground elevation at `(lon, lat)` in nearest cell `c` exceeds `max_h`.
    /// Fast-paths flat cells whose candidate upper bound is already `<= max_h` without evaluating
    /// the 20-candidate Renka–Shepard blend (bit-identical result).
    #[inline]
    pub fn exceeds_at_cell(&mut self, c: usize, lon: f64, lat: f64, max_h: f64) -> bool {
        let state = self.state;
        let g = self.g;
        if c != self.last_cell {
            self.last_cell = c;
            GROUND_HINT.with(|h| h.set(c));
            self.last_cands = Some(ground_candidates_of(state, &g.field, c as u32, &g.table));
        }
        let cands = self.last_cands.unwrap();
        if (cands.max_elev as f64) <= max_h {
            return false;
        }
        let mesh = &state.mesh;
        smooth_ground_elevation_with_candidates(
            cands,
            mesh.cell_lon[c] as f64,
            mesh.cell_lat[c] as f64,
            state.cells.elevation_meters[c] as f64,
            lon,
            lat,
        ) > max_h
    }
}
