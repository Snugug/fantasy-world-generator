//! City fortifications and waterworks: wall circuits, bastions, gatehouses,
//! moats, river embankments, harbor works, canals, basins, water gardens, and aqueducts.

pub mod build_wall_circuit_ring;
mod city_waterworks;
mod fort_nodes;
mod fortification_state;
mod generate_walls_and_water;
mod harbor_works;
mod moat_arcs;
mod moat_builder;
mod spring_sanctuary_basin;
mod style_waterworks;
mod urban_basins;
mod urban_canals;
mod urban_embankments;
mod wall_circuits;
mod water_gardens_and_aqueduct;

pub use build_wall_circuit_ring::WallsAndWaterResult;
pub use generate_walls_and_water::generate_walls_and_water;
