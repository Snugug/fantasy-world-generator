//! City poly role types (`CityWardPolygon`, `CityGroundArea`, `CityWaterArea`, `CityWaterLine`) for city geometry.

use crate::core::ontology::{InstitutionKind, InstitutionScale, TradeGood, UrbanDensity, WallMaterial, WardLandUse, WealthStratum};
use crate::string_enum;
use crate::jsb::Int16Array;
use serde::{Deserialize, Serialize};

/// 0.25 m per quantized integer unit.
pub const CITY_METER_SCALE: f64 = 4.0;
pub const CITY_MAX_QUANTIZED: f64 = 32767.0;

string_enum! {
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

string_enum! {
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

string_enum! {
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

string_enum! {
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

string_enum! {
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

string_enum! {
    pub enum CityFortNodeKind {
        Tower = "tower",
        Bastion = "bastion",
        Gatehouse = "gatehouse",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub style_index: Option<u32>,
}

/// The `?:` string fields are created as `undefined` when there is nothing to say (absent: `None`,
/// `undefined`: `Some(None)`).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityGroundArea {
    pub id: u32,
    pub kind: CityGroundKind,
    pub ward_id: String,
    pub ring: Int16Array,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "Int16Array[]"))]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub tone: u32,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "string"))]
    pub detail_label: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "string"))]
    pub parcel_form: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "TradeGood"))]
    pub produce_good: Option<Option<TradeGood>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityWaterArea {
    pub id: u32,
    pub kind: CityWaterKind,
    pub ring: Int16Array,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "Int16Array[]"))]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub min_zoom: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityWaterLine {
    pub id: u32,
    pub kind: CityWaterKind,
    pub coords: Int16Array,
    pub width_meters: f64,
    pub min_zoom: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityStreetSegment {
    pub id: u32,
    pub tier: CityStreetTier,
    pub coords: Int16Array,
    pub width_meters: f64,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail_crossing: Option<CityRailCrossing>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub freight: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail_bridge: Option<bool>,
}

string_enum! {
    /// How a street crosses a railway (CityStreetSegment.railCrossing).
    pub enum CityRailCrossing {
        Bridge = "bridge",
        Level = "level",
        Rails = "rails",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityWallSegment {
    pub id: u32,
    pub coords: Int16Array,
    pub material: WallMaterial,
    pub thickness_meters: f64,
    pub enclosure_rank: u32,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub ruined: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityFortNode {
    pub id: u32,
    pub kind: CityFortNodeKind,
    pub material: WallMaterial,
    pub ring: Int16Array,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub ruined: Option<bool>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityBuildingFootprint {
    pub id: u32,
    pub ward_id: String,
    pub kind: CityBuildingKind,
    pub ring: Int16Array,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "Int16Array[]"))]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub roof_tone: u32,
    #[cfg_attr(feature = "ts-export", ts(type = "1 | 2 | 3"))]
    pub height_class: u8,
    pub min_zoom: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub style_index: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityLandmarkPart {
    pub ring: Int16Array,
    #[serde(default, skip_serializing_if = "Option::is_none", with = "crate::jsb::field::absent_or_undef")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "Int16Array[]"))]
    pub holes: Option<Option<Vec<Int16Array>>>,
    pub role: CityLandmarkPartRole,
    pub roof_tone: u32,
    #[cfg_attr(feature = "ts-export", ts(type = "1 | 2 | 3 | 4"))]
    pub height_class: u8,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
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
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub ruined: Option<bool>,
}
