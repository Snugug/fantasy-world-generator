//! Port of packages/core/src/world-state/compute-world-bounds.ts.

use crate::core::geo::GeoBounds;
use crate::core::ontology::WorldTone;
use fmg_js::{js_ordered_struct, js_string_enum};
use serde::{Deserialize, Serialize};

pub const PIN_ELEVATION: u16 = 1 << 0;
pub const PIN_CLIMATE: u16 = 1 << 1;
pub const PIN_BIOME: u16 = 1 << 2;
pub const PIN_POLITY: u16 = 1 << 3;
pub const PIN_CULTURE: u16 = 1 << 4;
pub const PIN_RELIGION: u16 = 1 << 5;
pub const PIN_LANGUAGE: u16 = 1 << 6;
pub const PIN_PROVINCE: u16 = 1 << 7;
pub const PIN_MUNICIPALITY: u16 = 1 << 8;
pub const PIN_RURAL_LAND_USE: u16 = 1 << 9;

pub const DEFAULT_TARGET_CELL_COUNT: u32 = 32_000;
pub const MIN_MAP_WIDTH_KM: f64 = 400.0;
pub const MAX_MAP_WIDTH_KM: f64 = 12_000.0;
pub const DEFAULT_MAP_WIDTH_KM: f64 = 3_200.0;

js_string_enum! {
    /// `LANDMASS_TEMPLATES` = `CANONICAL_LANDMASS_TEMPLATES` (the first 14), then `continent`,
    /// `inland-sea`.
    pub enum LandmassTemplate {
        Continents = "continents",
        OldWorld = "old-world",
        Pangea = "pangea",
        Archipelago = "archipelago",
        Shattered = "shattered",
        Fractious = "fractious",
        Mediterranean = "mediterranean",
        Peninsula = "peninsula",
        Isthmus = "isthmus",
        HighIsland = "high-island",
        LowIsland = "low-island",
        Volcano = "volcano",
        Atoll = "atoll",
        Taklamakan = "taklamakan",
        Continent = "continent",
        InlandSea = "inland-sea",
    }
}

js_string_enum! {
    /// `MAP_FORMAT_IDS`.
    pub enum MapFormatId {
        R16x9 = "16:9",
        R4x3 = "4:3",
        A4 = "a4",
        Letter = "letter",
    }
}

js_string_enum! {
    /// `MAP_ORIENTATIONS`.
    pub enum MapOrientation {
        Landscape = "landscape",
        Portrait = "portrait",
    }
}

js_string_enum! {
    /// `MAP_ASPECT_IDS`.
    pub enum MapAspectId {
        R16x9 = "16:9",
        R9x16 = "9:16",
        R4x3 = "4:3",
        R3x4 = "3:4",
        A4Landscape = "a4-landscape",
        A4Portrait = "a4-portrait",
        LetterLandscape = "letter-landscape",
        LetterPortrait = "letter-portrait",
    }
}

js_string_enum! {
    /// `CLIMATE_BAND_IDS`.
    pub enum ClimateBandId {
        Polar = "polar",
        Subarctic = "subarctic",
        Temperate = "temperate",
        Subtropical = "subtropical",
        Tropical = "tropical",
        Equatorial = "equatorial",
        TropicalSouth = "tropical-south",
        SubtropicalSouth = "subtropical-south",
        TemperateSouth = "temperate-south",
        Subantarctic = "subantarctic",
        PolarSouth = "polar-south",
    }
}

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

/// `GenerationParams`.
pub type GenerationParams = WorldGenerationParams;

/// `MapAspectPreset` (without the UI labels).
#[derive(Clone, Copy, Debug)]
pub struct MapAspectPreset {
    pub id: MapAspectId,
    pub format: MapFormatId,
    pub orientation: MapOrientation,
    /// Mercator width / height.
    pub ratio: f64,
}

pub const MAP_ASPECT_PRESETS: &[MapAspectPreset] = &[
    MapAspectPreset { id: MapAspectId::R16x9, format: MapFormatId::R16x9, orientation: MapOrientation::Landscape, ratio: 16.0 / 9.0 },
    MapAspectPreset { id: MapAspectId::R9x16, format: MapFormatId::R16x9, orientation: MapOrientation::Portrait, ratio: 9.0 / 16.0 },
    MapAspectPreset { id: MapAspectId::R4x3, format: MapFormatId::R4x3, orientation: MapOrientation::Landscape, ratio: 4.0 / 3.0 },
    MapAspectPreset { id: MapAspectId::R3x4, format: MapFormatId::R4x3, orientation: MapOrientation::Portrait, ratio: 3.0 / 4.0 },
    MapAspectPreset { id: MapAspectId::A4Landscape, format: MapFormatId::A4, orientation: MapOrientation::Landscape, ratio: std::f64::consts::SQRT_2 },
    MapAspectPreset { id: MapAspectId::A4Portrait, format: MapFormatId::A4, orientation: MapOrientation::Portrait, ratio: 1.0 / std::f64::consts::SQRT_2 },
    MapAspectPreset { id: MapAspectId::LetterLandscape, format: MapFormatId::Letter, orientation: MapOrientation::Landscape, ratio: 11.0 / 8.5 },
    MapAspectPreset { id: MapAspectId::LetterPortrait, format: MapFormatId::Letter, orientation: MapOrientation::Portrait, ratio: 8.5 / 11.0 },
];

pub fn get_format_landscape_ratio(format_id: MapFormatId) -> f64 {
    match format_id {
        MapFormatId::R16x9 => 16.0 / 9.0,
        MapFormatId::R4x3 => 4.0 / 3.0,
        MapFormatId::A4 => std::f64::consts::SQRT_2,
        MapFormatId::Letter => 11.0 / 8.5,
    }
}

pub fn resolve_aspect_id(format: MapFormatId, orientation: MapOrientation) -> MapAspectId {
    MAP_ASPECT_PRESETS
        .iter()
        .find(|p| p.format == format && p.orientation == orientation)
        .map(|p| p.id)
        .unwrap_or(MapAspectId::R16x9)
}

/// `decomposeAspectId(aspect)` → `(format, orientation)`.
pub fn decompose_aspect_id(aspect: MapAspectId) -> (MapFormatId, MapOrientation) {
    match MAP_ASPECT_PRESETS.iter().find(|p| p.id == aspect) {
        Some(p) => (p.format, p.orientation),
        None => (MapFormatId::R16x9, MapOrientation::Landscape),
    }
}

pub fn get_climate_band_center_lat(band: ClimateBandId) -> f64 {
    match band {
        ClimateBandId::Polar => 68.0,
        ClimateBandId::Subarctic => 57.0,
        ClimateBandId::Temperate => 41.0,
        ClimateBandId::Subtropical => 28.0,
        ClimateBandId::Tropical => 16.0,
        ClimateBandId::Equatorial => 0.0,
        ClimateBandId::TropicalSouth => -16.0,
        ClimateBandId::SubtropicalSouth => -28.0,
        ClimateBandId::TemperateSouth => -41.0,
        ClimateBandId::Subantarctic => -57.0,
        ClimateBandId::PolarSouth => -68.0,
    }
}

/// `MapAspectId | number`.
#[derive(Clone, Copy, Debug)]
pub enum AspectParam {
    Id(MapAspectId),
    Ratio(f64),
}

/// `WorldBoundsOptions`.
#[derive(Clone, Copy, Debug, Default)]
pub struct WorldBoundsOptions {
    pub aspect: Option<AspectParam>,
    pub map_width_km: Option<f64>,
    pub climate_band: Option<ClimateBandId>,
    pub center_lon: Option<f64>,
    pub center_lat: Option<f64>,
    pub planet_radius_meters: Option<f64>,
}

pub fn compute_world_bounds(options: WorldBoundsOptions) -> GeoBounds {
    use crate::core::geo::{deg_to_rad, lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat, EARTH_RADIUS_METERS};
    use fmg_js::{max, min, round};
    let aspect = options.aspect.unwrap_or(AspectParam::Id(MapAspectId::R16x9));
    let map_width_km = options.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let climate_band = options.climate_band.unwrap_or(ClimateBandId::Temperate);
    let center_lon = options.center_lon.unwrap_or(0.0);
    let planet_radius_meters = options.planet_radius_meters.unwrap_or(EARTH_RADIUS_METERS);

    let ratio = match aspect {
        AspectParam::Ratio(r) => max(0.25, min(4.0, r)),
        AspectParam::Id(id) => MAP_ASPECT_PRESETS.iter().find(|p| p.id == id).map(|p| p.ratio).unwrap_or(16.0 / 9.0),
    };

    let effective_lat = options.center_lat.unwrap_or_else(|| get_climate_band_center_lat(climate_band));
    let clamped_width_km = max(MIN_MAP_WIDTH_KM, min(MAX_MAP_WIDTH_KM, map_width_km));

    let parallel_circumference_meters =
        2.0 * std::f64::consts::PI * planet_radius_meters * max(0.24, fmg_js::math::cos(deg_to_rad(effective_lat)));
    let raw_span_nx = (clamped_width_km * 1000.0) / parallel_circumference_meters;
    let raw_span_ny = raw_span_nx / ratio;

    let max_span_nx = 0.90;
    let max_span_ny = 0.72;
    let clamp_scale = fmg_js::min_n(&[1.0, max_span_nx / raw_span_nx, max_span_ny / raw_span_ny]);
    let span_nx = raw_span_nx * clamp_scale;
    let span_ny = raw_span_ny * clamp_scale;

    let [cx, raw_cy] = lon_lat_to_mercator_normalized(center_lon, effective_lat);
    let min_allowed_cy = 0.09 + span_ny * 0.5;
    let max_allowed_cy = 0.91 - span_ny * 0.5;
    let cy = max(min_allowed_cy, min(max_allowed_cy, raw_cy));

    let [min_lon, max_lat] = mercator_normalized_to_lon_lat(cx - span_nx * 0.5, cy - span_ny * 0.5);
    let [max_lon, min_lat] = mercator_normalized_to_lon_lat(cx + span_nx * 0.5, cy + span_ny * 0.5);
    GeoBounds {
        min_lon: round(min_lon * 1000.0) / 1000.0,
        min_lat: round(min_lat * 1000.0) / 1000.0,
        max_lon: round(max_lon * 1000.0) / 1000.0,
        max_lat: round(max_lat * 1000.0) / 1000.0,
    }
}

pub fn compute_bounds_for_aspect(aspect: AspectParam, center_lon: f64, center_lat: f64) -> GeoBounds {
    use crate::core::geo::{lon_lat_to_mercator_normalized, mercator_normalized_to_lon_lat};
    use fmg_js::{max, min, round};
    let ratio = match aspect {
        AspectParam::Ratio(r) => max(0.25, min(4.0, r)),
        AspectParam::Id(id) => MAP_ASPECT_PRESETS.iter().find(|p| p.id == id).map(|p| p.ratio).unwrap_or(16.0 / 9.0),
    };
    let base_mercator_area = 0.015625;
    let span_nx = (base_mercator_area * ratio).sqrt();
    let span_ny = (base_mercator_area / ratio).sqrt();
    let [cx, cy] = lon_lat_to_mercator_normalized(center_lon, center_lat);
    let [min_lon, max_lat] = mercator_normalized_to_lon_lat(cx - span_nx * 0.5, cy - span_ny * 0.5);
    let [max_lon, min_lat] = mercator_normalized_to_lon_lat(cx + span_nx * 0.5, cy + span_ny * 0.5);
    GeoBounds {
        min_lon: round(min_lon * 1000.0) / 1000.0,
        min_lat: round(min_lat * 1000.0) / 1000.0,
        max_lon: round(max_lon * 1000.0) / 1000.0,
        max_lat: round(max_lat * 1000.0) / 1000.0,
    }
}
