//! Port of packages/core/src/ontology/route.ts.

use super::compute_settlement_tech_level::{AdministrativeTier, Institution};
use super::institution_style_labels_2::SettlementTerrainFeature;
use super::resolve_style_default_wall_topology::{SettlementArchitecture, WallTopology, Ward};
use crate::core::city_geometry::RealizedSettlementGeometry;
use fmg_js::jsb::{Float32Array, Uint32Array};
use fmg_js::{js_ordered_struct, js_string_enum, JsObject};
use serde::{Deserialize, Serialize};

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

/// `RAW_TRADE_GOODS`.
pub const RAW_TRADE_GOODS: &[TradeGood] = &[
    TradeGood::Grain,
    TradeGood::Fish,
    TradeGood::Livestock,
    TradeGood::Dairy,
    TradeGood::Fruit,
    TradeGood::Salt,
    TradeGood::Timber,
    TradeGood::Stone,
    TradeGood::Ore,
    TradeGood::Gems,
    TradeGood::Wool,
    TradeGood::Spices,
];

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

js_string_enum! {
    /// `TradeGoodSpec.valueToWeight`.
    pub enum TradeGoodValueToWeight {
        Bulk = "bulk",
        Medium = "medium",
        High = "high",
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TradeGoodSpec {
    pub id: TradeGood,
    pub category: TradeGoodCategory,
    pub inputs: &'static [TradeGood],
    pub primary_sector: EconomicSector,
    pub value_to_weight: TradeGoodValueToWeight,
}

/// `TRADE_GOOD_SPECS[g]` (the record is keyed by every `TradeGood`).
pub fn trade_good_spec(g: TradeGood) -> &'static TradeGoodSpec {
    &TRADE_GOOD_SPECS[TRADE_GOODS.iter().position(|&x| x == g).unwrap()]
}

const fn tgs(
    id: TradeGood,
    category: TradeGoodCategory,
    inputs: &'static [TradeGood],
    primary_sector: EconomicSector,
    value_to_weight: TradeGoodValueToWeight,
) -> TradeGoodSpec {
    TradeGoodSpec { id, category, inputs, primary_sector, value_to_weight }
}

/// `TRADE_GOOD_SPECS`, in `TRADE_GOODS` order (its key order).
pub const TRADE_GOOD_SPECS: &[TradeGoodSpec] = {
    use EconomicSector as E;
    use TradeGood as G;
    use TradeGoodCategory::{Manufactured as M, Raw as R};
    use TradeGoodValueToWeight::{Bulk, High, Medium};
    &[
        tgs(G::Grain, R, &[], E::CropFarming, Bulk),
        tgs(G::Fish, R, &[], E::Fishing, Bulk),
        tgs(G::Livestock, R, &[], E::Livestock, Medium),
        tgs(G::Dairy, R, &[], E::Livestock, Medium),
        tgs(G::Fruit, R, &[], E::CropFarming, Medium),
        tgs(G::Salt, R, &[], E::Mining, Medium),
        tgs(G::Timber, R, &[], E::Forestry, Bulk),
        tgs(G::Stone, R, &[], E::Quarrying, Bulk),
        tgs(G::Ore, R, &[], E::Mining, Bulk),
        tgs(G::Gems, R, &[], E::Mining, High),
        tgs(G::Wool, R, &[], E::Livestock, Medium),
        tgs(G::Spices, R, &[], E::CropFarming, High),
        tgs(G::Textiles, M, &[G::Wool], E::Textiles, High),
        tgs(G::Metalware, M, &[G::Ore, G::Timber], E::Metallurgy, High),
        tgs(G::Pottery, M, &[], E::Craftwork, Medium),
        tgs(G::Leatherwork, M, &[G::Livestock, G::Salt], E::Craftwork, Medium),
        tgs(G::Spirits, M, &[G::Grain], E::Craftwork, Medium),
        tgs(G::Cider, M, &[G::Fruit], E::Craftwork, Medium),
        tgs(G::Wine, M, &[G::Fruit], E::Craftwork, High),
        tgs(G::OliveOil, M, &[G::Fruit], E::Craftwork, High),
        tgs(G::Glassware, M, &[G::Stone, G::Timber], E::Craftwork, High),
        tgs(G::Paper, M, &[G::Timber], E::Scholarship, High),
    ]
};

/// The `Record`s are plain JS objects whose key order is their insertion order, which varies from
/// settlement to settlement: keys are the `WealthStratum` / `EconomicSector` / `TradeGood` strings.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SettlementEconomy {
    pub prosperity: f64,
    pub inequality: f64,
    /// `Record<WealthStratum, number>`.
    pub wealth_shares: JsObject<f64>,
    /// `Partial<Record<EconomicSector, number>>`.
    pub sectors: JsObject<f64>,
    /// `Partial<Record<TradeGood, number>>`.
    pub production: JsObject<f64>,
    /// `Partial<Record<TradeGood, number>>`.
    pub demand: JsObject<f64>,
    /// `Partial<Record<TradeGood, number>>`.
    pub surplus_deficit: JsObject<f64>,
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
    /// `Record<number, number>` (culture id -> share).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub culture_shares: Option<JsObject<f64>>,
    /// `Record<number, number>` (religion id -> share).
    pub religion_shares: JsObject<f64>,
    /// `Record<number, number>` (language id -> share).
    pub language_shares: JsObject<f64>,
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

js_ordered_struct! {
    /// A route. Its key order varies (see `js_ordered_struct!`): the declaration order is that of a
    /// settlement route (created without `lengthMeters`, which is set afterwards, and
    /// `surfaceBeforeRail`, which the transport stage may set, delete and set again). A rural spur
    /// road (`rural-economy/push-rural-route.ts`) is created with `lengthMeters` after
    /// `coordinates` and `toRuralSiteId` after `toSettlementId`: create it with that `key_order`.
    #[derive(Clone, Debug, PartialEq)]
    pub struct Route keys RouteKey {
        "id" req id: u32,
        "medium" req medium: RouteMedium,
        "surface" req surface: Option<LandRouteSurface>,
        "cellPath" req cell_path: Uint32Array,
        "coordinates" req coordinates: Float32Array,
        /// Underground stretches of the route, as inclusive index ranges into the points of
        /// `coordinates` (point `k` is `coordinates[2k], coordinates[2k + 1]`). `[a, b]` with `a < b`
        /// means the track from point `a` to point `b` runs in a tunnel; `a` and `b` are the portals.
        /// Absent or empty means no tunnel. Only meaningful for `medium: 'rail'`.
        "tunnelSpans" opt tunnel_spans: Vec<[u32; 2]>,
        /// For a rail stretch laid partly over other stretches' track (a triangle's chord stretch runs on
        /// each line's track out to the chord), inclusive index ranges into the points of `coordinates`
        /// that run on another stretch's track; the rest is track of its own. Track is counted once: a
        /// measure of how much track there is skips these spans. Absent or empty means all its own.
        "sharedSpans" opt shared_spans: Vec<[u32; 2]>,
        "fromSettlementId" req from_settlement_id: i32,
        /// `-1` on a rural spur road.
        "toSettlementId" req to_settlement_id: i32,
        /// When set, this spur road connects `fromSettlementId` (or the road network) to countryside `RuralSite.id` (`toSettlementId` is `-1`).
        "toRuralSiteId" opt to_rural_site_id: u32,
        "traffic" req traffic: RouteTraffic,
        "pinned" req pinned: bool,
        "lengthMeters" opt length_meters: f64,
        /// For a land route the railway upgraded (a station feeder made a cart road, or a road paved to
        /// keep up with rail), the surface it had without rail; switching rail off or rebuilding it puts
        /// that surface back. Absent on every other route (owner ruling 2026-11-19). Only `trail` or
        /// `unpaved-road`.
        "surfaceBeforeRail" opt surface_before_rail: LandRouteSurface,
    }
}

/// Key order of a rural spur road as `push-rural-route.ts` creates it.
pub const RURAL_ROUTE_KEY_ORDER: &[RouteKey] = &[
    RouteKey::id,
    RouteKey::medium,
    RouteKey::surface,
    RouteKey::cell_path,
    RouteKey::coordinates,
    RouteKey::length_meters,
    RouteKey::from_settlement_id,
    RouteKey::to_settlement_id,
    RouteKey::to_rural_site_id,
    RouteKey::traffic,
    RouteKey::pinned,
];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct River {
    pub id: u32,
    pub name: String,
    pub coordinates: Float32Array,
    pub discharge_at_vertex: Float32Array,
    pub mouth_waterbody_id: u32,
    pub pinned: bool,
}
