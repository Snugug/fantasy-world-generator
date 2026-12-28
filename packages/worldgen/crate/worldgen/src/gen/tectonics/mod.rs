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
pub mod old_world_plates;
pub mod pangea_plates;
pub mod plate_boundaries;
pub mod plate_counts;
mod regime_plate_layouts;
pub mod sculpt_belt_ranges;
pub mod sculpt_old_world;
pub mod sculpt_pangea;
pub mod sculpt_plate_hill;
pub mod sculpt_shattered;
pub mod sculpt_tectonic_ridge;
pub mod sculpt_volcano;
mod sculpt_volcano_modes;
mod sculpt_volcano_primitives;
mod sculpt_volcano_rift_chain;
mod select_volcanoes;
mod shattered_fjords;
mod shattered_fracture;
pub mod shattered_plates;
pub mod strait_block;
pub mod volcano_plates;

pub use build_warp_grid::is_tectonic_template;
pub use finalize_tectonic_volcanoes::finalize_tectonic_volcanoes;
pub use generate_tectonic_topology::{generate_tectonic_topology, GenerateTectonicTopologyArgs};
