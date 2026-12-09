//! Port of packages/generator/src/architectural-styles/select-style-signature-institutions.ts.

use super::architectural_style_specs_13::architectural_style_specs;
use super::architectural_style_specs_1::matches_site_condition;
use super::ward::{
    fantasy_style_set_has, is_scale_at_least, scale_band_rank, ArchitecturalStyleSpec, SignatureInstitutionContext,
    SignatureInstitutionRule, WardPlacementRule,
};
use crate::core::{resolve_institution_label, ArchitecturalStyle, InstitutionKind, SettlementScaleBand, ARCHITECTURAL_STYLES};
use fmg_js::JsMap;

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

/// `SignatureInstitutionRule & { localizedLabel }`.
#[derive(Clone, Debug, PartialEq)]
pub struct LabelledSignatureInstitution {
    pub rule: SignatureInstitutionRule,
    pub localized_label: String,
}

/// Selects site- and scale-eligible signature institutions for a style, upgrading same-kind
/// tiered rules (e.g., parish temple -> monumental cathedral) and attaching localized labels.
pub fn select_style_signature_institutions(
    style: ArchitecturalStyle,
    context: &SignatureInstitutionContext,
) -> Vec<LabelledSignatureInstitution> {
    let rules = architectural_style_specs(style).signature_institutions;
    let mut selected_by_kind: JsMap<InstitutionKind, SignatureInstitutionRule> = JsMap::default();
    for rule in rules {
        if !is_scale_at_least(context.scale_band, rule.min_scale_band) {
            continue;
        }
        if !matches_site_condition(rule.site_condition, context) {
            continue;
        }
        let replace = match selected_by_kind.get(&rule.kind) {
            None => true,
            Some(existing) => scale_band_rank(rule.min_scale_band) >= scale_band_rank(existing.min_scale_band),
        };
        if replace {
            selected_by_kind.insert(rule.kind, *rule);
        }
    }
    selected_by_kind
        .values()
        .map(|rule| LabelledSignatureInstitution {
            rule: *rule,
            localized_label: resolve_institution_label(rule.kind, style, rule.default_scale),
        })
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
