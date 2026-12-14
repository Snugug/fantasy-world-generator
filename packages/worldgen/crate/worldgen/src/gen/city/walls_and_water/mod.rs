//! Port of packages/generator/src/city/walls-and-water.ts (barrel) and the city/walls-and-water/ directory.

pub mod build_wall_circuit_ring;
pub mod fort_nodes;
pub mod generate_walls_and_water_args;
pub mod generate_walls_and_water;
pub mod is_near_road_or_rail_corridor;
pub mod moat_builder;
pub mod push_water_area;
pub mod step3;
pub mod urban_basins;
pub mod urban_canals;
pub mod urban_embankments;

pub use build_wall_circuit_ring::{WallsAndWaterResult, WaterAreaMask};
pub use generate_walls_and_water::generate_walls_and_water;
