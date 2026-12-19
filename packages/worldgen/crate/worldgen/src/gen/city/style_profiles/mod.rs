//! Port of packages/generator/src/city/style-profiles.ts (barrel) and the style-profiles/ directory.

pub mod building_archetype;
pub mod eurasian_and_west_african;
pub mod americas_pacific_and_folk_fantasy;
pub mod exotic_fantasy;

pub use building_archetype::{
    BuildingArchetype, CityStyleProfile, PlazaShape, SubsurfaceFlavor, WallShape, WaterworksFlavor,
};
pub use exotic_fantasy::city_style_profiles;
