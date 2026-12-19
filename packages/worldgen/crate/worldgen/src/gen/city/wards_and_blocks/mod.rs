//! Wards and blocks module (arboreal_canopy, build_realized_urban_pad, choose_ward_seed, partition_city_wards_args, partition_city_wards, and related modules).

pub mod arboreal_canopy;
pub mod build_realized_urban_pad;
pub mod choose_ward_seed;
pub mod partition_city_wards_args;
pub mod partition_city_wards;
mod rail_greenway;
pub mod seeds;

pub use arboreal_canopy::append_arboreal_canopy_crowns;
pub use build_realized_urban_pad::build_realized_urban_pad;
pub use choose_ward_seed::{enforce_outer_sprawl_outside_walls, WardPartitionResult};
pub use partition_city_wards::partition_city_wards;
