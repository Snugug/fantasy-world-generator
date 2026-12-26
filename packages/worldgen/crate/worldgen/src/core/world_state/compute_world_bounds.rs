//! Compute world bounds (`MapAspectPreset`, `AspectParam`, `get_format_landscape_ratio`, `resolve_aspect_id`) for world state.

use crate::core::geo::GeoBounds;
use crate::string_enum;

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

string_enum! {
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

string_enum! {
    /// `MAP_FORMAT_IDS`.
    pub enum MapFormatId {
        R16x9 = "16:9",
        R4x3 = "4:3",
        A4 = "a4",
        Letter = "letter",
    }
}

string_enum! {
    /// `MAP_ORIENTATIONS`.
    pub enum MapOrientation {
        Landscape = "landscape",
        Portrait = "portrait",
    }
}

string_enum! {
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

string_enum! {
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
        let aspect = options.aspect.unwrap_or(AspectParam::Id(MapAspectId::R16x9));
    let map_width_km = options.map_width_km.unwrap_or(DEFAULT_MAP_WIDTH_KM);
    let climate_band = options.climate_band.unwrap_or(ClimateBandId::Temperate);
    let center_lon = options.center_lon.unwrap_or(0.0);
    let planet_radius_meters = options.planet_radius_meters.unwrap_or(EARTH_RADIUS_METERS);

    let ratio = match aspect {
        AspectParam::Ratio(r) => crate::math::clamp_nan_hi(r, 0.25, 4.0),
        AspectParam::Id(id) => MAP_ASPECT_PRESETS.iter().find(|p| p.id == id).map(|p| p.ratio).unwrap_or(16.0 / 9.0),
    };

    let effective_lat = options.center_lat.unwrap_or_else(|| get_climate_band_center_lat(climate_band));
    let clamped_width_km = crate::math::clamp_nan_hi(map_width_km, MIN_MAP_WIDTH_KM, MAX_MAP_WIDTH_KM);

    let parallel_circumference_meters =
        2.0 * std::f64::consts::PI * planet_radius_meters * f64::max(0.24, f64::cos(deg_to_rad(effective_lat)));
    // `map_width_km` always specifies the sheet's long edge (width in landscape, height in portrait)
    // so rotating a sheet preserves its exact physical dimensions and area.
    let long_span = (clamped_width_km * 1000.0) / parallel_circumference_meters;
    let (raw_span_nx, raw_span_ny) = if ratio >= 1.0 {
        (long_span, long_span / ratio)
    } else {
        (long_span * ratio, long_span)
    };

    let max_span_nx = 0.90;
    let max_span_ny = 0.72;
    let clamp_scale = [1.0, max_span_nx / raw_span_nx, max_span_ny / raw_span_ny].iter().copied().fold(f64::INFINITY, f64::min);
    let span_nx = raw_span_nx * clamp_scale;
    let span_ny = raw_span_ny * clamp_scale;

    let [cx, raw_cy] = lon_lat_to_mercator_normalized(center_lon, effective_lat);
    let min_allowed_cy = 0.09 + span_ny * 0.5;
    let max_allowed_cy = 0.91 - span_ny * 0.5;
    let cy = f64::max(min_allowed_cy, f64::min(max_allowed_cy, raw_cy));

    let [min_lon, max_lat] = mercator_normalized_to_lon_lat(cx - span_nx * 0.5, cy - span_ny * 0.5);
    let [max_lon, min_lat] = mercator_normalized_to_lon_lat(cx + span_nx * 0.5, cy + span_ny * 0.5);
    GeoBounds {
        min_lon: (min_lon * 1000.0).round() / 1000.0,
        min_lat: (min_lat * 1000.0).round() / 1000.0,
        max_lon: (max_lon * 1000.0).round() / 1000.0,
        max_lat: (max_lat * 1000.0).round() / 1000.0,
    }
}

