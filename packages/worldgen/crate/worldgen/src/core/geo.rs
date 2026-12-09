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

pub fn deg_to_rad(deg: f64) -> f64 {
    (deg * std::f64::consts::PI) / 180.0
}

pub fn rad_to_deg(rad: f64) -> f64 {
    (rad * 180.0) / std::f64::consts::PI
}

pub fn clamp_lat(lat: f64) -> f64 {
    fmg_js::max(-MAX_MERCATOR_LAT, fmg_js::min(MAX_MERCATOR_LAT, lat))
}

/// `haversineMeters(lon1, lat1, lon2, lat2, radiusMeters = EARTH_RADIUS_METERS)`.
pub fn haversine_meters(lon1: f64, lat1: f64, lon2: f64, lat2: f64, radius_meters: f64) -> f64 {
    use fmg_js::math::{asin, cos, sin};
    let d_lat = deg_to_rad(lat2 - lat1);
    let d_lon = deg_to_rad(lon2 - lon1);
    let r_lat1 = deg_to_rad(lat1);
    let r_lat2 = deg_to_rad(lat2);
    let sin_lat = sin(d_lat / 2.0);
    let sin_lon = sin(d_lon / 2.0);
    let h = sin_lat * sin_lat + cos(r_lat1) * cos(r_lat2) * sin_lon * sin_lon;
    2.0 * radius_meters * asin(fmg_js::min(1.0, h.sqrt()))
}

/// `offsetLonLatMeters(lon, lat, eastMeters, northMeters, radiusMeters = EARTH_RADIUS_METERS)`.
pub fn offset_lon_lat_meters(lon: f64, lat: f64, east_meters: f64, north_meters: f64, radius_meters: f64) -> [f64; 2] {
    let d_lat = rad_to_deg(north_meters / radius_meters);
    let cos_lat = fmg_js::max(1e-6, fmg_js::math::cos(deg_to_rad(lat)));
    let d_lon = rad_to_deg(east_meters / (radius_meters * cos_lat));
    [lon + d_lon, clamp_lat(lat + d_lat)]
}

pub fn lon_lat_to_mercator_normalized(lon: f64, lat: f64) -> [f64; 2] {
    let x = (lon + 180.0) / 360.0;
    let sin_lat = fmg_js::math::sin(deg_to_rad(clamp_lat(lat)));
    let y = 0.5 - fmg_js::math::log((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * std::f64::consts::PI);
    [x, y]
}

pub fn mercator_normalized_to_lon_lat(nx: f64, ny: f64) -> [f64; 2] {
    use fmg_js::math::{atan, exp};
    let lon = nx * 360.0 - 180.0;
    let n = std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny;
    let lat = rad_to_deg(atan(0.5 * (exp(n) - exp(-n))));
    [lon, lat]
}

pub fn lon_lat_to_tile_xy(lon: f64, lat: f64, z: u32) -> TileCoord {
    let scale = fmg_js::math::pow(2.0, z as f64);
    let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
    let x = fmg_js::min(scale - 1.0, fmg_js::max(0.0, (nx * scale).floor()));
    let y = fmg_js::min(scale - 1.0, fmg_js::max(0.0, (ny * scale).floor()));
    TileCoord { z, x: x as u32, y: y as u32 }
}

pub fn tile_xy_to_bounds(coord: TileCoord) -> GeoBounds {
    let scale = fmg_js::math::pow(2.0, coord.z as f64);
    let [min_lon, max_lat] = mercator_normalized_to_lon_lat(coord.x as f64 / scale, coord.y as f64 / scale);
    let [max_lon, min_lat] = mercator_normalized_to_lon_lat((coord.x as f64 + 1.0) / scale, (coord.y as f64 + 1.0) / scale);
    GeoBounds { min_lon, min_lat, max_lon, max_lat }
}

/// `lonLatToTileLocal(lon, lat, coord, extent = 4096)`.
pub fn lon_lat_to_tile_local(lon: f64, lat: f64, coord: TileCoord, extent: f64) -> [f64; 2] {
    let scale = fmg_js::math::pow(2.0, coord.z as f64);
    let [nx, ny] = lon_lat_to_mercator_normalized(lon, lat);
    let lx = (nx * scale - coord.x as f64) * extent;
    let ly = (ny * scale - coord.y as f64) * extent;
    [lx, ly]
}
