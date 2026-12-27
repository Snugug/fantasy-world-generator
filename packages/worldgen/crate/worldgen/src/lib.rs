//! Rust/WASM world generator for fantasy-maps.

pub mod bakeoff_tiles;
pub mod bakeoff_world_gpu;
pub mod core;
pub mod dense;
pub mod gen;
pub mod glyph_atlas;
pub(crate) mod grid_buckets;
pub mod id_map;
pub mod indexed_heap;
pub mod jsb;
pub mod loaded_world;
pub mod macros;
pub mod math;
pub mod memo;
pub mod pipeline;
pub mod polygon_fill;
pub mod snapshot;
pub mod spatial_hit;
pub mod summaries;
pub mod terrain_tile;
pub mod tile_clip;
pub mod tile_lines;
pub mod vector_tile;

/// `x` rounded to `digits` decimal places.
pub(crate) fn round_to(x: f64, digits: u32) -> f64 {
    let m = 10f64.powi(digits as i32);
    (x * m).round() / m
}

/// Active Rayon worker thread count.
pub fn parallel_thread_count() -> usize {
    rayon::current_num_threads()
}
