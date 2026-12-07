//! Port of packages/generator/src/architectural-styles/architectural-style-specs-1.ts.
//!
//! The table literals are generated from the evaluated TS objects (every `ward` bias written out,
//! defaults included), in the TS order.

#![allow(clippy::approx_constant)]

use super::ward::*;
use crate::core::{
    ArchitecturalStyle, Biome, InstitutionDistribution, InstitutionKind, InstitutionScale, SettlementScaleBand,
    UrbanDensity, WallMaterial, WardLandUse, WealthStratum,
};
use crate::core::{AdministrativeTier, ManmadeWaterFeature, SettlementTerrainFeature};

pub fn matches_site_condition(condition: Option<SiteCondition>, context: &SignatureInstitutionContext) -> bool {
    let Some(condition) = condition else { return true };
    let terrain_features = context.terrain_features;
    let water_features = context.water_features;
    let biome = context.biome;
    let administrative_tier = context.administrative_tier;
    let scale_band = context.scale_band;
    use SettlementTerrainFeature as F;

    match condition {
        SiteCondition::CoastalOrRiver => {
            terrain_features.contains(&F::Harbor)
                || terrain_features.contains(&F::RiverCrossing)
                || terrain_features.contains(&F::Island)
        }
        SiteCondition::WetlandOrCanal => {
            biome == Biome::Wetland
                || terrain_features.contains(&F::Canals)
                || water_features.contains(&ManmadeWaterFeature::Canal)
        }
        SiteCondition::AridOrBluffs => {
            biome == Biome::Desert
                || biome == Biome::MediterraneanScrub
                || biome == Biome::Savanna
                || biome == Biome::TemperateGrassland
                || terrain_features.contains(&F::Bluffs)
                || water_features.contains(&ManmadeWaterFeature::Aqueduct)
                || water_features.contains(&ManmadeWaterFeature::Reservoir)
        }
        SiteCondition::CaravanCrossroads => {
            terrain_features.contains(&F::RiverCrossing)
                || administrative_tier == Some(AdministrativeTier::Capital)
                || administrative_tier == Some(AdministrativeTier::Provincial)
                || scale_band == SettlementScaleBand::City
                || scale_band == SettlementScaleBand::Metropolis
                || ((biome == Biome::Desert || biome == Biome::Savanna || biome == Biome::TemperateGrassland)
                    && scale_band != SettlementScaleBand::Village)
        }
        SiteCondition::CapitalOnly => administrative_tier == Some(AdministrativeTier::Capital),
    }
}

pub static ARCHITECTURAL_STYLE_SPECS_1: &[ArchitecturalStyleSpec] = &[
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::GrecoRoman,
        category: StyleCategory::Historical,
        display_name: "Greco-Roman",
        street_pattern: StreetNetworkPattern::OrthogonalGrid,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::QuaysAndBridges,
            contour_alignment: ContourAlignment::CutGrid,
            footprint_scale_multiplier: 1.0,
            has_subterranean_layer: false,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::Nuclear,
        wall_material: WallMaterial::AshlarMasonry,
        inequality_modifier: 0.08,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::MediterraneanScrub, Biome::TemperateDeciduousForest, Biome::TemperateGrassland],
            elevation_preference: ElevationPreference::Any,
            coastal_affinity: 0.8,
            river_affinity: 0.6,
            forest_affinity: 0.25,
        },
        wards: &[
            ward(WardLandUse::Residential, "Farmstead Vicinity", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(0.6, 0.0, 0.0, 0.0, 0.0, 0.5)),
            ward(WardLandUse::Agrarian, "Suburban Villae & Olive Groves", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(-0.7, 0.0, 0.6, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Civic, "Forum & Basilica Core", SettlementScaleBand::Town, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.95, 1.0, 0.0, 0.0, 0.0, 0.6)),
            ward(WardLandUse::Commercial, "Cardo Macellum Insulae", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Affluent, biases(0.6, 0.8, 0.0, 0.0, 0.0, 0.85)),
            ward(WardLandUse::Maritime, "Emporium Harbor Quarter", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Modest, biases(-0.3, 0.0, 0.6, 0.95, 0.0, 0.7)),
            ward(WardLandUse::Sacred, "Arx Capitoline Precinct", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.8, 0.6, 0.0, 0.0, 0.85, 0.0)),
            ward(WardLandUse::Artisanal, "Fullers & Potters Insulae", SettlementScaleBand::City, UrbanDensity::Dense, WealthStratum::Poor, biases(-0.4, 0.0, 0.75, 0.5, 0.0, 0.0)),
            ward(WardLandUse::Academic, "Gymnasium & Library Quarter", SettlementScaleBand::Metropolis, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.4, 0.5, 0.0, 0.0, 0.0, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Tavern, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Harbor, SettlementScaleBand::Village, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Bathhouse, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Waterworks, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, Some(SiteCondition::AridOrBluffs)),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::School, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Theater, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Arena, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Granary, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Library, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::NavalYard, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Parliament, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Racecourse, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Vitruvius (De Architectura, I.4–7: cardo–decumanus orientation & forum siting)",
            "Ward-Perkins, J.B. (1974) Cities of Ancient Greece and Italy: Planning in Classical Antiquity",
            "Owens, E.J. (1991) The City in the Greek and Roman World",
        ],
    },
    ArchitecturalStyleSpec {
        style: ArchitecturalStyle::MedievalEuropean,
        category: StyleCategory::Historical,
        display_name: "Medieval European",
        street_pattern: StreetNetworkPattern::RadialBurgage,
        tile_anchor: TileAnchorRule {
            snap_axes_to_incoming_routes: true,
            conform_to_shoreline_and_rivers: ShorelineConformance::QuaysAndBridges,
            contour_alignment: ContourAlignment::FollowContours,
            footprint_scale_multiplier: 0.95,
            has_subterranean_layer: false,
        },
        habitation_mode: HabitationMode::Surface,
        kinship_structure: KinshipStructure::Nuclear,
        wall_material: WallMaterial::AshlarMasonry,
        inequality_modifier: 0.04,
        habitat_preference: HabitatPreference {
            preferred_biomes: &[Biome::TemperateDeciduousForest, Biome::TemperateGrassland, Biome::BorealForest],
            elevation_preference: ElevationPreference::Any,
            coastal_affinity: 0.55,
            river_affinity: 0.75,
            forest_affinity: 0.55,
        },
        wards: &[
            ward(WardLandUse::Residential, "Angerdorf Green", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Modest, biases(0.7, 0.8, 0.0, 0.0, 0.0, 0.5)),
            ward(WardLandUse::Agrarian, "Outlying Farms", SettlementScaleBand::Village, UrbanDensity::Sparse, WealthStratum::Poor, biases(-0.8, 0.0, 0.4, 0.3, 0.0, 0.0)),
            ward(WardLandUse::Commercial, "Burgage Market Ribbon", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Affluent, biases(0.7, 0.9, 0.0, 0.0, 0.0, 0.9)),
            ward(WardLandUse::Artisanal, "Guild & Tannery Lanes", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Modest, biases(0.1, 0.0, 0.5, 0.7, 0.0, 0.0)),
            ward(WardLandUse::Maritime, "Quayside Wharf Ward", SettlementScaleBand::Town, UrbanDensity::Dense, WealthStratum::Modest, biases(-0.3, 0.0, 0.7, 0.95, 0.0, 0.0)),
            ward(WardLandUse::Military, "Bailey & Keep Ward", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.8, 0.0, 0.3, 0.0, 0.9, 0.0)),
            ward(WardLandUse::Sacred, "Cathedral Close", SettlementScaleBand::City, UrbanDensity::Moderate, WealthStratum::Elite, biases(0.85, 0.7, 0.0, 0.0, 0.0, 0.0)),
            ward(WardLandUse::Academic, "Collegiate Quarter", SettlementScaleBand::Metropolis, UrbanDensity::Moderate, WealthStratum::Affluent, biases(0.3, 0.3, 0.0, 0.0, 0.0, 0.0)),
        ],
        signature_institutions: &[
            inst(InstitutionKind::Shrine, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Tavern, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Market, SettlementScaleBand::Village, InstitutionScale::Minor, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Harbor, SettlementScaleBand::Village, InstitutionScale::Standard, InstitutionDistribution::Portal, Some(SiteCondition::CoastalOrRiver)),
            inst(InstitutionKind::Plaza, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::TownHall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Guildhall, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Inn, SettlementScaleBand::Town, InstitutionScale::Standard, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::Guardhouse, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Portal, None),
            inst(InstitutionKind::School, SettlementScaleBand::Town, InstitutionScale::Minor, InstitutionDistribution::Dispersed, None),
            inst(InstitutionKind::Citadel, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Monastery, SettlementScaleBand::City, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Scriptorium, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Barracks, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Arena, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Library, SettlementScaleBand::City, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::Temple, SettlementScaleBand::Metropolis, InstitutionScale::Monumental, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Palace, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Compound, None),
            inst(InstitutionKind::Racecourse, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Landmark, None),
            inst(InstitutionKind::University, SettlementScaleBand::Metropolis, InstitutionScale::Major, InstitutionDistribution::Clustered, None),
            inst(InstitutionKind::Theater, SettlementScaleBand::Metropolis, InstitutionScale::Standard, InstitutionDistribution::Landmark, None),
        ],
        citations: &[
            "Conzen, M.R.G. (1960) Alnwick, Northumberland: A Study in Town-Plan Analysis",
            "Lilley, K.D. (2002) Urban Life in the Middle Ages, 1000–1450",
            "Beresford, M. (1967) New Towns of the Middle Ages",
        ],
    },
];
