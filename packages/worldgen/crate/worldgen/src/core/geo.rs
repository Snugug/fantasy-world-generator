//! Spherical geometry, Mercator projection, and geographic distance helpers.

use serde::{Deserialize, Serialize};

pub const EARTH_RADIUS_METERS: f64 = 6_371_008.8;
pub const MAX_MERCATOR_LAT: f64 = 85.0511287798066;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GeoBounds {
    pub min_lon: f64,
    pub min_lat: f64,
    pub max_lon: f64,
    pub max_lat: f64,
}

pub fn deg_to_rad(deg: f64) -> f64 {
    (deg * std::f64::consts::PI) / 180.0
}

pub fn rad_to_deg(rad: f64) -> f64 {
    (rad * 180.0) / std::f64::consts::PI
}

pub fn clamp_lat(lat: f64) -> f64 {
    crate::math::clamp_nan_hi(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT)
}

/// `haversineMeters(lon1, lat1, lon2, lat2, radiusMeters = EARTH_RADIUS_METERS)`.
pub fn haversine_meters(lon1: f64, lat1: f64, lon2: f64, lat2: f64, radius_meters: f64) -> f64 {
    let d_lat = deg_to_rad(lat2 - lat1);
    let d_lon = deg_to_rad(lon2 - lon1);
    let r_lat1 = deg_to_rad(lat1);
    let r_lat2 = deg_to_rad(lat2);
    let sin_lat = f64::sin(d_lat / 2.0);
    let sin_lon = f64::sin(d_lon / 2.0);
    let h = sin_lat * sin_lat + f64::cos(r_lat1) * f64::cos(r_lat2) * sin_lon * sin_lon;
    2.0 * radius_meters * f64::asin(f64::min(1.0, h.sqrt()))
}

/// `offsetLonLatMeters(lon, lat, eastMeters, northMeters, radiusMeters = EARTH_RADIUS_METERS)`.
pub fn offset_lon_lat_meters(lon: f64, lat: f64, east_meters: f64, north_meters: f64, radius_meters: f64) -> [f64; 2] {
    let d_lat = rad_to_deg(north_meters / radius_meters);
    let cos_lat = f64::max(1e-6, f64::cos(deg_to_rad(lat)));
    let d_lon = rad_to_deg(east_meters / (radius_meters * cos_lat));
    [lon + d_lon, clamp_lat(lat + d_lat)]
}

pub fn lon_lat_to_mercator_normalized(lon: f64, lat: f64) -> [f64; 2] {
    let x = (lon + 180.0) / 360.0;
    let sin_lat = f64::sin(deg_to_rad(clamp_lat(lat)));
    let y = 0.5 - f64::ln((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * std::f64::consts::PI);
    [x, y]
}

pub fn mercator_normalized_to_lon_lat(nx: f64, ny: f64) -> [f64; 2] {
    let lon = nx * 360.0 - 180.0;
    let n = std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny;
    let lat = rad_to_deg(f64::atan(f64::sinh(n)));
    [lon, lat]
}

/// A lower bound on `haversine_meters(lon1, lat1, lon2, lat2,
/// radius_meters)` from the latitudes alone, so a caller can skip computing a distance that cannot beat its best.
///
/// With both latitudes in [-90, 90] the cosines are >= 0, so `h >= sin_lat * sin_lat` and the
/// result is >= `2R f64::asin(|f64::sin(d_lat / 2)|)` = `R |d_lat|` up to a few ulps of rounding in
/// `sin`, `sqrt` and `asin`; the 1e-6 relative margin covers those many times over.
/// Returns 0 (no bound) for latitudes out of range, or any input NaN or infinite.
pub fn haversine_lat_lower_bound_meters(lon1: f64, lat1: f64, lon2: f64, lat2: f64, radius_meters: f64) -> f64 {
    if !(lat1.abs() <= 90.0 && lat2.abs() <= 90.0 && lon1.is_finite() && lon2.is_finite() && radius_meters.is_finite() && radius_meters >= 0.0) {
        return 0.0;
    }
    let d_lat = deg_to_rad(lat2 - lat1).abs();
    if d_lat > std::f64::consts::PI || d_lat.is_nan() {
        return 0.0;
    }
    radius_meters * d_lat * (1.0 - 1e-6)
}

/// The haversine length in metres of each segment of a flat `[lon0, lat0, lon1, lat1, ...]` line.
pub fn flat_line_segment_meters(coords: &[f32], radius_meters: f64) -> impl Iterator<Item = f64> + '_ {
    coords
        .windows(4)
        .step_by(2)
        .map(move |s| haversine_meters(s[0] as f64, s[1] as f64, s[2] as f64, s[3] as f64, radius_meters))
}

/// The length in metres of a flat `[lon0, lat0, ...]` line, its segments summed from the start.
pub fn flat_line_meters(coords: &[f32], radius_meters: f64) -> f64 {
    flat_line_segment_meters(coords, radius_meters).fold(0.0, |m, s| m + s)
}

/// The length in kilometres of a flat `[lon0, lat0, ...]` line, each segment's kilometres summed
/// from the start.
pub fn flat_line_km(coords: &[f32], radius_meters: f64) -> f64 {
    flat_line_segment_meters(coords, radius_meters).fold(0.0, |km, s| km + s / 1000.0)
}
