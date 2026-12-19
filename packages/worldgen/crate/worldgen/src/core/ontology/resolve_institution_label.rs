//! Settlement terrain feature tags and culture-/scale-aware institution label resolution.

use super::civic_institution_labels::CIVIC_INSTITUTION_LABELS;
use super::compute_settlement_tech_level::{InstitutionKind, InstitutionScale};
use super::craft_institution_labels::CRAFT_INSTITUTION_LABELS;
use super::historical_architectural_styles::ArchitecturalStyle;
use super::resolve_style_default_wall_topology::sacred_labels;
use fmg_js::js_string_enum;

js_string_enum! {
    pub enum SettlementTerrainFeature {
        Bluffs = "bluffs",
        RiverCrossing = "river-crossing",
        Canals = "canals",
        Island = "island",
        Harbor = "harbor",
    }
}

/// Looks up a style-specific institution label, preferring craft overrides over civic entries.
fn institution_style_label(kind: InstitutionKind, style: ArchitecturalStyle) -> Option<&'static str> {
    let find = |t: &'static [(InstitutionKind, &'static [(ArchitecturalStyle, &'static str)])]| {
        t.iter().find(|(k, _)| *k == kind).map(|(_, by)| *by)
    };
    let by_style = find(CRAFT_INSTITUTION_LABELS).or_else(|| find(CIVIC_INSTITUTION_LABELS))?;
    by_style.iter().find(|(s, _)| *s == style).map(|(_, l)| *l)
}

fn format_default_institution_kind(kind: InstitutionKind) -> String {
    match kind {
        InstitutionKind::Manufactory => return "Factory".to_string(),
        InstitutionKind::Scriptorium => return "Printing House".to_string(),
        _ => {}
    }
    kind.as_str()
        .split('-')
        .map(|part| {
            let mut c = part.chars();
            match c.next() {
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Resolves a canonical InstitutionKind to a culture- and scale-appropriate label.
/// `resolveInstitutionLabel(kind, style, scale = 'standard')`.
pub fn resolve_institution_label(kind: InstitutionKind, style: ArchitecturalStyle, scale: InstitutionScale) -> String {
    if kind == InstitutionKind::Shrine || kind == InstitutionKind::Temple {
        let triad = sacred_labels(style);
        if kind == InstitutionKind::Shrine {
            return (if scale == InstitutionScale::Minor { triad[0] } else { triad[1] }).to_string();
        }
        return (if scale == InstitutionScale::Major || scale == InstitutionScale::Monumental { triad[2] } else { triad[1] })
            .to_string();
    }
    if kind == InstitutionKind::RailStation && scale == InstitutionScale::Monumental {
        return "Central Station".to_string();
    }
    match institution_style_label(kind, style) {
        Some(l) => l.to_string(),
        None => format_default_institution_kind(kind),
    }
}
