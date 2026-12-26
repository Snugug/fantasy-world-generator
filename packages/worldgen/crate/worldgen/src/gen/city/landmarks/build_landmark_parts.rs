//! Landmark sub-building (`CityLandmarkPart`) assembly: entry point, part accumulator,
//! quantized ring encoding, and bounding-box calculation.

use super::landmark_kind_shapes::push_landmark_kind_parts;
use super::street_segment_index::{scale_size_meters, StreetSegmentIndex};
use crate::core::{
    compute_quantized_bounds_meters, encode_meter_ring, ArchitecturalStyle, CityLandmarkPart, CityLandmarkPartRole,
    InstitutionKind, InstitutionScale,
};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::geom_helpers::{ensure_closed_unique_ring, ensure_winding, Pt};
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::RailAnchorMode;

/// Placement and style parameters for constructing a landmark's sub-building parts.
pub(super) struct LandmarkPartSpec<'s, 'a> {
    pub kind: InstitutionKind,
    pub scale: InstitutionScale,
    pub ctx: &'s CitySiteContext<'a>,
    pub cx: f64,
    pub cy: f64,
    pub angle_rad: f64,
    pub rail_mode: RailAnchorMode,
    pub style_override: Option<ArchitecturalStyle>,
    pub style_spec_override: Option<&'static ArchitecturalStyleSpec>,
}

/// Accumulates encoded `CityLandmarkPart` sub-buildings for a single landmark.
pub(super) struct LandmarkPartBuilder {
    pub parts: Vec<CityLandmarkPart>,
    pub s: f64,
    pub style: ArchitecturalStyle,
}

impl LandmarkPartBuilder {
    pub(super) fn new(spec: &LandmarkPartSpec) -> Self {
        let ctx = spec.ctx;
        let style = spec.style_override.unwrap_or(ctx.style);
        let style_spec = spec.style_spec_override.unwrap_or(ctx.style_spec);
        let s = scale_size_meters(spec.scale, style_spec.tile_anchor.footprint_scale_multiplier);
        Self { parts: Vec::new(), s, style }
    }

    pub(super) fn push_part(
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

/// Validates, encodes, and appends one `CityLandmarkPart` polygon (and optional hole) to `parts`.
pub(super) fn push_landmark_part(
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

/// Computes `[min_x, min_y, max_x, max_y]` in meters across all parts of a landmark.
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

/// Where a landmark stands and which way it faces.
#[derive(Clone, Copy)]
pub(super) struct LandmarkSpot {
    pub(super) cx: f64,
    pub(super) cy: f64,
    pub(super) angle_rad: f64,
}

/// The architectural style a landmark is built in when it is not the city's own, with its spec.
#[derive(Clone, Copy)]
pub(super) struct LandmarkStyle {
    pub(super) style_override: Option<ArchitecturalStyle>,
    pub(super) style_spec_override: Option<&'static ArchitecturalStyleSpec>,
}

/// Builds the full set of `CityLandmarkPart` sub-buildings for an institution at `(cx, cy)`.
pub(super) fn build_landmark_parts(
    kind: InstitutionKind,
    scale: InstitutionScale,
    ctx: &CitySiteContext,
    spot: LandmarkSpot,
    rail_mode: RailAnchorMode,
    streets: Option<&mut StreetSegmentIndex>,
    style: LandmarkStyle,
) -> Vec<CityLandmarkPart> {
    let LandmarkStyle { style_override, style_spec_override } = style;
    let LandmarkSpot { cx, cy, angle_rad } = spot;
    let spec = LandmarkPartSpec { kind, scale, ctx, cx, cy, angle_rad, rail_mode, style_override, style_spec_override };
    let mut builder = LandmarkPartBuilder::new(&spec);
    push_landmark_kind_parts(&spec, streets, &mut builder);
    builder.parts
}
