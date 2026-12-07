//! Port of packages/generator/src/routes/find-sea-path.ts (the part the settlement-ontology stage
//! reaches: `polylineLengthMeters`).

use crate::gen::det_geo::haversine_meters;

pub fn polyline_length_meters(coords: &[f32], radius_meters: f64) -> f64 {
    let mut sum = 0.0;
    let mut i = 0;
    while i + 2 < coords.len() {
        sum += haversine_meters(
            coords[i] as f64,
            coords[i + 1] as f64,
            coords[i + 2] as f64,
            coords[i + 3] as f64,
            radius_meters,
        );
        i += 2;
    }
    sum
}
