//! Economy constants and per-biome and per-tier tables: population ranges, demand and yield per
//! good, pasture and orchard scores, workshop shares, and the raw and manufactured good lists.

use crate::core::{
    AdministrativeTier, ArchitecturalStyle, Biome, TradeGood, TradeGoodCategory, MANUFACTURED_TRADE_GOODS, TRADE_GOODS,
    TRADE_GOOD_COUNT, TRADE_GOOD_SPECS,
};

/// `BASE_POPULATION_RANGE[tier]`.
pub fn base_population_range(tier: AdministrativeTier) -> [f64; 2] {
    match tier {
        AdministrativeTier::Capital => [22_000.0, 85_000.0],
        AdministrativeTier::Provincial => [8_000.0, 24_000.0],
        AdministrativeTier::Municipal => [2_200.0, 9_000.0],
        AdministrativeTier::None => [250.0, 2_100.0],
    }
}

pub const POPULATION_FOOD_WEIGHT: f64 = 0.7;

pub const POPULATION_SEED_WEIGHT: f64 = 0.3;

/// `FOOD_SCORE_WEIGHTS`.
pub const FOOD_SCORE_WEIGHTS_GRAIN: f64 = 0.75;
pub const FOOD_SCORE_WEIGHTS_MARITIME: f64 = 0.25;
pub const FOOD_SCORE_WEIGHTS_LIVESTOCK: f64 = 0.1;

/// `DEMAND_TONNES_PER_CAPITA`, indexed by `TradeGood as usize`.
pub const DEMAND_TONNES_PER_CAPITA: [f64; TRADE_GOOD_COUNT] = [
    0.25, 0.02, 0.03, 0.0004, 0.0004, 0.005, 0.15, 0.05, 0.01, 0.00012, 0.004, 0.0002, 0.00004, 0.003, 0.00018, 0.004,
    0.006, 0.002, 0.01, 0.0002, 0.0002, 0.00015, 0.0005, 0.0002,
];

/// `STAPLE_GOODS.has(g)`.
pub fn is_staple_good(g: TradeGood) -> bool {
    matches!(g, TradeGood::Grain | TradeGood::Fish | TradeGood::Salt | TradeGood::Timber)
}

pub const PROSPERITY_DEMAND_BASE: f64 = 0.5;

pub const DEFAULT_PROSPERITY: f64 = 0.5;

pub const HINTERLAND_LABOUR_CAP: f64 = 6_000.0;

/// `RAW_YIELD_TONNES_PER_WORKER`, indexed by `TradeGood as usize`.
pub const RAW_YIELD_TONNES_PER_WORKER: [f64; TRADE_GOOD_COUNT] = [
    0.6, 0.15, 0.08, 0.0016, 0.002, 0.05, 0.4, 0.15, 0.06, 0.0018, 0.02, 0.003, 0.0032, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
    0.0, 0.0, 0.0, 0.0, 0.0,
];

pub const STONE_MINING_MULTIPLIER: f64 = 1.5;

pub const STONE_MIN_ELEVATION_M: f64 = 300.0;

pub const WOOL_LIVESTOCK_FRACTION: f64 = 0.3;

/// `SALT_BIOMES.has(b)`.
pub fn is_salt_biome(b: Biome) -> bool {
    matches!(b, Biome::Desert | Biome::MediterraneanScrub | Biome::Savanna)
}

/// `SPICE_BIOMES.has(b)`.
pub fn is_spice_biome(b: Biome) -> bool {
    matches!(b, Biome::TropicalRainforest | Biome::TropicalSeasonalForest)
}

/// Climate/biome suitability for mulberry cultivation and sericulture (`0..1`).
pub(super) fn mulberry_silk_score(b: Biome, temp_c: f64, precip_mm: f64) -> f64 {
    if !(10.0..=26.0).contains(&temp_c) || precip_mm < 450.0 {
        return 0.0;
    }
    match b {
        Biome::TemperateDeciduousForest => 0.85,
        Biome::TemperateRainforest => 0.78,
        Biome::TropicalSeasonalForest => 0.72,
        Biome::MediterraneanScrub => 0.65,
        Biome::TemperateGrassland if precip_mm >= 600.0 => 0.35,
        _ => 0.0,
    }
}

/// Cultural sericulture multiplier: core silk traditions (East/South Asian, Xianxia) produce
/// reliably in mulberry climates, while secondary Silk-Road cultures produce in select enclaves.
pub(super) fn silk_culture_factor(style: Option<ArchitecturalStyle>, seed_roll: f64) -> f64 {
    match style {
        Some(ArchitecturalStyle::EastAsian | ArchitecturalStyle::SouthAsian | ArchitecturalStyle::XianxiaCelestial) => 1.0,
        Some(ArchitecturalStyle::SoutheastAsian | ArchitecturalStyle::IslamicPersianate | ArchitecturalStyle::GrecoRoman)
            if seed_roll < 0.35 =>
        {
            0.55
        }
        _ => 0.0,
    }
}

/// `WOOL_PASTURE[biome] ?? 0`.
pub(super) fn wool_pasture(b: Biome) -> f64 {
    match b {
        Biome::TemperateGrassland => 0.85,
        Biome::Tundra => 0.35,
        Biome::Alpine => 0.12,
        _ => 0.0,
    }
}

/// `FRUIT_ORCHARD_SCORE[biome] ?? 0`.
pub(super) fn fruit_orchard_score(b: Biome) -> f64 {
    match b {
        Biome::MediterraneanScrub => 0.92,
        Biome::TemperateDeciduousForest => 0.62,
        Biome::TemperateRainforest => 0.46,
        Biome::TropicalSeasonalForest => 0.78,
        Biome::TropicalRainforest => 0.65,
        Biome::Savanna => 0.22,
        _ => 0.0,
    }
}

/// `DAIRY_PASTURE_SCORE[biome] ?? 0`.
pub(super) fn dairy_pasture_score(b: Biome) -> f64 {
    match b {
        Biome::TemperateGrassland => 0.88,
        Biome::TemperateDeciduousForest => 0.56,
        Biome::TemperateRainforest => 0.62,
        Biome::MediterraneanScrub => 0.42,
        Biome::Savanna => 0.48,
        Biome::Alpine => 0.52,
        Biome::Wetland => 0.34,
        Biome::Tundra => 0.18,
        _ => 0.0,
    }
}

/// `WORKSHOP_SHARE[tier]`.
pub fn workshop_share(tier: AdministrativeTier) -> f64 {
    match tier {
        AdministrativeTier::None => 0.0,
        AdministrativeTier::Municipal => 0.1,
        AdministrativeTier::Provincial => 0.12,
        AdministrativeTier::Capital => 0.15,
    }
}

pub const TONNES_PER_WORKSHOP_WORKER: f64 = (1.5 * 10.0) / 7.0;

pub const INPUT_TONNES_PER_OUTPUT: f64 = 1.5;

/// `MANUFACTURED_GOODS`: `TRADE_GOODS` whose category is manufactured, in order.
pub fn manufactured_goods() -> impl Iterator<Item = TradeGood> {
    TRADE_GOODS.iter().copied().filter(|&g| TRADE_GOOD_SPECS[g as usize].category == TradeGoodCategory::Manufactured)
}

/// `MANUFACTURED_GOODS.length`.
pub const MANUFACTURED_GOODS_LEN: usize = MANUFACTURED_TRADE_GOODS.len();

/// `RAW_GOODS`: `TRADE_GOODS` whose category is raw, in order.
pub fn raw_goods() -> impl Iterator<Item = TradeGood> {
    TRADE_GOODS.iter().copied().filter(|&g| TRADE_GOOD_SPECS[g as usize].category == TradeGoodCategory::Raw)
}
