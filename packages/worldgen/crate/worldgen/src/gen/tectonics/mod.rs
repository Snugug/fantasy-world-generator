//! Port of packages/generator/src/tectonics.ts (barrel) and its directory.
//!
//! `tectonic-topology-sculpt-free-hill-args.ts` only bundles the parts' arguments for the TS split;
//! Rust passes the context directly, so it has no counterpart.

pub mod add_plate;
mod boundary_relief;
pub mod build_regime_plates;
pub mod build_regime_plates_args;
pub mod build_warp_grid;
mod continents_plates;
pub mod extract_tectonic_boundaries;
pub mod finalize_tectonic_volcanoes;
mod continent_sculpt;
pub mod find_nearest_cell;
pub mod free_hill_bfs;
pub mod generate_tectonic_topology;
pub mod generate_tectonic_topology_args;
pub mod hs_count;
pub mod pangea_plates;
pub mod plate_counts;
mod regime_plate_layouts;
pub mod sculpt_belt_ranges;
mod select_volcanoes;
pub mod sculpt_free_hill;
pub mod sculpt_pangea;
pub mod sculpt_plate_hill;
pub mod sculpt_tectonic_ridge;
pub mod seed_hotspots;
pub mod plate_boundaries;
pub mod strait_block;

pub use build_warp_grid::is_tectonic_template;
pub use finalize_tectonic_volcanoes::finalize_tectonic_volcanoes;
pub use generate_tectonic_topology::generate_tectonic_topology;
