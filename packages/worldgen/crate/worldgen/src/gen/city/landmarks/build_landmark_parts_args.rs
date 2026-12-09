//! Port of packages/generator/src/city/landmarks/build-landmark-parts-args.ts.

use crate::core::{ArchitecturalStyle, InstitutionKind, InstitutionScale};
use crate::gen::architectural_styles::ArchitecturalStyleSpec;
use crate::gen::city::site_context::CitySiteContext;
use crate::gen::city::street_networks::RailAnchorMode;

/// The arguments of `buildLandmarkParts`, as its parts take them (`streets` is passed separately,
/// since it is borrowed mutably).
pub struct BuildLandmarkPartsArgs<'s, 'a> {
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
