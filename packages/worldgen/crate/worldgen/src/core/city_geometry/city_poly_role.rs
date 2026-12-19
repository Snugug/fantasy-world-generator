//! City poly role types (`CityWardPolygon`, `CityGroundArea`, `CityWaterArea`, `CityWaterLine`) for city geometry.

use crate::core::ontology::{InstitutionKind, InstitutionScale, TradeGood, UrbanDensity, WallMaterial, WardLandUse, WealthStratum};
use fmg_js::js_string_enum;
use fmg_js::jsb::Int16Array;
use serde::{Deserialize, Serialize};

/// 0.25 m per quantized integer unit.
pub const CITY_METER_SCALE: f64 = 4.0;
pub const CITY_MAX_QUANTIZED: f64 = 32767.0;

js_string_enum! {
    pub enum CityGroundKind {
        UrbanPad = "urban-pad",
        Block = "block",
        Plaza = "plaza",
        Park = "park",
        Garden = "garden",
        Field = "field",
        Terrace = "terrace",
        CanopyZone = "canopy-zone",
        Platform = "platform",
        Pasture = "pasture",
        Orchard = "orchard",
        Paddy = "paddy",
        QuarryPit = "quarry-pit",
        SaltPan = "salt-pan",
        IndustrialYard = "industrial-yard",
    }
}

js_string_enum! {
    pub enum CityWaterKind {
        Canal = "canal",
        Moat = "moat",
        Baray = "baray",
        Pond = "pond",
        TidalPool = "tidal-pool",
        Quay = "quay",
        Aqueduct = "aqueduct",
        Stepwell = "stepwell",
    }
}

js_string_enum! {
    pub enum CityStreetTier {
        Arterial = "arterial",
        Secondary = "secondary",
        Alley = "alley",
        Bridge = "bridge",
        CanopyWalk = "canopy-walk",
        Subterranean = "subterranean",
        Causeway = "causeway",
        RailSpur = "rail-spur",
    }
}

js_string_enum! {
    pub enum CityBuildingKind {
        Residential = "residential",
        Commercial = "commercial",
        Workshop = "workshop",
        Warehouse = "warehouse",
        Dock = "dock",
        Tent = "tent",
        Burrow = "burrow",
        CanopyDeck = "canopy-deck",
        HiveCell = "hive-cell",
        FloraPod = "flora-pod",
        ClockworkModule = "clockwork-module",
        Shrine = "shrine",
        Barn = "barn",
        Granary = "granary",
        Mill = "mill",
        Smithy = "smithy",
        Bakery = "bakery",
        Brewery = "brewery",
        Tannery = "tannery",
        Kiln = "kiln",
        Smelter = "smelter",
        MineHead = "mine-head",
        Sawmill = "sawmill",
    }
}

js_string_enum! {
    pub enum CityLandmarkPartRole {
        Plinth = "plinth",
        Main = "main",
        Wing = "wing",
        Courtyard = "courtyard",
        Tower = "tower",
        Dome = "dome",
        Precinct = "precinct",
        Water = "water",
        Track = "track",
        Subterranean = "subterranean",
    }
}

js_string_enum! {
    pub enum CityFortNodeKind {
        Tower = "tower",
        Bastion = "bastion",
        Gatehouse = "gatehouse",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityWardPolygon {
    pub ward_id: String,
    pub name: String,
    pub land_use: WardLandUse,
    pub wealth: WealthStratum,
    pub density: UrbanDensity,
    pub enclosure_rank: u32,
    pub ring: Int16Array,
    pub centroid: [f64; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
}

/// The `?:` string fields are created as `undefined` when there is nothing to say (absent: `None`,
/// `undefined`: `Some(None)`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityGroundArea {
    pub id: u32,
    pub kind: CityGroundKind,
    pub ward_id: String,
    pub ring: Int16Array,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub tone: u32,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
    /// Optional specific crop, orchard, livestock, or mine name (e.g., "Winter Wheat", "Apple Orchard", "Iron Mine").
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub detail_label: Option<Option<String>>,
    /// Optional parcel form / subtype shown in inspector kicker (e.g., "Open-field strip", "Market garden", "Draft paddock").
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub parcel_form: Option<Option<String>>,
    /// Optional primary trade good produced on this parcel (e.g., `'fruit'`, `'grain'`, `'dairy'`, `'olive-oil'`, `'gems'`).
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub produce_good: Option<Option<TradeGood>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityWaterArea {
    pub id: u32,
    pub kind: CityWaterKind,
    pub ring: Int16Array,
    /// Absent (`None`), `undefined` (`Some(None)`) or holes.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub min_zoom: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityWaterLine {
    pub id: u32,
    pub kind: CityWaterKind,
    pub coords: Int16Array,
    pub width_meters: f64,
    pub min_zoom: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityStreetSegment {
    pub id: u32,
    pub tier: CityStreetTier,
    pub coords: Int16Array,
    pub width_meters: f64,
    pub min_zoom: u32,
    /// Drawn over a railway the street crosses (owner 2026-11-25), above the rail layers: 'bridge' a
    /// road bridge's deck, 'level' the street's surface over a level crossing, 'rails' a rail laid
    /// through that surface. `tier` is the street carried; the street itself runs on beneath.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rail_crossing: Option<CityRailCrossing>,
    /// A station's freight branch or goods depot track (rail-spur): drawn at every city zoom, never faded with the station's own tracks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub freight: Option<bool>,
    /// The deck of a railway bridge (rail-spur, with `freight`): a freight branch's river crossing
    /// (core rail-stations.ts rule 9d), drawn beneath the track it carries, with parapets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rail_bridge: Option<bool>,
}

js_string_enum! {
    /// How a street crosses a railway (CityStreetSegment.railCrossing).
    pub enum CityRailCrossing {
        Bridge = "bridge",
        Level = "level",
        Rails = "rails",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityWallSegment {
    pub id: u32,
    pub coords: Int16Array,
    pub material: WallMaterial,
    pub thickness_meters: f64,
    pub enclosure_rank: u32,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ruined: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityFortNode {
    pub id: u32,
    pub kind: CityFortNodeKind,
    pub material: WallMaterial,
    pub ring: Int16Array,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ruined: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityBuildingFootprint {
    pub id: u32,
    pub ward_id: String,
    pub kind: CityBuildingKind,
    pub ring: Int16Array,
    /// Absent (`None`), `undefined` (`Some(None)`) or holes.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub roof_tone: u32,
    /// `1 | 2 | 3`.
    pub height_class: u8,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityLandmarkPart {
    pub ring: Int16Array,
    /// Absent (`None`), `undefined` (`Some(None)`) or holes.
    #[serde(default, skip_serializing_if = "Option::is_none", with = "fmg_js::jsb::field::absent_or_undef")]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub role: CityLandmarkPartRole,
    pub roof_tone: u32,
    /// `1 | 2 | 3 | 4`.
    pub height_class: u8,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityLandmarkFeature {
    pub id: u32,
    pub institution_id: String,
    pub ward_id: String,
    pub kind: InstitutionKind,
    pub localized_label: String,
    pub scale: InstitutionScale,
    pub parts: Vec<CityLandmarkPart>,
    pub centroid: [f64; 2],
    pub bounds_meters: [f64; 4],
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ruined: Option<bool>,
}
