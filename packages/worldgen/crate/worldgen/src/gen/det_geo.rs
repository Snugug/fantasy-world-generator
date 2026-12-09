//! Port of packages/generator/src/det-geo.ts.
//!
//! Engine-independent equivalents of the core geo helpers, built on `det_math`.

use super::det_math::{det_asin, det_atan, det_cos, det_log, det_sin, det_sinh};
use crate::core::geo::{clamp_lat, deg_to_rad, rad_to_deg};
use std::f64::consts::PI;

/// `haversineMeters` (det-math version).
pub fn haversine_meters(lon1: f64, lat1: f64, lon2: f64, lat2: f64, radius_meters: f64) -> f64 {
    let d_lat = deg_to_rad(lat2 - lat1);
    let d_lon = deg_to_rad(lon2 - lon1);
    let r_lat1 = deg_to_rad(lat1);
    let r_lat2 = deg_to_rad(lat2);
    let sin_lat = det_sin(d_lat / 2.0);
    let sin_lon = det_sin(d_lon / 2.0);
    let h = sin_lat * sin_lat + det_cos(r_lat1) * det_cos(r_lat2) * sin_lon * sin_lon;
    2.0 * radius_meters * det_asin(fmg_js::min(1.0, h.sqrt()))
}

/// Not a port of a TS function: a lower bound on `haversine_meters(lon1, lat1, lon2, lat2,
/// radius_meters)` from the latitudes alone, so a caller can skip computing a distance that cannot beat its best.
///
/// With both latitudes in [-90, 90] the cosines are >= 0, so `h >= sin_lat * sin_lat` and the
/// result is >= `2R asin(|sin(d_lat / 2)|)` = `R |d_lat|` up to a few ulps of rounding in
/// `det_sin`, `sqrt` and `det_asin`; the 1e-6 relative margin covers those many times over.
/// Returns 0 (no bound) for latitudes out of range, or any input NaN or infinite.
pub fn haversine_lat_lower_bound_meters(lon1: f64, lat1: f64, lon2: f64, lat2: f64, radius_meters: f64) -> f64 {
    if !(lat1.abs() <= 90.0 && lat2.abs() <= 90.0 && lon1.is_finite() && lon2.is_finite() && radius_meters.is_finite() && radius_meters >= 0.0) {
        return 0.0;
    }
    let d_lat = deg_to_rad(lat2 - lat1).abs();
    if !(d_lat <= PI) {
        return 0.0;
    }
    radius_meters * d_lat * (1.0 - 1e-6)
}

/// `offsetLonLatMeters` (det-math version).
pub fn offset_lon_lat_meters(lon: f64, lat: f64, east_meters: f64, north_meters: f64, radius_meters: f64) -> [f64; 2] {
    let d_lat = rad_to_deg(north_meters / radius_meters);
    let cos_lat = fmg_js::max(1e-6, det_cos(deg_to_rad(lat)));
    let d_lon = rad_to_deg(east_meters / (radius_meters * cos_lat));
    [lon + d_lon, clamp_lat(lat + d_lat)]
}

/// `lonLatToMercatorNormalized` (det-math version).
pub fn lon_lat_to_mercator_normalized(lon: f64, lat: f64) -> [f64; 2] {
    let x = (lon + 180.0) / 360.0;
    let sin_lat = det_sin(deg_to_rad(clamp_lat(lat)));
    let y = 0.5 - det_log((1.0 + sin_lat) / (1.0 - sin_lat)) / (4.0 * PI);
    [x, y]
}

/// `mercatorNormalizedToLonLat` (det-math version).
pub fn mercator_normalized_to_lon_lat(nx: f64, ny: f64) -> [f64; 2] {
    let lon = nx * 360.0 - 180.0;
    let n = PI - 2.0 * PI * ny;
    let lat = rad_to_deg(det_atan(det_sinh(n)));
    [lon, lat]
}
