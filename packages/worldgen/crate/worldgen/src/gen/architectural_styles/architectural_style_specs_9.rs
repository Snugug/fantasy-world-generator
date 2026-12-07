//! Port of packages/generator/src/architectural-styles/architectural-style-specs-9.ts.
//!
//! The table literals are generated from the evaluated TS objects (every `ward` bias written out,
//! defaults included), in the TS order.

#![allow(clippy::approx_constant)]

use super::ward::*;
use crate::core::{
    ArchitecturalStyle, Biome, InstitutionDistribution, InstitutionKind, InstitutionScale, SettlementScaleBand,
    UrbanDensity, WallMaterial, WardLandUse, WealthStratum,
};

pub static ARCHITECTURAL_STYLE_SPECS_9: &[ArchitecturalStyleSpec] = &[
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::Andean,
        category: StyleCategory::Historical,
        display_name: "Andean",
        street_pattern: StreetNetworkPattern::TerracedContour,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::SetbackTerraces,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 1.05,
            has_subterranean_layer: false,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::ExtendedClan,
        wall_material: WallMaterial::AshlarMasonry,
        inequality_modifier: 0.08,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::Alpine, Biome::TemperateGrassland, Biome::Tundra, Biome::Desert],
            elevation_preference: ElevationPreference::Highland,
            coastal_affinity: 0.35,
            river_affinity: 0.55,
            forest_affinity: 0.1,
        },
        wards: &[
            ward(WardLandUse::Residential, "Ayllu Stone-Terrace Cluster", SettlementScaleBand::Village, UrbanDensity::Moderate, WealthStratum::Modest, biases(0.6, 0.0, 0.0, 0.0, 0.4, 0.0)),
            ward(WardLandUse::Agrarian, "Andenes Maize & Potato Terraces", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Poor, biases(-0.7, 0.0, 0.0, 0.7, 0.6, 0.0)),
            ward(WardLandUse::Civic, "Haukaypata & Kallanka Core", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.95, 1.0, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Commercial, "Qhapaq Ñan Llama-Relay Ward", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.3, 0.0, 0.0, 0.0, 0.0, 0.9)),
            ward(WardLandUse::Sacred, "Coricancha Ashlar Sanctuary", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.9, 0.85, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Artisanal, "Qullqa & Aqllawasi Weaver Belt", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Modest, biases(-0.3, 0.0, 0.6, 0.0, 0.8, 0.0)),
            ward(WardLandUse::Military, "Pukara Ridge Bastion", SettlementScaleBand::Metropolis, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.5, 0.0, 0.6, 0.0, 0.95, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Waterworks, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Caravanserai, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CaravanCrossroads)),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Archive, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Treasury, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Gasparini, G. & Margolies, L. (1980) Inca Architecture",
            "Moore, J.D. (1996) Architecture and Power in the Ancient Andes",
            "Hyslop, J. (1990) Inka Settlement Planning",
        ],
    },
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::Polynesian,
        category: StyleCategory::Historical,
        display_name: "Polynesian & Oceanic",
        street_pattern: StreetNetworkPattern::ShorelineRibbon,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: false,
            conform_to_shoreline_and_rivers: ShorelineConformance::QuaysAndBridges,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 1.45,
            has_subterranean_layer: false,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::ExtendedClan,
        wall_material: WallMaterial::None,
        inequality_modifier: -0.06,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::TropicalRainforest, Biome::TropicalSeasonalForest, Biome::TemperateRainforest],
            elevation_preference: ElevationPreference::Lowland,
            coastal_affinity: 1.0,
            river_affinity: 0.35,
            forest_affinity: 0.65,
        },
        wards: &[
            ward(WardLandUse::Residential, "Ahupuaʻa Paepae Terrace Group", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(0.5, 0.0, 0.0, 0.7, 0.0, 0.0)),
            ward(WardLandUse::Agrarian, "Irrigated Loʻi Taro Valley", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(-0.6, 0.0, 0.0, 0.9, 0.3, 0.0)),
            ward(WardLandUse::Maritime, "Halau Canoe-Beach Strip", SettlementScaleBand::Village, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.3, 0.0, 0.0, 1.0, 0.0, 0.0)),
            ward(WardLandUse::Sacred, "Marae & Heiau Stone Terrace", SettlementScaleBand::Town, UrbanDensity::Sparse, WealthStratum::Elite, biases(0.85, 0.9, 0.0, 0.0, 0.5, 0.0)),
            ward(WardLandUse::Commercial, "Coastal Fishpond & Feast Green", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.4, 0.7, 0.0, 0.85, 0.0, 0.0)),
            ward(WardLandUse::Civic, "Aliʻi Ridge Compound", SettlementScaleBand::City, UrbanDensity::Sparse, WealthStratum::Elite, biases(0.8, 0.0, 0.0, 0.0, 0.75, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Harbor, SettlementScaleBand::Village, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::NavalYard, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Observatory, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::School, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Clustered, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Racecourse, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Kirch, P.V. (2000) On the Road of the Winds: An Archaeological History of the Pacific Islands",
            "Kirch, P.V. (2010) How Chiefs Became Kings: Divine Kingship and the Rise of Archaic States in Ancient Hawaiʻi",
            "Green, R.C. (1986) Some Basic Components of the Ancestral Polynesian Settlement System",
        ],
    },
];
