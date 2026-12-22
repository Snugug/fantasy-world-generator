//! Generation parameter types: the settlement count, transport technology and the world generation
//! parameters and overrides.

use super::*;
use crate::core::geo::GeoBounds;
use crate::core::ontology::WorldTone;
use crate::string_enum;
use serde::{Deserialize, Serialize};

/// `number | 'auto'`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SettlementCountParam {
    Count(f64),
    Auto,
}

#[cfg(feature = "ts-export")]
impl ts_rs::TS for SettlementCountParam {
    type WithoutGenerics = Self;
    type OptionInnerType = Self;
    fn ident(_cfg: &ts_rs::Config) -> String {
        "SettlementCountParam".to_owned()
    }
    fn name(_cfg: &ts_rs::Config) -> String {
        "SettlementCountParam".to_owned()
    }
    fn inline(_cfg: &ts_rs::Config) -> String {
        "number | \"auto\"".to_owned()
    }
    fn decl(_cfg: &ts_rs::Config) -> String {
        "type SettlementCountParam = number | \"auto\";".to_owned()
    }
}

impl Serialize for SettlementCountParam {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            SettlementCountParam::Count(n) => s.serialize_f64(*n),
            SettlementCountParam::Auto => s.serialize_str("auto"),
        }
    }
}

impl<'de> Deserialize<'de> for SettlementCountParam {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl serde::de::Visitor<'_> for V {
            type Value = SettlementCountParam;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
                f.write_str("a number or 'auto'")
            }
            fn visit_f64<E: serde::de::Error>(self, n: f64) -> Result<Self::Value, E> {
                Ok(SettlementCountParam::Count(n))
            }
            fn visit_str<E: serde::de::Error>(self, s: &str) -> Result<Self::Value, E> {
                if s == "auto" {
                    Ok(SettlementCountParam::Auto)
                } else {
                    Err(E::invalid_value(serde::de::Unexpected::Str(s), &self))
                }
            }
        }
        d.deserialize_any(V)
    }
}

/// Always built as `{ ...DEFAULT_TRANSPORT_TECH, ...overrides.transportTech }`, so its keys are in
/// this order.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TransportTechParams {
    pub rail: bool,
    pub airship: bool,
    pub teleportation: bool,
    /// Whether a railway may tunnel through ground too steep to climb in the open.
    pub rail_tunnels: bool,
    /// How far the railway age has run, 0 (rail is new) to 1 (mature). It sets how much main-line
    /// rail a polity has against its paved road, and how long a tunnel can be.
    pub rail_maturity: f64,
}

pub const DEFAULT_TRANSPORT_TECH: TransportTechParams =
    TransportTechParams { rail: true, airship: true, teleportation: true, rail_tunnels: true, rail_maturity: 0.5 };

string_enum! {
    /// `TRAVEL_MODES`: the ways of travel whose speed the world knows, slowest surface first.
    pub enum TravelMode {
        Sea = "sea",
        River = "river",
        Trail = "trail",
        UnpavedRoad = "unpaved-road",
        PavedRoad = "paved-road",
        Rail = "rail",
        Airship = "airship",
    }
}

/// Partial overrides for `TransportTechParams`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct TransportTechOverrides {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub airship: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub teleportation: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail_tunnels: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rail_maturity: Option<f64>,
}

/// Overrides for generation parameters; a partial `transportTech` keeps the other defaults.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorldGenerationOverrides {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub target_cell_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub template: Option<LandmassTemplate>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub aspect_preset: Option<MapAspectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub format_id: Option<MapFormatId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub landmass_orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rotation_quarter_turns: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub flip_horizontal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub flip_vertical: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub map_width_km: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub climate_band: Option<ClimateBandId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub temperature_offset_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub bounds: Option<GeoBounds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub polity_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub settlement_count: Option<SettlementCountParam>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub world_tone: Option<WorldTone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub transport_tech: Option<TransportTechOverrides>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub sea_level_offset_meters: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub rainfall_multiplier: Option<f64>,
}

/// Resolved world generation parameters.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorldGenerationParams {
    pub target_cell_count: u32,
    pub template: LandmassTemplate,
    pub polity_count: u32,
    pub settlement_count: SettlementCountParam,
    pub sea_level_offset_meters: f64,
    pub rainfall_multiplier: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub world_tone: Option<WorldTone>,
    pub transport_tech: TransportTechParams,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub aspect_preset: Option<MapAspectId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub format_id: Option<MapFormatId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub landmass_orientation: Option<MapOrientation>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional, type = "0 | 1 | 2 | 3"))]
    pub rotation_quarter_turns: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub flip_horizontal: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub flip_vertical: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub map_width_km: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub climate_band: Option<ClimateBandId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-export", ts(optional))]
    pub temperature_offset_c: Option<f64>,
    pub bounds: GeoBounds,
}
