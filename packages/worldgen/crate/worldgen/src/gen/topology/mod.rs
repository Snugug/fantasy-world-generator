//! Topology and heightmap generation, plus template thumbnail preview rendering.

pub mod generate_topology;
pub mod get_blob_power;
pub mod heightmap_generator;
pub mod heightmap_generator_add_one_hill_at_cell;
pub mod heightmap_generator_expand_ridge_along_spine;
pub mod heightmap_generator_mask;
pub mod heightmap_generator_stamp_island_cluster;
pub mod inland_sea;
pub mod preview;
mod preview_ramp;
pub mod run_template_script;
pub mod template_script_part1;

pub use get_blob_power::is_boundary_open;
pub use preview::render_template_preview_rgba;
