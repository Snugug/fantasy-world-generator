//! The parts of a synthesized city worked out from its finished features: the micro-labels and the
//! bounding box.

use super::synthesize_city::CityFabric;
use super::wards_and_blocks::WardPartitionResult;
use crate::core::{
    compute_quantized_bounds_meters, dequantize_city_meters, encode_meter_ring, CityBuildingFootprint, CityLandmarkFeature,
    CityMicroLabel, CityMicroLabelKind, InstitutionScale,
};

fn expand_bounds_from_buffer(buf: &[i16], pad_m: f64, bounds: &mut [f64; 4]) {
    let mut i = 0;
    while i + 1 < buf.len() {
        let x = dequantize_city_meters(buf[i] as f64);
        let y = dequantize_city_meters(buf[i + 1] as f64);
        if x - pad_m < bounds[0] {
            bounds[0] = x - pad_m;
        }
        if y - pad_m < bounds[1] {
            bounds[1] = y - pad_m;
        }
        if x + pad_m > bounds[2] {
            bounds[2] = x + pad_m;
        }
        if y + pad_m > bounds[3] {
            bounds[3] = y + pad_m;
        }
        i += 2;
    }
}

/// Micro-labels: ward names at z14+ and localized institution names at z15..z16+
pub(super) fn micro_labels(ward_part: &WardPartitionResult, landmarks: &[CityLandmarkFeature]) -> Vec<CityMicroLabel> {
    let mut labels: Vec<CityMicroLabel> = Vec::with_capacity(ward_part.wards.len() + landmarks.len());
    let mut label_id = 1;
    for w in &ward_part.wards {
        labels.push(CityMicroLabel {
            id: label_id,
            text: w.name.clone(),
            x_meters: w.centroid[0],
            y_meters: w.centroid[1],
            kind: CityMicroLabelKind::Ward,
            min_zoom: 14,
            priority: 10 + w.enclosure_rank,
        });
        label_id += 1;
    }
    for lm in landmarks {
        let is_major = lm.scale == InstitutionScale::Monumental || lm.scale == InstitutionScale::Major;
        labels.push(CityMicroLabel {
            id: label_id,
            text: lm.localized_label.clone(),
            x_meters: lm.centroid[0],
            y_meters: lm.centroid[1],
            kind: CityMicroLabelKind::Landmark,
            min_zoom: if is_major { 15 } else { 16 },
            priority: if is_major { 25 } else { 18 },
        });
        label_id += 1;
    }
    labels
}

/// Tight meter bounding box across all synthesized features
pub(super) fn feature_bounds_meters(
    fabric: &CityFabric,
    buildings: &[CityBuildingFootprint],
    landmarks: &[CityLandmarkFeature],
) -> [f64; 4] {
    let CityFabric { ward_part, streets, walls_water } = fabric;
    let mut bounds: [f64; 4] = [f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY];
    for w in &ward_part.wards {
        expand_bounds_from_buffer(&w.ring, 0.0, &mut bounds);
    }
    for g in &ward_part.ground_areas {
        expand_bounds_from_buffer(&g.ring, 0.0, &mut bounds);
    }
    for wa in &walls_water.water_areas {
        expand_bounds_from_buffer(&wa.ring, 0.0, &mut bounds);
    }
    for wl in &walls_water.water_lines {
        expand_bounds_from_buffer(&wl.coords, wl.width_meters, &mut bounds);
    }
    for st in &streets.streets {
        expand_bounds_from_buffer(&st.coords, st.width_meters, &mut bounds);
    }
    for wall in &walls_water.walls {
        expand_bounds_from_buffer(&wall.coords, wall.thickness_meters, &mut bounds);
    }
    for fnode in &walls_water.fort_nodes {
        expand_bounds_from_buffer(&fnode.ring, 0.0, &mut bounds);
    }
    for b in buildings {
        expand_bounds_from_buffer(&b.ring, 0.0, &mut bounds);
    }
    for lm in landmarks {
        let lb = lm.bounds_meters;
        if lb[0] < bounds[0] {
            bounds[0] = lb[0];
        }
        if lb[1] < bounds[1] {
            bounds[1] = lb[1];
        }
        if lb[2] > bounds[2] {
            bounds[2] = lb[2];
        }
        if lb[3] > bounds[3] {
            bounds[3] = lb[3];
        }
    }

    if !bounds[0].is_finite() {
        bounds = compute_quantized_bounds_meters(&encode_meter_ring(&ward_part.plaza_ring));
    }
    bounds
}
