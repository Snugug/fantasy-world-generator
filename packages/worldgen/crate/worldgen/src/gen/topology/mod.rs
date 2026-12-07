//! Port of packages/generator/src/topology.ts (barrel) and its directory.
//!
//! Not ported: `get-preview-cache-entry.ts` and `render-template-preview-rgba.ts` (template preview
//! rendering for the UI). `run-template-script-args.ts` only bundles arguments for the TS split.

pub mod generate_topology;
pub mod get_blob_power;
pub mod heightmap_generator;
pub mod heightmap_generator_add_one_hill_at_cell;
pub mod heightmap_generator_expand_ridge_along_spine;
pub mod heightmap_generator_mask;
pub mod heightmap_generator_stamp_island_cluster;
pub mod inland_sea;
pub mod run_template_script;
pub mod template_script_part1;

pub use generate_topology::generate_topology;
pub use get_blob_power::{get_blob_power, get_line_power, is_boundary_open, BOUNDARY_OPEN_TEMPLATES};
pub use heightmap_generator::HeightmapGenerator;
