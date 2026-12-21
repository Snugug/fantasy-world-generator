//! Upload-once chunked world geometry (`WorldGpuScene`) shared identically by Contender A
//! (Rust WebGPU GPU-First) and Contender D (Rust WebGL2 GPU-First).
//!
//! Partitions all 6 world polygon layers (`map_ocean`, `landmass`, `lakes`, `polities`,
//! `river_water`, `river_bars`) and all 6 world line layers (`coastlines`, `borders`, `map_frame`,
//! `rivers`, `routes`, `rails`) into a 16×16 world chunk grid with chunk-local relative-to-center
//! (RTC) `f32` coordinates (`(nx - origin_nx) * WORLD_CHUNK_SCALE`) so `f32` remains sub-pixel
//! accurate up to `z = 20` with zero per-tile CPU clipping.

use super::line_lod::{build_overview_line_layers, OverviewLineLayers};
use super::world_scene_lines::{build_macro_line_layer, build_river_line_layer, build_static_line_layers};
use super::world_scene_polys::{build_river_poly_layers, build_static_poly_layers};
use super::world_scene_waterfalls::build_waterfall_line_layer;
use crate::bakeoff_tiles::SliceTileCache;
use crate::core::geo::lon_lat_to_mercator_normalized;
use crate::loaded_world::LoadedWorld;

/// World chunk grid resolution (`8×8 = 64` chunks: 4× fewer overview draw calls than 16×16 while
/// maintaining sub-pixel RTC `f32` precision through `z = 20`).
pub const WORLD_CHUNK_DIM: usize = 8;
pub const WORLD_CHUNK_COUNT: usize = WORLD_CHUNK_DIM * WORLD_CHUNK_DIM;
/// RTC coordinate scale (`(nx - origin_nx) * 65536.0`).
pub const WORLD_CHUNK_SCALE: f64 = 65536.0;

/// Grid coordinate `(cx, cy) ∈ [0..16)²` of a world chunk.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ChunkKey {
    pub cx: u8,
    pub cy: u8,
}

/// Per-chunk RTC origin (`f64` for exact CPU camera subtraction) and tight world Mercator AABB.
#[derive(Clone, Copy, Debug)]
pub struct WorldChunkMeta {
    pub key: ChunkKey,
    pub origin_nx: f64,
    pub origin_ny: f64,
    pub chunk_scale: f32,
    pub min_nx: f32,
    pub min_ny: f32,
    pub max_nx: f32,
    pub max_ny: f32,
}

impl WorldChunkMeta {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.min_nx > self.max_nx || self.min_ny > self.max_ny
    }

    #[inline]
    pub fn intersects(&self, min_nx: f64, min_ny: f64, max_nx: f64, max_ny: f64) -> bool {
        !self.is_empty()
            && f64::from(self.max_nx) >= min_nx
            && f64::from(self.min_nx) <= max_nx
            && f64::from(self.max_ny) >= min_ny
            && f64::from(self.min_ny) <= max_ny
    }
}

/// Contiguous draw range belonging to one chunk inside a flat layer buffer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChunkDrawRange {
    pub chunk_index: u32,
    /// First triangle index (for `ChunkedPolyLayer`) or first segment index (for `ChunkedLineLayer`).
    pub first: u32,
    /// Number of indices (for `ChunkedPolyLayer`) or number of segments (for `ChunkedLineLayer`).
    pub count: u32,
}

/// Flat contiguous polygon buffer (`24 B/vert = [rx, ry, fid, cat, sa, sb]`) with per-chunk ranges.
#[derive(Clone, Debug, Default)]
pub struct ChunkedPolyLayer {
    pub vertices: Vec<f32>,
    pub indices: Vec<u32>,
    pub ranges: Vec<ChunkDrawRange>,
}

/// Flat contiguous line segment buffer (`64 B/seg = 16 f32`, chunk-local RTC) with per-chunk ranges.
///
/// Distance fields `dist0`/`dist1` are scaled by `WORLD_CHUNK_SCALE` (same units as `rx`/`ry`).
#[derive(Clone, Debug, Default)]
pub struct ChunkedLineLayer {
    pub segments: Vec<f32>,
    pub ranges: Vec<ChunkDrawRange>,
}

/// Complete upload-once static & macro world vector scene partitioned into a 16×16 RTC chunk grid.
#[derive(Clone, Debug)]
pub struct WorldGpuScene {
    pub world_merc_bounds: [f64; 4],
    pub chunk_dim: u32,
    pub chunk_scale: f32,
    pub chunks: Vec<WorldChunkMeta>,
    // Polygons (6)
    pub map_ocean: ChunkedPolyLayer,
    pub landmass: ChunkedPolyLayer,
    pub lakes: ChunkedPolyLayer,
    pub polities: ChunkedPolyLayer,
    pub river_water: ChunkedPolyLayer,
    pub river_bars: ChunkedPolyLayer,
    // Lines (7)
    pub coastlines: ChunkedLineLayer,
    pub borders: ChunkedLineLayer,
    pub map_frame: ChunkedLineLayer,
    pub rivers: ChunkedLineLayer,
    pub waterfalls: ChunkedLineLayer,
    pub routes: ChunkedLineLayer,
    pub rails: ChunkedLineLayer,
    /// Simplified overview line LOD (`z < 5.5`, `routes` `z < 4.1`) eliminating micro-segment overdraw.
    pub overview: OverviewLineLayers,
}

pub(super) struct WorldChunkGrid {
    min_nx: f64,
    min_ny: f64,
    inv_dx: f64,
    inv_dy: f64,
    chunks: Vec<WorldChunkMeta>,
}

impl WorldChunkGrid {
    pub(super) fn new(world_bounds: [f64; 4]) -> Self {
        let [min_nx, min_ny, max_nx, max_ny] = world_bounds;
        let span_x = (max_nx - min_nx).max(1e-6);
        let span_y = (max_ny - min_ny).max(1e-6);
        let cell_w = span_x / WORLD_CHUNK_DIM as f64;
        let cell_h = span_y / WORLD_CHUNK_DIM as f64;
        let mut chunks = Vec::with_capacity(WORLD_CHUNK_COUNT);
        for cy in 0..WORLD_CHUNK_DIM {
            for cx in 0..WORLD_CHUNK_DIM {
                chunks.push(WorldChunkMeta {
                    key: ChunkKey { cx: cx as u8, cy: cy as u8 },
                    origin_nx: min_nx + (cx as f64 + 0.5) * cell_w,
                    origin_ny: min_ny + (cy as f64 + 0.5) * cell_h,
                    chunk_scale: WORLD_CHUNK_SCALE as f32,
                    min_nx: f32::INFINITY,
                    min_ny: f32::INFINITY,
                    max_nx: f32::NEG_INFINITY,
                    max_ny: f32::NEG_INFINITY,
                });
            }
        }
        Self {
            min_nx,
            min_ny,
            inv_dx: WORLD_CHUNK_DIM as f64 / span_x,
            inv_dy: WORLD_CHUNK_DIM as f64 / span_y,
            chunks,
        }
    }

    #[inline]
    pub(super) fn chunk_of(&self, nx: f64, ny: f64) -> usize {
        let cx = (((nx - self.min_nx) * self.inv_dx).floor() as isize).clamp(0, (WORLD_CHUNK_DIM - 1) as isize) as usize;
        let cy = (((ny - self.min_ny) * self.inv_dy).floor() as isize).clamp(0, (WORLD_CHUNK_DIM - 1) as isize) as usize;
        cy * WORLD_CHUNK_DIM + cx
    }

    #[inline]
    pub(super) fn chunk_origin(&self, ci: usize) -> [f64; 2] {
        let c = &self.chunks[ci];
        [c.origin_nx, c.origin_ny]
    }

    #[inline]
    pub(super) fn expand_chunk_bounds(&mut self, ci: usize, x0: f64, y0: f64, x1: f64, y1: f64) {
        let c = &mut self.chunks[ci];
        c.min_nx = c.min_nx.min(x0 as f32);
        c.min_ny = c.min_ny.min(y0 as f32);
        c.max_nx = c.max_nx.max(x1 as f32);
        c.max_ny = c.max_ny.max(y1 as f32);
    }
}

impl WorldGpuScene {
    /// Builds the upload-once 16×16 RTC chunked world scene from `world` and `slice_cache`.
    pub fn build(world: &LoadedWorld, slice_cache: &SliceTileCache) -> Self {
        let sc = world.static_vector_tile_cache().expect("static_vector_tile_cache initialized");
        let pre_tri_rivers = world.pre_tri_rivers().expect("pre_tri_rivers initialized");
        let pre_river_lines = world.pre_river_lines().expect("pre_river_lines initialized");
        let b = &world.state.meta.bounds;
        let [min_nx, min_ny] = lon_lat_to_mercator_normalized(b.min_lon, b.max_lat);
        let [max_nx, max_ny] = lon_lat_to_mercator_normalized(b.max_lon, b.min_lat);
        let world_merc_bounds = [min_nx, min_ny, max_nx, max_ny];

        let mut grid = WorldChunkGrid::new(world_merc_bounds);
        let (map_ocean, landmass, lakes, polities) = build_static_poly_layers(&mut grid, sc, world_merc_bounds);
        let (river_water, river_bars) = build_river_poly_layers(&mut grid, pre_tri_rivers);
        let (coastlines, borders, map_frame) = build_static_line_layers(&mut grid, sc);
        let rivers = build_river_line_layer(&mut grid, pre_river_lines);
        let waterfalls = build_waterfall_line_layer(&mut grid, &world.state);
        let routes = build_macro_line_layer(&mut grid, &slice_cache.routes);
        let rails = build_macro_line_layer(&mut grid, &slice_cache.rails);
        let overview = build_overview_line_layers(&mut grid, sc, pre_river_lines, &slice_cache.routes, &slice_cache.rails);

        Self {
            world_merc_bounds,
            chunk_dim: WORLD_CHUNK_DIM as u32,
            chunk_scale: WORLD_CHUNK_SCALE as f32,
            chunks: grid.chunks,
            map_ocean,
            landmass,
            lakes,
            polities,
            river_water,
            river_bars,
            coastlines,
            borders,
            map_frame,
            rivers,
            waterfalls,
            routes,
            rails,
            overview,
        }
    }

    /// Returns chunk indices whose tight Mercator AABB intersects the camera frustum.
    pub fn visible_chunks(&self, min_nx: f64, min_ny: f64, max_nx: f64, max_ny: f64) -> Vec<u32> {
        self.chunks
            .iter()
            .enumerate()
            .filter_map(|(i, c)| c.intersects(min_nx, min_ny, max_nx, max_ny).then_some(i as u32))
            .collect()
    }
}
