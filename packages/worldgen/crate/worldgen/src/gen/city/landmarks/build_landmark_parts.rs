//! Port of packages/generator/src/city/landmarks/build-landmark-parts.ts.

use super::build_landmark_parts_args::BuildLandmarkPartsArgs;
use super::landmark_parts_part2::landmark_parts_landmark_parts_part2;
use super::push_part::landmark_parts_push_part;
use super::street_segment_index::StreetSegmentIndex;
use crate::core::{ArchitecturalStyle, CityLandmarkPart, InstitutionKind, InstitutionScale};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::RailAnchorMode;

#[allow(clippy::too_many_arguments)]
pub fn build_landmark_parts(
    kind: InstitutionKind,
    scale: InstitutionScale,
    ctx: &CitySiteContext,
    cx: f64,
    cy: f64,
    angle_rad: f64,
    rail_mode: RailAnchorMode,
    streets: Option<&mut StreetSegmentIndex>,
    style_override: Option<ArchitecturalStyle>,
    style_spec_override: Option<&'static ArchitecturalStyleSpec>,
) -> Vec<CityLandmarkPart> {
    let args = BuildLandmarkPartsArgs { kind, scale, ctx, cx, cy, angle_rad, rail_mode, style_override, style_spec_override };
    let mut push_part_part = landmark_parts_push_part(&args);
    landmark_parts_landmark_parts_part2(&args, streets, &mut push_part_part);
    push_part_part.parts
}
