//! Port of packages/generator/src/city/buildings.ts (barrel) and the city/buildings/ directory.

pub mod build_footprint_geometry;
pub mod buildings_init;
pub mod generate_city_buildings_args;
pub mod generate_city_buildings;
pub mod shed;
pub mod try_place_building;

pub use generate_city_buildings::generate_city_buildings;
