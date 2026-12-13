//! Port of packages/generator/src/tectonics.ts (barrel) and its directory.
//!
//! `tectonic-topology-sculpt-free-hill-args.ts` only bundles the parts' arguments for the TS split;
//! Rust passes the context directly, so it has no counterpart.

pub mod add_plate;
pub mod build_regime_plates;
pub mod build_regime_plates_args;
pub mod build_warp_grid;
pub mod extract_tectonic_boundaries;
pub mod finalize_tectonic_volcanoes;
pub mod find_nearest_cell;
pub mod generate_tectonic_topology;
pub mod generate_tectonic_topology_args;
pub mod hs_count;
pub mod pangea_plates;
pub mod plate_counts;
pub mod sculpt_belt_ranges;
pub mod sculpt_free_hill;
pub mod sculpt_free_hill_2;
pub mod sculpt_pangea;
pub mod sculpt_plate_hill;
pub mod sculpt_tectonic_ridge;
pub mod step3;
pub mod strait_block;

pub use build_warp_grid::{is_tectonic_template, tectonic_regime, TectonicRegimeConfig, TECTONIC_TEMPLATES};
pub use finalize_tectonic_volcanoes::finalize_tectonic_volcanoes;
pub use generate_tectonic_topology::generate_tectonic_topology;
