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
#[inline]
pub fn deg_to_rad(deg: f64) -> f64 {
    (deg * std::f64::consts::PI) / 180.0
}

/// `radToDeg`.
#[inline]
pub fn rad_to_deg(rad: f64) -> f64 {
    (rad * 180.0) / std::f64::consts::PI
}

/// `clampLat`.
#[inline]
pub fn clamp_lat(lat: f64) -> f64 {
    fmg_js::max(-MAX_MERCATOR_LAT, fmg_js::min(MAX_MERCATOR_LAT, lat))
}

/// `haversineMeters` (V8 `Math.sin` / `Math.cos` / `Math.asin`).
pub fn haversine_meters(lon1: f64, lat1: f64, lon2: f64, lat2: f64, radius_meters: f64) -> f64 {
    use fmg_js::math;
    let d_lat = deg_to_rad(lat2 - lat1);
    let d_lon = deg_to_rad(lon2 - lon1);
    let r_lat1 = deg_to_rad(lat1);
    let r_lat2 = deg_to_rad(lat2);
    let sin_lat = math::sin(d_lat / 2.0);
    let sin_lon = math::sin(d_lon / 2.0);
    let h = sin_lat * sin_lat + math::cos(r_lat1) * math::cos(r_lat2) * sin_lon * sin_lon;
    2.0 * radius_meters * math::asin(fmg_js::min(1.0, h.sqrt()))
}
