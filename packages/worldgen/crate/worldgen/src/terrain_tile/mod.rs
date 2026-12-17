//! Tile rasterization: the terrain field (`260×260` RGBA32F: `[elev, precip, temp, isLand]`),
//! interpolated per pixel across a triangulation of the cells and ghost points around the map, plus
//! the river water, gravel bar and river line layers.

pub mod cache;
pub mod escarpment;
pub mod render;
mod render_pixel;
mod river_blend;
mod river_fill_worker;
pub mod river_line_tile;
pub mod river_tile_clip;
pub mod river_triangulate;
mod tri;

pub use cache::TerrainTileCache;
pub use render::build_terrain_field_tile;
pub use river_line_tile::{compile_river_lines_tile_binary, preproject_river_lines, PreprojectedRiverLine};
pub use river_tile_clip::compile_river_water_tile_binary;
pub use river_triangulate::{
    pre_triangulate_rivers, pre_triangulate_rivers_into, river_fill_worker_bytes, PreTriPoly, RiverFillWorkers, RIVER_FILL_WORKER_BUFFERS,
};
