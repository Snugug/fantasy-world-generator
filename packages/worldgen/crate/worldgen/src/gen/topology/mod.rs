//! Topology and heightmap generation, plus template thumbnail preview rendering.

pub mod atoll;
mod atoll_archetypes;
mod atoll_field;
mod atoll_layout;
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
pub mod isthmus;
mod isthmus_field;
mod isthmus_frames;
mod isthmus_layout;
mod landlocked_seas;
pub mod preview;
mod preview_cache;
mod preview_ramp;
mod preview_shade;
pub mod run_template_script;
mod taklamakan;
mod taklamakan_archetypes;
mod taklamakan_field;
mod taklamakan_layout;

pub use get_blob_power::is_boundary_open;
pub use preview::{
    render_template_preview_batch, render_template_preview_rgba, render_template_preview_with_options,
    TemplatePreviewBatchOptions, TemplatePreviewOptions,
};
