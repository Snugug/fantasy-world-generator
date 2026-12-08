//! Port of packages/generator/src/city/style-profiles.ts (barrel) and the style-profiles/ directory.

pub mod building_archetype;
pub mod city_style_profiles_1;
pub mod city_style_profiles_2;
pub mod city_style_profiles_3;

pub use building_archetype::{
    BuildingArchetype, CityStyleProfile, PlazaShape, SubsurfaceFlavor, WallShape, WaterworksFlavor,
};
pub use city_style_profiles_3::city_style_profiles;
