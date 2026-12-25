//! Reconciled `ManmadeWaterFeature` selection for settlement ontology (matching city wall/moat
//! water-supply contracts so ontology and realized geometry stay 100% honest).

use crate::core::{
    AdministrativeTier, ArchitecturalStyle, Biome, ManmadeWaterFeature, Prng, SettlementScaleBand,
    SettlementTerrainFeature, WallTopology,
};
use crate::gen::city::walls_and_water::build_wall_circuit_ring::always_unwalled_styles_has;

/// A settlement's walls as far as its water works go: their style, the settlement's scale band and
/// the wall topology.
#[derive(Clone, Copy)]
pub(crate) struct WallForm {
    pub(crate) wall_style: ArchitecturalStyle,
    pub(crate) scale_band: SettlementScaleBand,
    pub(crate) wall_topology: WallTopology,
}

/// The natural setting of a settlement's water: biome, height, precipitation and river flux.
#[derive(Clone, Copy)]
pub(crate) struct WaterSetting {
    pub(crate) biome: Biome,
    pub(crate) elev: f64,
    pub(crate) precip: f64,
    pub(crate) flux: f64,
}

/// A settlement's standing: its administrative tier, population, prosperity and trade by land and sea.
#[derive(Clone, Copy)]
pub(crate) struct SettlementStanding {
    pub(crate) tier: AdministrativeTier,
    pub(crate) pop: f64,
    pub(crate) prosperity: f64,
    pub(crate) land_trade: f64,
    pub(crate) sea_trade: f64,
}

pub(crate) fn select_settlement_water_features(
    walls: WallForm,
    features: &[SettlementTerrainFeature],
    setting: WaterSetting,
    standing: SettlementStanding,
    rng: &mut Prng,
) -> Vec<ManmadeWaterFeature> {
    let SettlementStanding { tier, pop, prosperity, land_trade, sea_trade } = standing;
    let WaterSetting { biome, elev, precip, flux } = setting;
    let WallForm { wall_style, scale_band, wall_topology } = walls;
    let has = |f: SettlementTerrainFeature| features.contains(&f);
    let mut water_features: Vec<ManmadeWaterFeature> = Vec::new();
    if has(SettlementTerrainFeature::Canals)
        || biome == Biome::Wetland
        || (elev < 140.0
            && (has(SettlementTerrainFeature::RiverCrossing) || has(SettlementTerrainFeature::Harbor))
            && land_trade + sea_trade >= 0.85
            && pop >= 2_200.0)
    {
        water_features.push(ManmadeWaterFeature::Canal);
    }
    let can_wall = scale_band != SettlementScaleBand::Village
        && !always_unwalled_styles_has(wall_style)
        && wall_topology != WallTopology::Unwalled;
    let has_moat_water_supply = has(SettlementTerrainFeature::RiverCrossing)
        || has(SettlementTerrainFeature::Harbor)
        || biome == Biome::Wetland
        || biome == Biome::TropicalRainforest
        || (precip > 850.0 && elev < 160.0);
    if can_wall
        && !has(SettlementTerrainFeature::Bluffs)
        && elev < 550.0
        && has_moat_water_supply
        && (flux > 4.0 || precip > 600.0 || has(SettlementTerrainFeature::RiverCrossing) || has(SettlementTerrainFeature::Harbor))
        && (tier == AdministrativeTier::Capital || tier == AdministrativeTier::Provincial || rng.next_unit() < 0.45)
    {
        water_features.push(ManmadeWaterFeature::Moat);
    }
    if pop >= 6_000.0
        && (precip < 580.0
            || has(SettlementTerrainFeature::Bluffs)
            || (tier == AdministrativeTier::Capital && precip < 800.0))
    {
        water_features.push(ManmadeWaterFeature::Aqueduct);
    }
    if ((elev > 400.0 || precip < 500.0) && pop >= 2_200.0)
        || (pop >= 9_000.0 && !has(SettlementTerrainFeature::RiverCrossing))
    {
        water_features.push(ManmadeWaterFeature::Reservoir);
    }
    if (tier == AdministrativeTier::Capital && (prosperity > 0.5 || pop >= 26_000.0))
        || (tier == AdministrativeTier::Provincial && prosperity > 0.58)
    {
        water_features.push(ManmadeWaterFeature::ArtificialLake);
    }
    water_features
}
