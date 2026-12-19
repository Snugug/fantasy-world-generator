//! Walls and water module (build_wall_circuit_ring, fort_nodes, generate_walls_and_water_args, generate_walls_and_water, harbor_works, and related modules).

pub mod build_wall_circuit_ring;
pub mod fort_nodes;
pub mod generate_walls_and_water_args;
pub mod generate_walls_and_water;
pub mod harbor_works;
pub mod is_near_road_or_rail_corridor;
pub mod moat_arcs;
pub mod moat_builder;
pub mod push_water_area;
pub mod spring_sanctuary_basin;
pub mod style_waterworks;
pub mod urban_basins;
pub mod urban_canals;
pub mod urban_embankments;
pub mod wall_circuits;
pub mod water_gardens_and_aqueduct;

pub use build_wall_circuit_ring::WallsAndWaterResult;
pub use generate_walls_and_water::generate_walls_and_water;
