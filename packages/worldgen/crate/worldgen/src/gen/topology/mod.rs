//! Topology and heightmap generation, plus template thumbnail preview rendering.

mod elevation_meters;
pub mod generate_topology;
pub mod get_blob_power;
pub mod heightmap_generator;
pub mod heightmap_generator_add_one_hill_at_cell;
pub mod heightmap_generator_crooked_strait;
pub mod heightmap_generator_expand_ridge_along_spine;
pub mod heightmap_generator_mask;
pub mod heightmap_generator_stamp_island_cluster;
pub mod inland_sea;
mod landlocked_seas;
pub mod preview;
mod preview_cache;
mod preview_ramp;
pub mod run_template_script;
pub mod script_template;

pub use get_blob_power::is_boundary_open;
pub use preview::render_template_preview_rgba;
