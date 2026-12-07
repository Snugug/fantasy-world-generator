//! Port of packages/generator/src/architectural-styles/architectural-style-specs-7.ts.
//!
//! The table literals are generated from the evaluated TS objects (every `ward` bias written out,
//! defaults included), in the TS order.

#![allow(clippy::approx_constant)]

use super::ward::*;
use crate::core::{
    ArchitecturalStyle, Biome, InstitutionDistribution, InstitutionKind, InstitutionScale, SettlementScaleBand,
    UrbanDensity, WallMaterial, WardLandUse, WealthStratum,
};

pub static ARCHITECTURAL_STYLE_SPECS_7: &[ArchitecturalStyleSpec] = &[
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::Mississippian,
        category: StyleCategory::Historical,
        display_name: "Mississippian",
        street_pattern: StreetNetworkPattern::CardinalWardGrid,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::SetbackTerraces,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 1.3,
            has_subterranean_layer: false,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::ExtendedClan,
        wall_material: WallMaterial::Palisade,
        inequality_modifier: 0.05,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::TemperateDeciduousForest, Biome::Wetland, Biome::TemperateGrassland],
            elevation_preference: ElevationPreference::Lowland,
            coastal_affinity: 0.25,
            river_affinity: 0.95,
            forest_affinity: 0.55,
        },
        wards: &[
            ward(WardLandUse::Residential, "Riparian Pole-Thatch Hamlet", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(0.6, 0.0, 0.0, 0.75, 0.0, 0.0)),
            ward(WardLandUse::Agrarian, "Alluvial Maize & Squash Ridges", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Poor, biases(-0.75, 0.0, 0.0, 0.85, 0.0, 0.0)),
            ward(WardLandUse::Sacred, "Platform-Mound & Grand Plaza", SettlementScaleBand::Town, UrbanDensity::Sparse, WealthStratum::Elite, biases(0.95, 1.0, 0.0, 0.0, 0.6, 0.0)),
            ward(WardLandUse::Commercial, "Chunkey Yard & Shell-Bead Mart", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.5, 0.85, 0.0, 0.0, 0.0, 0.8)),
            ward(WardLandUse::Military, "Bastioned Palisade Belt", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Modest, biases(0.2, 0.0, 0.95, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Artisanal, "Flint-Knapper & Copper Quarter", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Modest, biases(-0.2, 0.0, 0.5, 0.4, 0.0, 0.0)),
            ward(WardLandUse::Academic, "Woodhenge Solar Precinct", SettlementScaleBand::Metropolis, UrbanDensity::Sparse, WealthStratum::Elite, biases(0.4, 0.5, 0.0, 0.0, 0.4, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Harbor, SettlementScaleBand::Village, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Arena, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Warehouse, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Parliament, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Compound, None),
        ],
        citations: &[
            "Pauketat, T.R. (2004) Ancient Cahokia and the Mississippians",
            "Birch, J. (2012) Coalescent Communities: Settlement Aggregation in Iroquoian and Mississippian Worlds",
            "Dalan, R.A. et al. (2003) Envisioning Cahokia: A Landscape Perspective",
        ],
    },
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::Puebloan,
        category: StyleCategory::Historical,
        display_name: "Ancestral Puebloan",
        street_pattern: StreetNetworkPattern::TerracedContour,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::SetbackTerraces,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 0.85,
            has_subterranean_layer: true,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::ExtendedClan,
        wall_material: WallMaterial::RoomblockPerimeter,
        inequality_modifier: -0.14,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::Desert, Biome::TemperateGrassland, Biome::MediterraneanScrub],
            elevation_preference: ElevationPreference::Highland,
            coastal_affinity: 0.05,
            river_affinity: 0.65,
            forest_affinity: 0.1,
        },
        wards: &[
            ward(WardLandUse::Residential, "Unit-Pueblo Canyon Cluster", SettlementScaleBand::Village, UrbanDensity::Moderate, WealthStratum::Modest, biases(0.7, 0.0, 0.0, 0.0, 0.5, 0.0)),
            ward(WardLandUse::Agrarian, "Check-Dam Arroyo Gardens", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(-0.7, 0.0, 0.0, 0.85, 0.0, 0.0)),
            ward(WardLandUse::Sacred, "Great Kiva Plaza Core", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.9, 1.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Commercial, "Turquoise & Macaw Road Court", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.4, 0.75, 0.0, 0.0, 0.0, 0.9)),
            ward(WardLandUse::Civic, "Terraced Great-House Roomblock", SettlementScaleBand::City, UrbanDensity::Dense, WealthStratum::Elite, biases(0.95, 0.9, 0.5, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Artisanal, "Corrugated-Ware & Loom Terrace", SettlementScaleBand::City, UrbanDensity::Dense, WealthStratum::Modest, biases(0.1, 0.0, 0.4, 0.0, 0.0, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Waterworks, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, Some(SiteCondition::AridOrBluffs)),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Parliament, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Caravanserai, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CaravanCrossroads)),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Barracks, SettlementScaleBand::Metropolis, InstitutionScale::Standard, InstitutionDistribution::Compound, None),
        ],
        citations: &[
            "Lekson, S.H. (1986) Great Pueblo Architecture of Chaco Canyon, New Mexico",
            "Fowles, S.M. (2013) An Archaeology of Doings: Secularism and the Study of Pueblo Religion",
            "Mills, B.J. (2002) Recent Research on Chaco: Changing Views on Economy, Ritual, and Society",
        ],
    },
];
