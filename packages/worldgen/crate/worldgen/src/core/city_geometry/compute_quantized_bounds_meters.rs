//! Port of packages/core/src/city-geometry/compute-quantized-bounds-meters.ts.

use super::city_poly_role::{
    CityBuildingFootprint, CityFortNode, CityGroundArea, CityLandmarkFeature, CityStreetSegment, CityWallSegment,
    CityWardPolygon, CityWaterArea, CityWaterLine,
};
pub use super::transit_hubs::{
    is_trip_service_id, trip_service_id_for, CityRailApproach, CityRailServiceEndBands, CityRailServicePath,
    CityTransitHubs, CityTransitRailApproaches, CityTransitRailServices, RailThroatEnd, RailThroatEnds,
    TRIP_SERVICE_ID_BASE,
};
use crate::core::ontology::{ArchitecturalStyle, SettlementScaleBand};
use crate::core::rural_economy::AgrarianRegime;
use fmg_js::js_string_enum;
use serde::{Deserialize, Serialize};

js_string_enum! {
    /// `CityMicroLabel.kind`.
    pub enum CityMicroLabelKind {
        Ward = "ward",
        Landmark = "landmark",
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityMicroLabel {
    pub id: u32,
    pub text: String,
    pub x_meters: f64,
    pub y_meters: f64,
    pub kind: CityMicroLabelKind,
    pub min_zoom: u32,
    pub priority: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CityPeriUrbanBelt {
    pub regime: AgrarianRegime,
    pub bounds_meters: [f64; 4],
    pub ground_areas: Vec<CityGroundArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub enclosures: Vec<CityWallSegment>,
    pub buildings: Vec<CityBuildingFootprint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streets: Option<Vec<CityStreetSegment>>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RealizedSettlementGeometry {
    /// Always `1`.
    pub version: u32,
    pub style: ArchitecturalStyle,
    pub style_index: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub street_style_index: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wall_style_index: Option<u32>,
    pub scale_band: SettlementScaleBand,
    pub bounds_meters: [f64; 4],
    pub wards: Vec<CityWardPolygon>,
    pub ground_areas: Vec<CityGroundArea>,
    pub water_areas: Vec<CityWaterArea>,
    pub water_lines: Vec<CityWaterLine>,
    pub streets: Vec<CityStreetSegment>,
    pub walls: Vec<CityWallSegment>,
    pub fort_nodes: Vec<CityFortNode>,
    pub buildings: Vec<CityBuildingFootprint>,
    pub landmarks: Vec<CityLandmarkFeature>,
    pub labels: Vec<CityMicroLabel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transit_hubs: Option<CityTransitHubs>,
    /// Surrounding peri-urban fields, orchards, pastures, enclosures, and rural craft buildings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peri_urban: Option<CityPeriUrbanBelt>,
}

/// `quantizeCityMeters(meters)`: the Int16 value (always an integer in range).
pub fn quantize_city_meters(meters: f64) -> f64 {
    if !meters.is_finite() {
        return 0.0;
    }
    let q = fmg_js::round(meters * super::city_poly_role::CITY_METER_SCALE);
    let m = super::city_poly_role::CITY_MAX_QUANTIZED;
    let clamped = fmg_js::max(-m, fmg_js::min(m, q));
    if clamped == 0.0 {
        0.0
    } else {
        clamped
    }
}

pub fn dequantize_city_meters(q: f64) -> f64 {
    q / super::city_poly_role::CITY_METER_SCALE
}

/// `localMetersToLonLat(originLon, originLat, dx, dy, planetRadiusMeters = EARTH_RADIUS_METERS)`.
pub fn local_meters_to_lon_lat(
    origin_lon: f64,
    origin_lat: f64,
    dx_meters: f64,
    dy_meters: f64,
    planet_radius_meters: f64,
) -> [f64; 2] {
    crate::core::geo::offset_lon_lat_meters(origin_lon, origin_lat, dx_meters, dy_meters, planet_radius_meters)
}

/// `lonLatToLocalMeters(originLon, originLat, lon, lat, planetRadiusMeters = EARTH_RADIUS_METERS)`.
pub fn lon_lat_to_local_meters(origin_lon: f64, origin_lat: f64, lon: f64, lat: f64, planet_radius_meters: f64) -> [f64; 2] {
    use crate::core::geo::deg_to_rad;
    let cos_lat = fmg_js::max(1e-6, fmg_js::math::cos(deg_to_rad(origin_lat)));
    let dx_meters = deg_to_rad(lon - origin_lon) * planet_radius_meters * cos_lat;
    let dy_meters = deg_to_rad(lat - origin_lat) * planet_radius_meters;
    [dx_meters, dy_meters]
}

fn encode_meter_pairs(pts: &[[f64; 2]]) -> fmg_js::jsb::Int16Array {
    let mut out: Vec<i16> = Vec::with_capacity(pts.len() * 2);
    for p in pts {
        out.push(quantize_city_meters(p[0]) as i16);
        out.push(quantize_city_meters(p[1]) as i16);
    }
    out.into()
}

fn decode_meter_pairs(arr: &[i16]) -> Vec<[f64; 2]> {
    let count = arr.len() / 2;
    let s = super::city_poly_role::CITY_METER_SCALE;
    (0..count).map(|i| [arr[i * 2] as f64 / s, arr[i * 2 + 1] as f64 / s]).collect()
}

pub fn encode_meter_ring(pts: &[[f64; 2]]) -> fmg_js::jsb::Int16Array {
    let mut len = pts.len();
    if len >= 2 && (pts[0][0] - pts[len - 1][0]).abs() < 1e-6 && (pts[0][1] - pts[len - 1][1]).abs() < 1e-6 {
        len -= 1;
    }
    encode_meter_pairs(&pts[..len])
}

pub fn decode_meter_ring(arr: &[i16]) -> Vec<[f64; 2]> {
    decode_meter_pairs(arr)
}

pub fn encode_meter_polyline(pts: &[[f64; 2]]) -> fmg_js::jsb::Int16Array {
    encode_meter_pairs(pts)
}

pub fn decode_meter_polyline(arr: &[i16]) -> Vec<[f64; 2]> {
    decode_meter_pairs(arr)
}

pub fn compute_quantized_bounds_meters(ring: &[i16]) -> [f64; 4] {
    if ring.len() < 2 {
        return [0.0, 0.0, 0.0, 0.0];
    }
    let s = super::city_poly_role::CITY_METER_SCALE;
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut i = 0;
    while i + 1 < ring.len() {
        let x = ring[i] as f64 / s;
        let y = ring[i + 1] as f64 / s;
        if x < min_x {
            min_x = x;
        }
        if y < min_y {
            min_y = y;
        }
        if x > max_x {
            max_x = x;
        }
        if y > max_y {
            max_y = y;
        }
        i += 2;
    }
    [min_x, min_y, max_x, max_y]
}

pub fn point_in_quantized_ring(x_m: f64, y_m: f64, ring: &[i16]) -> bool {
    let n = ring.len() / 2;
    if n < 3 {
        return false;
    }
    let s = super::city_poly_role::CITY_METER_SCALE;
    let px = x_m * s;
    let py = y_m * s;
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let xi = ring[i * 2] as f64;
        let yi = ring[i * 2 + 1] as f64;
        let xj = ring[j * 2] as f64;
        let yj = ring[j * 2 + 1] as f64;
        let intersect = (yi > py) != (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
        if intersect {
            inside = !inside;
        }
        j = i;
    }
    inside
}

pub fn point_in_quantized_polygon(
    x_m: f64,
    y_m: f64,
    ring: &[i16],
    holes: Option<&[fmg_js::jsb::Int16Array]>,
) -> bool {
    if !point_in_quantized_ring(x_m, y_m, ring) {
        return false;
    }
    if let Some(holes) = holes {
        for h in holes {
            if point_in_quantized_ring(x_m, y_m, h) {
                return false;
            }
        }
    }
    true
}
