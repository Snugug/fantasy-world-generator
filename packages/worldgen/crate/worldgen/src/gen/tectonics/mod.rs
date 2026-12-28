//! Tectonic plate generation, Wilson-cycle relief sculpting, boundary extraction, and volcanism.

pub mod add_plate;
mod boundary_relief;
pub mod build_regime_plates;
pub mod build_warp_grid;
mod continent_sculpt;
mod continents_plates;
pub mod extract_tectonic_boundaries;
pub mod finalize_tectonic_volcanoes;
pub mod find_nearest_cell;
pub mod free_hill_bfs;
pub mod generate_tectonic_topology;
mod mediterranean_archetypes;
pub mod mediterranean_plan;
pub mod mediterranean_plates;
pub mod old_world_plates;
pub mod pangea_plates;
pub mod plate_boundaries;
pub mod plate_counts;
mod regime_plate_layouts;
pub mod sculpt_belt_ranges;
pub mod sculpt_mediterranean;
pub mod sculpt_mediterranean_islands;
pub mod sculpt_old_world;
pub mod sculpt_pangea;
pub mod sculpt_plate_hill;
pub mod sculpt_tectonic_ridge;
mod select_volcanoes;
pub mod strait_block;

pub use build_warp_grid::is_tectonic_template;
pub use finalize_tectonic_volcanoes::finalize_tectonic_volcanoes;
pub use generate_tectonic_topology::{generate_tectonic_topology, GenerateTectonicTopologyArgs};
