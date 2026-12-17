//! Generation parameter types: the settlement count, transport technology and the world generation
//! parameters and overrides.

use super::*;
use crate::core::geo::GeoBounds;
use crate::core::ontology::WorldTone;
use fmg_js::{js_ordered_struct, js_string_enum};
use serde::{Deserialize, Serialize};

/// `number | 'auto'`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SettlementCountParam {
    Count(f64),
    Auto,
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

js_string_enum! {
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

js_ordered_struct! {
    /// `Partial<TransportTechParams>` (in `WorldGenerationOverrides`): keys in the caller's order.
    #[derive(Clone, Debug, PartialEq, Default)]
    pub struct TransportTechOverrides keys TransportTechOverridesKey {
        "rail" opt rail: bool,
        "airship" opt airship: bool,
        "teleportation" opt teleportation: bool,
        "railTunnels" opt rail_tunnels: bool,
        "railMaturity" opt rail_maturity: f64,
    }
}

js_ordered_struct! {
    /// Overrides for generation parameters; a partial `transportTech` keeps the other defaults.
    /// Keys are in the caller's order (it decides the key order of `WorldGenerationParams`).
    #[derive(Clone, Debug, PartialEq, Default)]
    pub struct WorldGenerationOverrides keys WorldGenerationOverridesKey {
        "targetCellCount" opt target_cell_count: u32,
        "template" opt template: LandmassTemplate,
        "aspectPreset" opt aspect_preset: MapAspectId,
        "formatId" opt format_id: MapFormatId,
        "orientation" opt orientation: MapOrientation,
        /// Any number; `createDefaultGenerationParams` normalises it to 0..3.
        "rotationQuarterTurns" opt rotation_quarter_turns: f64,
        "mapWidthKm" opt map_width_km: f64,
        "climateBand" opt climate_band: ClimateBandId,
        "temperatureOffsetC" opt temperature_offset_c: f64,
        "bounds" opt bounds: GeoBounds,
        "polityCount" opt polity_count: u32,
        "settlementCount" opt settlement_count: SettlementCountParam,
        "worldTone" opt world_tone: WorldTone,
        "transportTech" opt transport_tech: TransportTechOverrides,
        "seaLevelOffsetMeters" opt sea_level_offset_meters: f64,
        "rainfallMultiplier" opt rainfall_multiplier: f64,
    }
}

js_ordered_struct! {
    /// Generation parameters. `createDefaultGenerationParams` builds them as
    /// `{ defaults..., ...overrides, worldTone, transportTech, aspectPreset, ... bounds }`, so an
    /// override key that is not one of the first six defaults comes before `worldTone` (e.g.
    /// `formatId, orientation` for an a4-portrait world): the key order depends on the overrides.
    /// Declaration order is the order with no such overrides.
    #[derive(Clone, Debug, PartialEq)]
    pub struct WorldGenerationParams keys WorldGenerationParamsKey {
        "targetCellCount" req target_cell_count: u32,
        "template" req template: LandmassTemplate,
        "polityCount" req polity_count: u32,
        "settlementCount" req settlement_count: SettlementCountParam,
        "seaLevelOffsetMeters" req sea_level_offset_meters: f64,
        "rainfallMultiplier" req rainfall_multiplier: f64,
        "worldTone" opt world_tone: WorldTone,
        "transportTech" req transport_tech: TransportTechParams,
        "aspectPreset" opt aspect_preset: MapAspectId,
        "formatId" opt format_id: MapFormatId,
        "orientation" opt orientation: MapOrientation,
        /// `0 | 1 | 2 | 3`.
        "rotationQuarterTurns" opt rotation_quarter_turns: u8,
        "mapWidthKm" opt map_width_km: f64,
        "climateBand" opt climate_band: ClimateBandId,
        "temperatureOffsetC" opt temperature_offset_c: f64,
        "bounds" req bounds: GeoBounds,
    }
}
