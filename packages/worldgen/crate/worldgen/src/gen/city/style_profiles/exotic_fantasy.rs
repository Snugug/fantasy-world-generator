//! City morphology profiles for amphibious, cyclopean, hive, flora, and clockwork styles, plus profile lookup.

use super::building_archetype::*;
use super::eurasian_and_west_african::EURASIAN_AND_WEST_AFRICAN_PROFILES;
use super::americas_pacific_and_folk_fantasy::AMERICAS_PACIFIC_AND_FOLK_FANTASY_PROFILES;
use crate::core::{ArchitecturalStyle, CityBuildingKind};

/// City morphology profiles for amphibious, cyclopean, hive, flora, and clockwork styles, plus profile lookup.
pub const EXOTIC_FANTASY_PROFILES: &[(ArchitecturalStyle, CityStyleProfile)] = &[
    (
        ArchitecturalStyle::NagaAmphibious,
        CityStyleProfile {
            archetype: BuildingArchetype::LotusCourt,
            building_kind: CityBuildingKind::Dock,
            block_size_m: 74.0,
            arterial_width_m: 9.0,
            secondary_width_m: 5.0,
            alley_width_m: 2.8,
            bldg_min_w: 14.0,
            bldg_max_w: 24.0,
            bldg_min_d: 12.0,
            bldg_max_d: 20.0,
            courtyard_prob: 0.42,
            density_factor: 0.85,
            jitter: 0.22,
            plaza_shape: PlazaShape::Circle,
            wall_shape: WallShape::ConcentricCircle,
            subsurface_flavor: SubsurfaceFlavor::None,
            waterworks_flavor: WaterworksFlavor::Tidal,
            emit_urban_pad: false,
        },
    ),
    (
        ArchitecturalStyle::CyclopeanPrimordial,
        CityStyleProfile {
            archetype: BuildingArchetype::CyclopeanMonolith,
            building_kind: CityBuildingKind::Residential,
            block_size_m: 140.0,
            arterial_width_m: 24.0,
            secondary_width_m: 13.0,
            alley_width_m: 7.0,
            bldg_min_w: 34.0,
            bldg_max_w: 64.0,
            bldg_min_d: 28.0,
            bldg_max_d: 54.0,
            courtyard_prob: 0.4,
            density_factor: 0.88,
            jitter: 0.1,
            plaza_shape: PlazaShape::Octagon,
            wall_shape: WallShape::Octagon,
            subsurface_flavor: SubsurfaceFlavor::None,
            waterworks_flavor: WaterworksFlavor::Aqueduct,
            emit_urban_pad: true,
        },
    ),
    (
        ArchitecturalStyle::InsectoidHive,
        CityStyleProfile {
            archetype: BuildingArchetype::HiveHex,
            building_kind: CityBuildingKind::HiveCell,
            block_size_m: 52.0,
            arterial_width_m: 8.5,
            secondary_width_m: 4.8,
            alley_width_m: 2.6,
            bldg_min_w: 13.0,
            bldg_max_w: 22.0,
            bldg_min_d: 13.0,
            bldg_max_d: 22.0,
            courtyard_prob: 0.24,
            density_factor: 1.05,
            jitter: 0.18,
            plaza_shape: PlazaShape::Circle,
            wall_shape: WallShape::ConcentricCircle,
            subsurface_flavor: SubsurfaceFlavor::Brood,
            waterworks_flavor: WaterworksFlavor::None,
            emit_urban_pad: true,
        },
    ),
    (
        ArchitecturalStyle::LivingFlora,
        CityStyleProfile {
            archetype: BuildingArchetype::FloraPod,
            building_kind: CityBuildingKind::FloraPod,
            block_size_m: 78.0,
            arterial_width_m: 9.0,
            secondary_width_m: 5.0,
            alley_width_m: 2.8,
            bldg_min_w: 15.0,
            bldg_max_w: 26.0,
            bldg_min_d: 10.0,
            bldg_max_d: 18.0,
            courtyard_prob: 0.1,
            density_factor: 0.85,
            jitter: 0.22,
            plaza_shape: PlazaShape::Circle,
            wall_shape: WallShape::Organic,
            subsurface_flavor: SubsurfaceFlavor::None,
            waterworks_flavor: WaterworksFlavor::Sap,
            emit_urban_pad: false,
        },
    ),
    (
        ArchitecturalStyle::ClockworkAutomaton,
        CityStyleProfile {
            archetype: BuildingArchetype::ClockworkGear,
            building_kind: CityBuildingKind::ClockworkModule,
            block_size_m: 64.0,
            arterial_width_m: 11.0,
            secondary_width_m: 6.0,
            alley_width_m: 3.2,
            bldg_min_w: 14.0,
            bldg_max_w: 24.0,
            bldg_min_d: 12.0,
            bldg_max_d: 20.0,
            courtyard_prob: 0.3,
            density_factor: 1.0,
            jitter: 0.0,
            plaza_shape: PlazaShape::Circle,
            wall_shape: WallShape::ConcentricCircle,
            subsurface_flavor: SubsurfaceFlavor::Conduit,
            waterworks_flavor: WaterworksFlavor::Aqueduct,
            emit_urban_pad: true,
        },
    ),
];

/// Returns the city morphology profile for `style`.
pub fn city_style_profiles(style: ArchitecturalStyle) -> &'static CityStyleProfile {
    for table in [EXOTIC_FANTASY_PROFILES, AMERICAS_PACIFIC_AND_FOLK_FANTASY_PROFILES, EURASIAN_AND_WEST_AFRICAN_PROFILES] {
        for (s, p) in table {
            if *s == style {
                return p;
            }
        }
    }
    panic!("no city style profile for {style:?}")
}
