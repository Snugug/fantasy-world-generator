//! Port of packages/core/src/geo.ts.

use serde::{Deserialize, Serialize};

pub const EARTH_RADIUS_METERS: f64 = 6_371_008.8;
pub const MAX_MERCATOR_LAT: f64 = 85.0511287798066;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GeoBounds {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct TileCoord {
    pub z: u32,
    pub x: u32,
    pub y: u32,
}

/// `degToRad`.
pub fn deg_to_rad(deg: f64) -> f64 {
    (deg * std::f64::consts::PI) / 180.0
}

/// `radToDeg`.
pub fn rad_to_deg(rad: f64) -> f64 {
    (rad * 180.0) / std::f64::consts::PI
}

/// `clampLat`.
pub fn clamp_lat(lat: f64) -> f64 {
    fmg_js::max(-MAX_MERCATOR_LAT, fmg_js::min(MAX_MERCATOR_LAT, lat))
}
