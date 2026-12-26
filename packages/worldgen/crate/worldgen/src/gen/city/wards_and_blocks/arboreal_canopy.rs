//! Anchors arboreal canopy-zone tree crowns beneath canopy-deck and flora-pod buildings and landmarks.

use super::ward_seeds::plain_ground_area;
use crate::core::{
    dequantize_city_meters, encode_meter_ring, ArchitecturalStyle, CityBuildingFootprint, CityBuildingKind, CityGroundArea,
    CityGroundKind, CityLandmarkFeature, Prng,
};
use crate::gen::city::geom_helpers::regular_poly;
use crate::gen::city::palimpsest::style_index_of;
use crate::gen::city::site_context::CitySiteContext;
use crate::jsb::Int16Array;

fn is_covered(existing_centers: &[[f64; 3]], x: f64, y: f64, min_gap_m: f64) -> bool {
    for e in existing_centers {
        let dx = x - e[0];
        let dy = y - e[1];
        let thresh = f64::max(min_gap_m, e[2] * 0.72);
        if dx * dx + dy * dy <= thresh * thresh {
            return true;
        }
    }
    false
}

/// The mean of a quantized ring's `vc` vertices, in metres.
fn quantized_ring_center(ring: &Int16Array, vc: usize) -> [f64; 2] {
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut j = 0;
    while j < ring.len() {
        sx += dequantize_city_meters(ring[j] as f64);
        sy += ring.get(j + 1).map_or(f64::NAN, |&v| dequantize_city_meters(v as f64));
        j += 2;
    }
    [sx / vc as f64, sy / vc as f64]
}

/// The canopy crowns being anchored: where crowns already stand (`[x, y, radius]`) and the next
/// free ground-area id.
struct CanopyCrowns<'a, 'c> {
    ctx: &'a CitySiteContext<'c>,
    ground_areas: &'a mut Vec<CityGroundArea>,
    rng: &'a mut Prng,
    existing_centers: Vec<[f64; 3]>,
    next_id: u32,
    sylvan_idx: u32,
    flora_idx: u32,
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
        let mut max_r2 = 0.0;
        let [cx, cy] = quantized_ring_center(ring, vc);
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

    let mut crowns = CanopyCrowns { ctx, ground_areas, rng, existing_centers, next_id: max_id + 1, sylvan_idx, flora_idx };
    crowns.crown_landmarks(landmarks);
    crowns.crown_buildings(buildings);
}

impl CanopyCrowns<'_, '_> {
    /// A crown under each sylvan or flora landmark that none covers yet.
    fn crown_landmarks(&mut self, landmarks: &[CityLandmarkFeature]) {
        let ctx = self.ctx;
        for lm in landmarks {
            let s_idx = lm.style_index.unwrap_or(ctx.style_index);
            if s_idx != self.sylvan_idx && s_idx != self.flora_idx {
                continue;
            }
            let [cx, cy] = lm.centroid;
            if !ctx.is_dry(cx, cy, 0.0) || is_covered(&self.existing_centers, cx, cy, 24.0) {
                continue;
            }
            let [x0, y0, x1, y1] = lm.bounds_meters;
            let crown_r =
                crate::math::clamp_nan_hi(crate::math::len2(x1 - x0, y1 - y0) * 0.58 + self.rng.range(4.0, 10.0), 24.0, 48.0);
            self.push_crown(&lm.ward_id, [cx, cy], crown_r, s_idx);
        }
    }

    /// A crown under each canopy-deck or flora-pod building that none covers yet.
    fn crown_buildings(&mut self, buildings: &[CityBuildingFootprint]) {
        let ctx = self.ctx;
        for b in buildings {
            if b.kind != CityBuildingKind::CanopyDeck && b.kind != CityBuildingKind::FloraPod {
                continue;
            }
            let vc = b.ring.len() >> 1;
            if vc < 3 {
                continue;
            }
            let [cx, cy] = quantized_ring_center(&b.ring, vc);
            if !ctx.is_dry(cx, cy, 0.0) || is_covered(&self.existing_centers, cx, cy, 26.0) {
                continue;
            }
            let crown_r = self.rng.range(22.0, 36.0);
            let s_idx =
                b.style_index.unwrap_or(if b.kind == CityBuildingKind::FloraPod { self.flora_idx } else { self.sylvan_idx });
            self.push_crown(&b.ward_id, [cx, cy], crown_r, s_idx);
        }
    }

    /// Adds a twelve-sided crown of radius `crown_r` at `c`, turned at random, and records it.
    fn push_crown(&mut self, ward_id: &str, c: [f64; 2], crown_r: f64, s_idx: u32) {
        let [cx, cy] = c;
        let rot = self.rng.range(0.0, 1.0);
        self.ground_areas.push(plain_ground_area(
            self.next_id,
            CityGroundKind::CanopyZone,
            ward_id.to_string(),
            encode_meter_ring(&regular_poly(12.0, crown_r, rot, cx, cy)),
            3,
            10,
            Some(s_idx),
        ));
        self.next_id += 1;
        self.existing_centers.push([cx, cy, crown_r]);
    }
}
