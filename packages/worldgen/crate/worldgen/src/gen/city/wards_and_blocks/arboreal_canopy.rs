//! Arboreal canopy crown anchoring extracted from `build_realized_urban_pad.rs`.

use super::seeds::plain_ground_area;
use crate::core::{
    dequantize_city_meters, encode_meter_ring, ArchitecturalStyle, CityBuildingFootprint, CityBuildingKind, CityGroundArea,
    CityGroundKind, CityLandmarkFeature, Prng,
};
use crate::gen::city::geom_helpers::regular_poly;
use crate::gen::city::palimpsest::style_index_of;
use crate::gen::city::site_context::CitySiteContext;
use fmg_js::math;

fn is_covered(existing_centers: &[[f64; 3]], x: f64, y: f64, min_gap_m: f64) -> bool {
    for e in existing_centers {
        let dx = x - e[0];
        let dy = y - e[1];
        let thresh = fmg_js::max(min_gap_m, e[2] * 0.72);
        if dx * dx + dy * dy <= thresh * thresh {
            return true;
        }
    }
    false
}

/// Anchors organic `canopy-zone` tree crowns directly underneath placed `canopy-deck` / `flora-pod`
/// buildings and sylvan/flora landmarks when no canopy crown already covers that cluster.
pub fn append_arboreal_canopy_crowns(
    ctx: &CitySiteContext,
    ground_areas: &mut Vec<CityGroundArea>,
    buildings: &[CityBuildingFootprint],
    landmarks: &[CityLandmarkFeature],
    rng: &mut Prng,
) {
    let sylvan_idx = style_index_of(ArchitecturalStyle::SylvanCanopy);
    let flora_idx = style_index_of(ArchitecturalStyle::LivingFlora);
    let mut existing_centers: Vec<[f64; 3]> = Vec::new();
    let mut max_id = 1;
    for g in ground_areas.iter() {
        if g.id > max_id {
            max_id = g.id;
        }
        if g.kind != CityGroundKind::CanopyZone {
            continue;
        }
        let ring = &g.ring;
        let vc = ring.len() >> 1;
        if vc < 3 {
            continue;
        }
        let mut sx = 0.0;
        let mut sy = 0.0;
        let mut max_r2 = 0.0;
        let mut j = 0;
        while j < ring.len() {
            sx += dequantize_city_meters(ring[j] as f64);
            sy += ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64));
            j += 2;
        }
        let cx = sx / vc as f64;
        let cy = sy / vc as f64;
        let mut j = 0;
        while j < ring.len() {
            let dx = dequantize_city_meters(ring[j] as f64) - cx;
            let dy = ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64)) - cy;
            if dx * dx + dy * dy > max_r2 {
                max_r2 = dx * dx + dy * dy;
            }
            j += 2;
        }
        existing_centers.push([cx, cy, f64::sqrt(max_r2)]);
    }

    let mut next_id = max_id + 1;

    for lm in landmarks {
        let s_idx = lm.style_index.unwrap_or(ctx.style_index);
        if s_idx != sylvan_idx && s_idx != flora_idx {
            continue;
        }
        let [cx, cy] = lm.centroid;
        if !ctx.is_dry(cx, cy, 0.0) || is_covered(&existing_centers, cx, cy, 24.0) {
            continue;
        }
        let [x0, y0, x1, y1] = lm.bounds_meters;
        let crown_r = fmg_js::max(24.0, fmg_js::min(48.0, math::hypot2(x1 - x0, y1 - y0) * 0.58 + rng.range(4.0, 10.0)));
        let rot = rng.range(0.0, 1.0);
        ground_areas.push(plain_ground_area(
            next_id,
            CityGroundKind::CanopyZone,
            lm.ward_id.clone(),
            encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
            3,
            10,
            Some(s_idx),
        ));
        next_id += 1;
        existing_centers.push([cx, cy, crown_r]);
    }

    for b in buildings {
        if b.kind != CityBuildingKind::CanopyDeck && b.kind != CityBuildingKind::FloraPod {
            continue;
        }
        let vc = b.ring.len() >> 1;
        if vc < 3 {
            continue;
        }
        let mut sx = 0.0;
        let mut sy = 0.0;
        let mut j = 0;
        while j < b.ring.len() {
            sx += dequantize_city_meters(b.ring[j] as f64);
            sy += b.ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64));
            j += 2;
        }
        let cx = sx / vc as f64;
        let cy = sy / vc as f64;
        if !ctx.is_dry(cx, cy, 0.0) || is_covered(&existing_centers, cx, cy, 26.0) {
            continue;
        }
        let crown_r = rng.range(22.0, 36.0);
        let s_idx = b.style_index.unwrap_or(if b.kind == CityBuildingKind::FloraPod { flora_idx } else { sylvan_idx });
        let rot = rng.range(0.0, 1.0);
        ground_areas.push(plain_ground_area(
            next_id,
            CityGroundKind::CanopyZone,
            b.ward_id.clone(),
            encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
            3,
            10,
            Some(s_idx),
        ));
        next_id += 1;
        existing_centers.push([cx, cy, crown_r]);
    }
}
