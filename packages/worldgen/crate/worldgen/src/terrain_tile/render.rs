//! Fast Rust/WASM `260×260` RGBA32F terrain field tile rasterizer (`[elev, precip, temp, isLand]`).
//! The tile is rendered in bands of rows across Rayon threads; `render_pixel` samples each pixel.

use super::cache::{TerrainTileCache, TERRAIN_TILE_INNER, TERRAIN_TILE_SIZE, TERRAIN_TILE_SKIRT};
use super::escarpment::WaterfallEscarpmentRecord;
use super::render_pixel::{ground_inputs, render_pixel, BandWalk};
use crate::core::terrain_surface::ground_candidate_ids::IdBuildScratch;
use crate::core::terrain_surface::volcanic_relief::filter_volcano_specs_for_box;
use crate::core::terrain_surface::volcanic_relief_profiles::VolcanoReliefSpec;
use crate::core::WorldState;
use rayon::prelude::*;
use std::sync::atomic::{AtomicBool, Ordering};

/// Rows per band: the work of one Rayon task.
const BAND_ROWS: usize = 8;
/// `[elev, precip, temp, isLand]` of the deep ocean far off the map.
pub(super) const ABYSS: [f32; 4] = [-2400.0, 400.0, 12.0, 0.0];

#[inline]
fn mercator_lon(nx: f64) -> f64 {
    nx * 360.0 - 180.0
}

#[inline]
fn mercator_lat(ny: f64) -> f64 {
    let n = std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny;
    (0.5 * (n.exp() - (-n).exp())).atan().to_degrees()
}

/// What every band of one tile reads.
pub(super) struct TileFrame<'a> {
    pub(super) state: &'a WorldState,
    pub(super) cache: &'a TerrainTileCache,
    pub(super) lon_of_col: [f64; TERRAIN_TILE_SIZE],
    pub(super) lat_of_row: [f64; TERRAIN_TILE_SIZE],
    /// The map's bounds: min lon, min lat, max lon, max lat.
    pub(super) bounds: [f64; 4],
    /// The tile clamped onto the map: min lon, max lon, min lat, max lat.
    pub(super) query: [f64; 4],
    pub(super) fully_inside: bool,
    pub(super) decay_cutoff: f64,
    pub(super) inv_decay_scale: f64,
    pub(super) land_edge_max_dist: f64,
    pub(super) tri_count: i32,
    pub(super) real_n: usize,
    /// Ground candidates filtered to the tile and kept per cell (z ≥ 6).
    pub(super) use_filtered: bool,
    pub(super) escarpments: Vec<&'a WaterfallEscarpmentRecord>,
    pub(super) volcano_specs: Vec<&'a VolcanoReliefSpec>,
}

/// The longitude of each column and the latitude of each row of tile `z`/`x`/`y` (skirt included).
fn tile_axes(z: u32, x: u32, y: u32) -> ([f64; TERRAIN_TILE_SIZE], [f64; TERRAIN_TILE_SIZE]) {
    let scale = (1u64 << z) as f64;
    let skirt_center = TERRAIN_TILE_SKIRT as f64 - 0.5;
    let mut lon_of_col = [0.0_f64; TERRAIN_TILE_SIZE];
    let mut lat_of_row = [0.0_f64; TERRAIN_TILE_SIZE];
    for (col, lon) in lon_of_col.iter_mut().enumerate() {
        *lon = mercator_lon((x as f64 + (col as f64 - skirt_center) / TERRAIN_TILE_INNER as f64) / scale);
    }
    for (row, lat) in lat_of_row.iter_mut().enumerate() {
        let ny = ((y as f64 + (row as f64 - skirt_center) / TERRAIN_TILE_INNER as f64) / scale).clamp(1e-9, 1.0 - 1e-9);
        *lat = mercator_lat(ny);
    }
    (lon_of_col, lat_of_row)
}

impl<'a> TileFrame<'a> {
    /// The frame of a tile at zoom `z` whose columns and rows lie at `lon_of_col` and `lat_of_row`;
    /// None when the whole tile lies far enough off the map to be abyss.
    fn new(
        state: &'a WorldState,
        cache: &'a TerrainTileCache,
        z: u32,
        lon_of_col: [f64; TERRAIN_TILE_SIZE],
        lat_of_row: [f64; TERRAIN_TILE_SIZE],
    ) -> Option<Self> {
        let b = &state.meta.bounds;
        let (min_lon, min_lat, max_lon, max_lat) = (b.min_lon, b.min_lat, b.max_lon, b.max_lat);
        let (tile_min_lon, tile_max_lon) = (lon_of_col[0], lon_of_col[TERRAIN_TILE_SIZE - 1]);
        let (tile_max_lat, tile_min_lat) = (lat_of_row[0], lat_of_row[TERRAIN_TILE_SIZE - 1]);
        let decay_cutoff = cache.decay_scale * 4.5;
        let tile_dx_out = 0.0_f64.max(min_lon - tile_max_lon).max(tile_min_lon - max_lon);
        let tile_dy_out = 0.0_f64.max(min_lat - tile_max_lat).max(tile_min_lat - max_lat);
        if crate::math::len2(tile_dx_out, tile_dy_out) >= decay_cutoff {
            return None;
        }
        let escarpments = if z >= 7 {
            cache
                .escarpments(state)
                .iter()
                .filter(|e| e.active && e.max_lon >= tile_min_lon && e.min_lon <= tile_max_lon && e.max_lat >= tile_min_lat && e.min_lat <= tile_max_lat)
                .collect()
        } else {
            Vec::new()
        };
        let fully_inside = tile_min_lon >= min_lon && tile_max_lon <= max_lon && tile_min_lat >= min_lat && tile_max_lat <= max_lat;
        let onto = |v: f64, lo: f64, hi: f64| if fully_inside { v } else { v.clamp(lo, hi) };
        let query = [
            onto(tile_min_lon, min_lon, max_lon),
            onto(tile_max_lon, min_lon, max_lon),
            onto(tile_min_lat, min_lat, max_lat),
            onto(tile_max_lat, min_lat, max_lat),
        ];
        let volcano_specs = filter_volcano_specs_for_box(&cache.volcano_relief, query[0], query[1], query[2], query[3]);
        Some(Self {
            state,
            cache,
            lon_of_col,
            lat_of_row,
            bounds: [min_lon, min_lat, max_lon, max_lat],
            query,
            fully_inside,
            decay_cutoff,
            inv_decay_scale: 1.0 / cache.decay_scale,
            land_edge_max_dist: cache.avg_spacing * 0.45,
            tri_count: (cache.delaunay.triangles.len() / 3) as i32,
            real_n: cache.real_cell_count,
            use_filtered: z >= 6,
            escarpments,
            volcano_specs,
        })
    }
}

impl TileFrame<'_> {
    /// Row `row`'s latitude clamped onto the map, where the ground is sampled.
    #[inline]
    pub(super) fn q_lat_of(&self, row: usize) -> f64 {
        let lat = self.lat_of_row[row];
        if self.fully_inside { lat } else { lat.clamp(self.bounds[1], self.bounds[3]) }
    }
}

#[inline]
fn is_cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|c| c.load(Ordering::Relaxed))
}

pub fn build_terrain_field_tile(state: &WorldState, cache: &TerrainTileCache, z: u32, x: u32, y: u32) -> Vec<f32> {
    build_terrain_field_tile_cancellable(state, cache, z, x, y, None).unwrap_or_default()
}

/// Cancellable variant of `build_terrain_field_tile` checking `cancel` before work and between row bands.
pub fn build_terrain_field_tile_cancellable(
    state: &WorldState,
    cache: &TerrainTileCache,
    z: u32,
    x: u32,
    y: u32,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<f32>> {
    if is_cancelled(cancel) {
        return None;
    }
    let mut out = vec![0.0_f32; TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4];
    let (lon_of_col, lat_of_row) = tile_axes(z, x, y);
    let Some(frame) = TileFrame::new(state, cache, z, lon_of_col, lat_of_row) else {
        for px in out.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&ABYSS);
        }
        return Some(out);
    };
    if is_cancelled(cancel) {
        return None;
    }
    prebuild_ground_candidates(&frame);
    if is_cancelled(cancel) {
        return None;
    }
    out.par_chunks_mut(TERRAIN_TILE_SIZE * 4 * BAND_ROWS)
        .enumerate()
        .for_each(|(band_idx, band_out)| {
            if is_cancelled(cancel) {
                return;
            }
            let rows = band_idx * BAND_ROWS..(band_idx * BAND_ROWS + band_out.len() / (TERRAIN_TILE_SIZE * 4));
            let walk = BandWalk::new(&frame, 0, 0, rows.map(|row| frame.q_lat_of(row)));
            render_band(&frame, walk, band_idx, band_out, cancel);
        });
    if is_cancelled(cancel) { None } else { Some(out) }
}

/// Flat single-thread-per-tile cancellable terrain builder (zero nested Rayon work-stealing).
/// Ideal when `TileScheduler` already runs up to N tiles concurrently across the Rayon pool.
pub fn build_terrain_field_tile_flat_cancellable(
    state: &WorldState,
    cache: &TerrainTileCache,
    z: u32,
    x: u32,
    y: u32,
    cancel: Option<&AtomicBool>,
) -> Option<Vec<f32>> {
    if is_cancelled(cancel) {
        return None;
    }
    let mut out = vec![0.0_f32; TERRAIN_TILE_SIZE * TERRAIN_TILE_SIZE * 4];
    let (lon_of_col, lat_of_row) = tile_axes(z, x, y);
    let Some(frame) = TileFrame::new(state, cache, z, lon_of_col, lat_of_row) else {
        for px in out.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&ABYSS);
        }
        return Some(out);
    };
    if is_cancelled(cancel) {
        return None;
    }
    prebuild_ground_candidates_serial(&frame);
    if is_cancelled(cancel) {
        return None;
    }
    for (band_idx, band_out) in out.chunks_mut(TERRAIN_TILE_SIZE * 4 * BAND_ROWS).enumerate() {
        if is_cancelled(cancel) {
            return None;
        }
        let rows = band_idx * BAND_ROWS..(band_idx * BAND_ROWS + band_out.len() / (TERRAIN_TILE_SIZE * 4));
        let walk = BandWalk::new(&frame, 0, 0, rows.map(|row| frame.q_lat_of(row)));
        render_band(&frame, walk, band_idx, band_out, cancel);
    }
    if is_cancelled(cancel) { None } else { Some(out) }
}

fn collect_tile_ground_cells(f: &TileFrame<'_>) -> Vec<usize> {
    let (c, mesh) = (f.cache, &f.state.mesh);
    let margin = c.avg_spacing * 3.0;
    let [min_lon, max_lon, min_lat, max_lat] = f.query;
    let (q_min_lon, q_max_lon) = (min_lon - margin, max_lon + margin);
    let (q_min_lat, q_max_lat) = (min_lat - margin, max_lat + margin);
    let center_lon = (q_min_lon + q_max_lon) * 0.5;
    let center_lat = (q_min_lat + q_max_lat) * 0.5;
    let radius = crate::math::len2((q_max_lon - q_min_lon) * 0.5, (q_max_lat - q_min_lat) * 0.5);

    let mut cells = Vec::new();
    c.grid.for_each_within(f.state, center_lon, center_lat, radius, |cell, _| {
        if cell < f.real_n {
            let (lon, lat) = (mesh.cell_lon[cell] as f64, mesh.cell_lat[cell] as f64);
            if lon >= q_min_lon && lon <= q_max_lon && lat >= q_min_lat && lat <= q_max_lat {
                cells.push(cell);
            }
        }
    });
    cells.sort_unstable();
    cells.dedup_by_key(|c| *c >> 4);
    cells
}

/// Builds ground candidates for real cells in and around the tile using `CellSpatialGrid`
/// (avoiding an O(N) scan over all 32,000 world cells per tile).
fn prebuild_ground_candidates(f: &TileFrame<'_>) {
    let cells = collect_tile_ground_cells(f);
    if cells.is_empty() {
        return;
    }
    let inputs = ground_inputs(f);
    cells.par_chunks(64).for_each(|run| {
        let mut scratch = IdBuildScratch::default();
        for &cell in run {
            let _ = f.cache.cand_ids.of(inputs, cell, &mut scratch);
        }
    });
}

fn prebuild_ground_candidates_serial(f: &TileFrame<'_>) {
    let cells = collect_tile_ground_cells(f);
    if cells.is_empty() {
        return;
    }
    let inputs = ground_inputs(f);
    let mut scratch = IdBuildScratch::default();
    for &cell in &cells {
        let _ = f.cache.cand_ids.of(inputs, cell, &mut scratch);
    }
}

/// Renders band `band_idx` into `band_out`, each row walking on from where the row above started.
fn render_band(f: &TileFrame<'_>, mut walk: BandWalk<'_>, band_idx: usize, band_out: &mut [f32], cancel: Option<&AtomicBool>) {
    let row_start = band_idx * BAND_ROWS;
    let band_row_count = band_out.len() / (TERRAIN_TILE_SIZE * 4);
    let (min_lat, max_lat) = (f.bounds[1], f.bounds[3]);
    for local_row in 0..band_row_count {
        if is_cancelled(cancel) {
            return;
        }
        let lat = f.lat_of_row[row_start + local_row];
        let dy_out = if f.fully_inside { 0.0 } else { 0.0_f64.max(min_lat - lat).max(lat - max_lat) };
        let q_lat = f.q_lat_of(row_start + local_row);
        if local_row > 0 {
            walk.restart_row(f.cache);
        }
        let row_base = local_row * TERRAIN_TILE_SIZE;
        for col in 0..TERRAIN_TILE_SIZE {
            let base = (row_base + col) * 4;
            let (px, walked) = render_pixel(f, &mut walk, f.lon_of_col[col], lat, dy_out, q_lat);
            band_out[base..base + 4].copy_from_slice(&px);
            if walked && col == 0 {
                walk.mark_row_start();
            }
        }
    }
}
