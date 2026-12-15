//! Rust/WASM terrain field tile rasterizer (`260×260` RGBA32F: `[elev, precip, temp, isLand]`),
//! replacing JS `d3-delaunay`, `KDBush`, and 67,600-pixel per-tile Renka-Shepard evaluation.

pub mod cache;
pub mod escarpment;
pub mod render;
mod river_blend;
mod river_line_mesh;
pub mod river_line_tile;
pub mod river_tile_clip;
pub mod river_triangulate;
mod tri;

pub use cache::TerrainTileCache;
pub use render::build_terrain_field_tile;
pub use river_line_tile::{compile_river_lines_tile_binary, preproject_river_lines, PreprojectedRiverLine};
pub use river_tile_clip::compile_river_water_tile_binary;
pub use river_triangulate::{pre_triangulate_rivers, pre_triangulate_rivers_binary, PreTriPoly};
