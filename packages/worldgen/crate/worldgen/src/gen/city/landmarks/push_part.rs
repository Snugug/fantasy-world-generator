//! Push part (`LandmarkPartsPushPart`, `landmark_parts_push_part`, `push_landmark_part`) for landmarks.

use super::build_landmark_parts_args::BuildLandmarkPartsArgs;
use super::street_segment_index::scale_size_meters;
use crate::core::{
    compute_quantized_bounds_meters, encode_meter_ring, ArchitecturalStyle, CityLandmarkPart, CityLandmarkPartRole,
};
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, Pt};

/// Part of `buildLandmarkParts`: `style`, `styleSpec`, `s`, `parts`, `pushPart`.
pub struct LandmarkPartsPushPart {
    pub parts: Vec<CityLandmarkPart>,
    pub s: f64,
    pub style: ArchitecturalStyle,
}

pub fn landmark_parts_push_part(args: &BuildLandmarkPartsArgs) -> LandmarkPartsPushPart {
    let ctx = args.ctx;
    let style = args.style_override.unwrap_or(ctx.style);
    let style_spec = args.style_spec_override.unwrap_or(ctx.style_spec);
    let s = scale_size_meters(args.scale, style_spec.tile_anchor.footprint_scale_multiplier);
    LandmarkPartsPushPart { parts: Vec::new(), s, style }
}

/// `pushPart` (and `pushRuinPart` of placeCityLandmarks, which is the same code).
pub fn push_landmark_part(
    parts: &mut Vec<CityLandmarkPart>,
    raw_pts: &[Pt],
    role: CityLandmarkPartRole,
    height_class: u8,
    roof_tone: u32,
    hole_pts: Option<&[Pt]>,
) {
    let Some(clean) = ensure_closed_unique_ring(raw_pts, 2.0) else { return };
    let clean_hole = hole_pts.and_then(|h| ensure_closed_unique_ring(h, 1.0));
    parts.push(CityLandmarkPart {
        ring: encode_meter_ring(&clean),
        holes: Some(clean_hole.map(|h| vec![encode_meter_ring(&ensure_winding(&h, false))])),
        role,
        roof_tone,
        height_class,
    });
}

impl LandmarkPartsPushPart {
    pub fn push_part(
        &mut self,
        raw_pts: &[Pt],
        role: CityLandmarkPartRole,
        height_class: u8,
        roof_tone: u32,
        hole_pts: Option<&[Pt]>,
    ) {
        push_landmark_part(&mut self.parts, raw_pts, role, height_class, roof_tone, hole_pts);
    }
}

/// `[minX, minY, maxX, maxY]` over the rings of a landmark's parts.
pub(super) fn parts_bounds_meters(parts: &[CityLandmarkPart]) -> [f64; 4] {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    for part in parts {
        let b = compute_quantized_bounds_meters(&part.ring);
        if b[0] < min_x {
            min_x = b[0];
        }
        if b[1] < min_y {
            min_y = b[1];
        }
        if b[2] > max_x {
            max_x = b[2];
        }
        if b[3] > max_y {
            max_y = b[3];
        }
    }
    [min_x, min_y, max_x, max_y]
}
