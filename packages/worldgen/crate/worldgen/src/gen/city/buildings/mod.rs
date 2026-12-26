//! City building placement: street-frontage passes, interior block infill,
//! archetype footprint geometry, and station goods-shed placement.

mod block_infill;
mod build_footprint_geometry;
mod buildings_init;
mod generate_city_buildings;
mod placement_passes;
mod street_frontage;
mod try_place_building;

pub use generate_city_buildings::{generate_city_buildings, BuiltSoFar};
