//! Core route types (`ValueToWeight`, `TradeGoodSpec`, `SettlementEconomy`, `SettlementPhysicalForm`) for ontology.

use super::compute_settlement_tech_level::{AdministrativeTier, Institution};
use super::economy_maps::{GoodTonnes, SectorShares, WealthShares};
use super::resolve_institution_label::SettlementTerrainFeature;
use super::resolve_style_default_wall_topology::{SettlementArchitecture, WallTopology, Ward};
use crate::core::city_geometry::RealizedSettlementGeometry;
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::js_string_enum;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

js_string_enum! {
    pub enum ManmadeWaterFeature {
        Canal = "canal",
        ArtificialLake = "artificial-lake",
        Reservoir = "reservoir",
        Aqueduct = "aqueduct",
        Moat = "moat",
    }
}

js_string_enum! {
    pub enum EconomicSector {
        CropFarming = "crop-farming",
        Livestock = "livestock",
        Fishing = "fishing",
        Forestry = "forestry",
        Mining = "mining",
        Quarrying = "quarrying",
        Craftwork = "craftwork",
        Metallurgy = "metallurgy",
        Textiles = "textiles",
        Shipbuilding = "shipbuilding",
        Masonry = "masonry",
        OverlandTrade = "overland-trade",
        MaritimeTrade = "maritime-trade",
        Administration = "administration",
        Finance = "finance",
        Pilgrimage = "pilgrimage",
        Scholarship = "scholarship",
        Garrison = "garrison",
    }
}

js_string_enum! {
    /// `TRADE_GOODS` = `RAW_TRADE_GOODS` (the first 12) then `MANUFACTURED_TRADE_GOODS`.
    pub enum TradeGood {
        Grain = "grain",
        Fish = "fish",
        Livestock = "livestock",
        Dairy = "dairy",
        Fruit = "fruit",
        Salt = "salt",
        Timber = "timber",
        Stone = "stone",
        Ore = "ore",
        Gems = "gems",
        Wool = "wool",
        Spices = "spices",
        Textiles = "textiles",
        Metalware = "metalware",
        Pottery = "pottery",
        Leatherwork = "leatherwork",
        Spirits = "spirits",
        Cider = "cider",
        Wine = "wine",
        OliveOil = "olive-oil",
        Glassware = "glassware",
        Paper = "paper",
    }
}

/// `MANUFACTURED_TRADE_GOODS`.
pub const MANUFACTURED_TRADE_GOODS: &[TradeGood] = &[
    TradeGood::Textiles,
    TradeGood::Metalware,
    TradeGood::Pottery,
    TradeGood::Leatherwork,
    TradeGood::Spirits,
    TradeGood::Cider,
    TradeGood::Wine,
    TradeGood::OliveOil,
    TradeGood::Glassware,
    TradeGood::Paper,
];

/// `TRADE_GOODS`.
pub const TRADE_GOODS: &[TradeGood] = TradeGood::ALL;

js_string_enum! {
    pub enum TradeGoodCategory {
        Raw = "raw",
        Manufactured = "manufactured",
    }
}

/// `TradeGoodSpec.valueToWeight`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ValueToWeight {
    Bulk,
    Medium,
    High,
}

/// `TradeGoodSpec`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TradeGoodSpec {
    pub id: TradeGood,
    pub category: TradeGoodCategory,
    pub inputs: &'static [TradeGood],
    pub primary_sector: EconomicSector,
    pub value_to_weight: ValueToWeight,
}

macro_rules! spec {
    ($id:ident, $cat:ident, [$($inp:ident),*], $sector:ident, $vw:ident) => {
        TradeGoodSpec {
            id: TradeGood::$id,
            category: TradeGoodCategory::$cat,
            inputs: &[$(TradeGood::$inp),*],
            primary_sector: EconomicSector::$sector,
            value_to_weight: ValueToWeight::$vw,
        }
    };
}

/// `TRADE_GOOD_SPECS`, indexed by `TradeGood as usize` (the `TRADE_GOODS` order).
pub const TRADE_GOOD_SPECS: [TradeGoodSpec; 22] = [
    spec!(Grain, Raw, [], CropFarming, Bulk),
    spec!(Fish, Raw, [], Fishing, Bulk),
    spec!(Livestock, Raw, [], Livestock, Medium),
    spec!(Dairy, Raw, [], Livestock, Medium),
    spec!(Fruit, Raw, [], CropFarming, Medium),
    spec!(Salt, Raw, [], Mining, Medium),
    spec!(Timber, Raw, [], Forestry, Bulk),
    spec!(Stone, Raw, [], Quarrying, Bulk),
    spec!(Ore, Raw, [], Mining, Bulk),
    spec!(Gems, Raw, [], Mining, High),
    spec!(Wool, Raw, [], Livestock, Medium),
    spec!(Spices, Raw, [], CropFarming, High),
    spec!(Textiles, Manufactured, [Wool], Textiles, High),
    spec!(Metalware, Manufactured, [Ore, Timber], Metallurgy, High),
    spec!(Pottery, Manufactured, [], Craftwork, Medium),
    spec!(Leatherwork, Manufactured, [Livestock, Salt], Craftwork, Medium),
    spec!(Spirits, Manufactured, [Grain], Craftwork, Medium),
    spec!(Cider, Manufactured, [Fruit], Craftwork, Medium),
    spec!(Wine, Manufactured, [Fruit], Craftwork, High),
    spec!(OliveOil, Manufactured, [Fruit], Craftwork, High),
    spec!(Glassware, Manufactured, [Stone, Timber], Craftwork, High),
    spec!(Paper, Manufactured, [Timber], Scholarship, High),
];

/// Economic profile of a settlement.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettlementEconomy {
    pub prosperity: f64,
    pub inequality: f64,
    pub wealth_shares: WealthShares,
    pub sectors: SectorShares,
    pub production: GoodTonnes,
    pub demand: GoodTonnes,
    pub surplus_deficit: GoodTonnes,
    pub trade_throughput: f64,
}

/// `Settlement.physicalForm`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettlementPhysicalForm {
    pub wall_topology: WallTopology,
    pub terrain_features: Vec<SettlementTerrainFeature>,
    pub water_features: Vec<ManmadeWaterFeature>,
}

/// Field order is the generator's: `architecture` is added by the ontology stage, so it is last.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settlement {
    pub id: u32,
    pub name: String,
    pub cell_id: u32,
    pub lon: f64,
    pub lat: f64,
    pub polity_id: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub province_id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub municipality_id: Option<u32>,
    pub culture_id: u32,
    /// Culture id -> share (`Record<number, number>`).
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::id_map::opt")]
    pub culture_shares: Option<BTreeMap<u32, f64>>,
    /// Religion id -> share (`Record<number, number>`).
    #[serde(with = "fmg_js::id_map")]
    pub religion_shares: BTreeMap<u32, f64>,
    /// Language id -> share (`Record<number, number>`).
    #[serde(with = "fmg_js::id_map")]
    pub language_shares: BTreeMap<u32, f64>,
    pub city_seed: u32,
    pub population: f64,
    pub administrative_tier: AdministrativeTier,
    pub boundary_polygon: Vec<[f64; 2]>,
    pub physical_form: SettlementPhysicalForm,
    pub economy: SettlementEconomy,
    pub institutions: Vec<Institution>,
    pub wards: Vec<Ward>,
    pub realized_geometry: Option<Box<RealizedSettlementGeometry>>,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub architecture: Option<SettlementArchitecture>,
}

js_string_enum! {
    /// `BIOMES` (index = `WorldCells.biomeId`).
    pub enum Biome {
        Ocean = "ocean",
        Lake = "lake",
        Ice = "ice",
        Tundra = "tundra",
        BorealForest = "boreal-forest",
        TemperateRainforest = "temperate-rainforest",
        TemperateDeciduousForest = "temperate-deciduous-forest",
        TemperateGrassland = "temperate-grassland",
        MediterraneanScrub = "mediterranean-scrub",
        Desert = "desert",
        Savanna = "savanna",
        TropicalSeasonalForest = "tropical-seasonal-forest",
        TropicalRainforest = "tropical-rainforest",
        Wetland = "wetland",
        Alpine = "alpine",
    }
}

/// `BIOMES`.
pub const BIOMES: &[Biome] = Biome::ALL;

js_string_enum! {
    pub enum RouteMedium {
        Land = "land",
        River = "river",
        Sea = "sea",
        Rail = "rail",
        Airship = "airship",
        Teleportation = "teleportation",
    }
}

js_string_enum! {
    pub enum LandRouteSurface {
        Trail = "trail",
        UnpavedRoad = "unpaved-road",
        PavedRoad = "paved-road",
    }
}

/// `Route.traffic`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RouteTraffic {
    pub trade: f64,
    pub administrative: f64,
    pub pilgrimage: f64,
    pub military: f64,
}

/// A transport route between settlements or to a rural site.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Route {
    pub id: u32,
    pub medium: RouteMedium,
    pub surface: Option<LandRouteSurface>,
    pub cell_path: Uint32Array,
    pub coordinates: Float32Array,
    /// Underground stretches of the route, as inclusive index ranges into the points of
    /// `coordinates` (point `k` is `coordinates[2k], coordinates[2k + 1]`). `[a, b]` with `a < b`
    /// means the track from point `a` to point `b` runs in a tunnel; `a` and `b` are the portals.
    /// Absent or empty means no tunnel. Only meaningful for `medium: 'rail'`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tunnel_spans: Option<Vec<[u32; 2]>>,
    /// For a rail stretch laid partly over other stretches' track (a triangle's chord stretch runs on
    /// each line's track out to the chord), inclusive index ranges into the points of `coordinates`
    /// that run on another stretch's track; the rest is track of its own. Track is counted once: a
    /// measure of how much track there is skips these spans. Absent or empty means all its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_spans: Option<Vec<[u32; 2]>>,
    /// Inclusive vertex ranges `[a, b]` where a land/rail route crosses a river on a bridge.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bridge_spans: Option<Vec<[u32; 2]>>,
    /// Inclusive vertex ranges `[a, b]` where a land route crosses a wide waterway by ferry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ferry_spans: Option<Vec<[u32; 2]>>,
    pub from_settlement_id: i32,
    /// `-1` on a rural spur road.
    pub to_settlement_id: i32,
    /// When set, this spur road connects `fromSettlementId` (or the road network) to countryside `RuralSite.id` (`toSettlementId` is `-1`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_rural_site_id: Option<u32>,
    pub traffic: RouteTraffic,
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub length_meters: Option<f64>,
    /// For a land route the railway upgraded (a station feeder made a cart road, or a road paved to
    /// keep up with rail), the surface it had without rail; switching rail off or rebuilding it puts
    /// that surface back. Absent on every other route (owner ruling 2026-11-19). Only `trail` or
    /// `unpaved-road`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub surface_before_rail: Option<LandRouteSurface>,
}
