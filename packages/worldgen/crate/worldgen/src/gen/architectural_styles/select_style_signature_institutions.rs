//! Port of packages/generator/src/architectural-styles/select-style-signature-institutions.ts.
//!
//! `selectStyleSignatureInstitutions` is not ported yet: it needs core `resolveInstitutionLabel`
//! and is not reached by the stages ported so far.

use super::architectural_style_specs_13::architectural_style_specs;
use super::ward::{fantasy_style_set_has, is_scale_at_least, ArchitecturalStyleSpec, WardPlacementRule};
use crate::core::{ArchitecturalStyle, SettlementScaleBand, ARCHITECTURAL_STYLES};

/// Returns the full architectural grammar, tile-anchoring rules, and citations for a style.
pub fn get_architectural_style_spec(style: ArchitecturalStyle) -> &'static ArchitecturalStyleSpec {
    architectural_style_specs(style)
}

/// Returns all ward placement rules active at or below the given settlement scale band.
pub fn select_style_wards_for_scale(style: ArchitecturalStyle, scale_band: SettlementScaleBand) -> Vec<WardPlacementRule> {
    architectural_style_specs(style)
        .wards
        .iter()
        .copied()
        .filter(|rule| is_scale_at_least(scale_band, rule.min_scale_band))
        .collect()
}

/// Returns true if the architectural style is one of the 9 fantasy/non-human traditions.
pub fn is_fantasy_architectural_style(style: ArchitecturalStyle) -> bool {
    fantasy_style_set_has(style)
}

/// Returns all 27 canonical architectural styles (18 historical + 9 fantasy).
pub fn get_all_architectural_styles() -> &'static [ArchitecturalStyle] {
    ARCHITECTURAL_STYLES
}
