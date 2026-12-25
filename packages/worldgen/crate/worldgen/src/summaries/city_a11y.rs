//! Street-level accessibility details of a town: each ward's centre and outline and each
//! landmark's centre, from the town's local metres to lon/lat on the linearised Web Mercator
//! basis the city tiles draw with.

use crate::core::{
    deg_to_rad, lon_lat_to_mercator_normalized, rad_to_deg, CityLandmarkFeature, CityWardPolygon, InstitutionKind, InstitutionScale,
    WardLandUse, CITY_METER_SCALE,
};
use serde::Serialize;

/// `CityA11yWard`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityA11yWard {
    pub id: String,
    pub name: String,
    pub land_use: WardLandUse,
    pub lon: f64,
    pub lat: f64,
    /// The ward's boundary as drawn: lon, lat pairs round the ring.
    pub outline: Vec<f64>,
}

/// `CityA11yLandmark`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CityA11yLandmark {
    pub institution_id: String,
    pub localized_label: String,
    pub kind: InstitutionKind,
    pub scale: InstitutionScale,
    pub lon: f64,
    pub lat: f64,
}

/// A town's wards and landmarks placed on the map.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[cfg_attr(feature = "ts-export", derive(ts_rs::TS))]
pub struct CityA11y {
    pub wards: Vec<CityA11yWard>,
    pub landmarks: Vec<CityA11yLandmark>,
}

/// The town origin and planet the metres are measured from.
#[derive(Clone, Copy)]
pub struct CityFrame {
    pub origin_lon: f64,
    pub origin_lat: f64,
    pub planet_radius_meters: f64,
}

impl CityFrame {
    /// Lon/lat of the point `dx` metres east and `dy` metres north of the origin.
    fn to_lon_lat(self, dx: f64, dy: f64) -> [f64; 2] {
        let [ox, oy] = lon_lat_to_mercator_normalized(self.origin_lon, self.origin_lat);
        let cos_lat = f64::max(1e-4, deg_to_rad(self.origin_lat).cos());
        let world_m = 2.0 * std::f64::consts::PI * self.planet_radius_meters * cos_lat;
        let nx = crate::math::clamp_nan_lo(ox + dx / world_m, 0.0, 1.0);
        let ny = crate::math::clamp_nan_lo(oy - dy / world_m, 1e-7, 1.0 - 1e-7);
        // `mercatorNormalizedToLonLat` as the TS writes it (sinh spelled out).
        let n = std::f64::consts::PI - 2.0 * std::f64::consts::PI * ny;
        [nx * 360.0 - 180.0, rad_to_deg((0.5 * (n.exp() - (-n).exp())).atan())]
    }
}

/// The wards and landmarks of a town's realized geometry, placed on the map.
pub fn city_a11y_details(frame: CityFrame, wards: &[CityWardPolygon], landmarks: &[CityLandmarkFeature]) -> CityA11y {
    let wards = wards
        .iter()
        .map(|w| {
            let [lon, lat] = frame.to_lon_lat(w.centroid[0], w.centroid[1]);
            let outline = w
                .ring
                .as_chunks::<2>().0.iter()
                .flat_map(|p| frame.to_lon_lat(p[0] as f64 / CITY_METER_SCALE, p[1] as f64 / CITY_METER_SCALE))
                .collect();
            CityA11yWard { id: w.ward_id.clone(), name: w.name.clone(), land_use: w.land_use, lon, lat, outline }
        })
        .collect();
    let landmarks = landmarks
        .iter()
        .map(|lm| {
            let [lon, lat] = frame.to_lon_lat(lm.centroid[0], lm.centroid[1]);
            CityA11yLandmark {
                institution_id: lm.institution_id.clone(),
                localized_label: lm.localized_label.clone(),
                kind: lm.kind,
                scale: lm.scale,
                lon,
                lat,
            }
        })
        .collect();
    CityA11y { wards, landmarks }
}
