//! Site condition matching and lookup table for architectural style specifications.

use super::ward::{ArchitecturalStyleSpec, SignatureInstitutionContext, SiteCondition};
use crate::core::{
    AdministrativeTier, ArchitecturalStyle, Biome, ManmadeWaterFeature, SettlementScaleBand, SettlementTerrainFeature,
};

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

const ARCHITECTURAL_STYLE_SPEC_TABLES: [&[ArchitecturalStyleSpec]; 7] = [
    super::european_specs::EUROPEAN_STYLE_SPECS,
    super::near_east_and_south_asian_specs::NEAR_EAST_AND_SOUTH_ASIAN_SPECS,
    super::east_asian_and_african_specs::EAST_ASIAN_AND_AFRICAN_SPECS,
    super::north_and_mesoamerican_specs::NORTH_AND_MESOAMERICAN_SPECS,
    super::andean_and_pacific_specs::ANDEAN_AND_PACIFIC_SPECS,
    super::folk_fantasy_specs::FOLK_FANTASY_SPECS,
    super::primordial_and_arcane_specs::PRIMORDIAL_AND_ARCANE_SPECS,
];

/// Returns the architectural style specification for `style`.
pub fn architectural_style_specs(style: ArchitecturalStyle) -> &'static ArchitecturalStyleSpec {
    ARCHITECTURAL_STYLE_SPEC_TABLES
        .iter()
        .flat_map(|t| t.iter())
        .find(|s| s.style == style)
        .expect("every architectural style has a spec")
}
