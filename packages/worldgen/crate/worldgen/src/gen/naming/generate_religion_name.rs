//! Port of packages/generator/src/naming/generate-religion-name.ts.
//!
//! Ported so far: `generateReligionName`, `generateReligionTenets` (what the religions stage
//! reaches). `generateLanguageName`, `formEthnonym` and the rest are not yet ported.

use super::generate_polity_name::{generate_markov_word, to_roman, ReligionNamingContext};
use crate::core::{Biome, Deity, Namebase, Prng, ReligionExclusivity, ReligionForm, ReligionOriginKind, ReligionOutreach};
use rustc_hash::FxHashSet;

/// Generates a distinct, culturally grounded religion name reflecting paradigm and lineage.
pub fn generate_religion_name(
    base: &Namebase,
    form: ReligionForm,
    origin_kind: ReligionOriginKind,
    deities: &[Deity],
    rng: &mut Prng,
    context: &ReligionNamingContext,
    mut used_names: Option<&mut FxHashSet<String>>,
) -> String {
    let supreme = match deities.first() {
        Some(d) => d.name.clone(),
        None => generate_markov_word(base, rng, None),
    };
    let second = deities.get(1).map(|d| d.name.clone());
    let hearth = match context.hearth_name.as_deref().map(|h| h.trim_matches(fmg_js::num::is_js_whitespace)) {
        Some(h) if !h.is_empty() => h.to_string(),
        _ => generate_markov_word(base, rng, None),
    };

    let build_candidates = |stem: &str| -> Vec<String> {
        if origin_kind == ReligionOriginKind::Schism {
            let parent_short = context
                .parent_name
                .as_deref()
                .and_then(|p| p.split(' ').next_back())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| supreme.clone());
            return vec![
                format!("{hearth} Rite"),
                format!("Reformed {parent_short}"),
                format!("Free Order of {supreme}"),
                format!("New {stem} Covenant"),
            ];
        }
        if origin_kind == ReligionOriginKind::Syncretic {
            return vec![
                format!("{hearth} Concord"),
                format!("Harmonized Way of {stem}"),
                format!("Twin-Rite of {hearth}"),
                format!("United {stem} Accord"),
            ];
        }
        match form {
            ReligionForm::Pantheon => vec![
                format!("{supreme} Pantheon"),
                format!("Rites of {stem}"),
                format!("The {stem} Divines"),
                format!("Circle of {supreme}"),
            ],
            ReligionForm::Sovereign => match &second {
                Some(second) => vec![
                    format!("Twin Scales of {supreme} & {second}"),
                    format!("Order of {supreme}"),
                    format!("The {stem} Creed"),
                    format!("Faith of {supreme}"),
                ],
                None => vec![
                    format!("Faith of {supreme}"),
                    format!("Order of {supreme}"),
                    format!("The {stem} Orthodoxy"),
                    format!("Crown of {supreme}"),
                ],
            },
            ReligionForm::Animism => vec![
                format!("Spirits of {hearth}"),
                format!("{stem} Spirit-Lore"),
                format!("Keepers of {stem}"),
                format!("The {hearth} Whisper"),
            ],
            ReligionForm::Veneration => vec![
                format!("Ancestors of {stem}"),
                format!("Lineage of {supreme}"),
                format!("The {stem} Forebears"),
                format!("Hearth of {supreme}"),
            ],
            ReligionForm::Patron => vec![
                format!("Court of {supreme}"),
                format!("Oath of {supreme}"),
                format!("Dominion of {supreme}"),
                format!("Sanctuary of {supreme}"),
            ],
            ReligionForm::Discipline => vec![
                format!("Way of {stem}"),
                format!("Path of {supreme}"),
                format!("{stem} Discipline"),
                format!("Stillness of {hearth}"),
            ],
            ReligionForm::Communion => vec![
                format!("Chorus of {stem}"),
                format!("The {stem} Concordance"),
                format!("Weave of {supreme}"),
                format!("Unison of {hearth}"),
            ],
            ReligionForm::Mystery => vec![
                format!("Covenant of {supreme}"),
                format!("Veil of {stem}"),
                format!("House of {supreme}"),
                format!("The {stem} Pact"),
            ],
        }
    };

    for _attempt in 0..12 {
        let stem = generate_markov_word(base, rng, None);
        let candidates = build_candidates(&stem);
        let start = rng.int(0.0, candidates.len() as f64 - 1.0) as usize;
        for i in 0..candidates.len() {
            let cand = &candidates[(start + i) % candidates.len()];
            match used_names.as_deref_mut() {
                None => return cand.clone(),
                Some(u) => {
                    if !u.contains(cand) {
                        u.insert(cand.clone());
                        return cand.clone();
                    }
                }
            }
        }
    }

    let fallback_base = build_candidates(&generate_markov_word(base, rng, None)).swap_remove(0);
    for i in 2..=50 {
        let cand = format!("{fallback_base} {}", to_roman(i as f64));
        match used_names.as_deref_mut() {
            None => return cand,
            Some(u) => {
                if !u.contains(&cand) {
                    u.insert(cand.clone());
                    return cand;
                }
            }
        }
    }
    if let Some(u) = used_names {
        u.insert(fallback_base.clone());
    }
    fallback_base
}

/// Generates 2-3 behavioral tenets grounded in paradigm, exclusivity, outreach, and hearth ecology.
pub fn generate_religion_tenets(
    form: ReligionForm,
    exclusivity: ReligionExclusivity,
    outreach: ReligionOutreach,
    rng: &mut Prng,
    context: &ReligionNamingContext,
) -> Vec<String> {
    let paradigm_tenets: &[&str] = match form {
        ReligionForm::Pantheon => &["Seasonal Offerings", "Craft-Patron Shrines", "Civic Festivals"],
        ReligionForm::Sovereign => &["Sacred Canon", "Unified Liturgy", "Divine Mandate"],
        ReligionForm::Animism => &["Sacred Landmarks", "Spirit Appeasement", "Seasonal Taboos"],
        ReligionForm::Veneration => &["Ancestral Memorials", "Lineage Oaths", "Burial Reverence"],
        ReligionForm::Patron => &["Pilgrimage Mandate", "Living Tribute", "Direct Intercession"],
        ReligionForm::Discipline => &["Monastic Retreat", "Contemplative Study", "Ascetic Mastery"],
        ReligionForm::Communion => &["Shared Chorus", "Consensus Rites", "Unbroken Accord"],
        ReligionForm::Mystery => &["Oath-Bound Secrecy", "Initiation Trials", "Hidden Bargains"],
    };
    let exclusivity_tenet = match exclusivity {
        ReligionExclusivity::Exclusive => "Strict Orthodoxy",
        ReligionExclusivity::Pluralist => "Civic Tolerance",
        ReligionExclusivity::Syncretic => "Syncretic Absorption",
    };
    let outreach_tenet = match outreach {
        ReligionOutreach::Missionary => "Proselytizing Orders",
        ReligionOutreach::Communal => "Communal Hospitality",
        ReligionOutreach::Insular => "Closed Fellowship",
    };

    let mut out: Vec<String> = vec![rng.pick(paradigm_tenets).to_string()];

    let b = context.biome;
    let is_forest = b.is_some_and(|b| b.as_str().contains("forest"));
    let is_arid = b == Some(Biome::Desert);
    let is_tundra = b == Some(Biome::Tundra) || b == Some(Biome::Ice);
    let is_steppe =
        matches!(b, Some(Biome::TemperateGrassland) | Some(Biome::Savanna) | Some(Biome::MediterraneanScrub));
    let has_harbor = context.has_harbor == Some(true);
    let is_highland = context.is_highland == Some(true);
    let has_river = context.has_river == Some(true);
    use ReligionForm as F;
    if has_harbor && matches!(form, F::Animism | F::Pantheon | F::Patron) {
        out.push("Tidal Offerings".into());
    } else if is_highland && matches!(form, F::Discipline | F::Animism) {
        out.push("Highland Sanctuaries".into());
    } else if (has_river || b == Some(Biome::Wetland)) && form == F::Animism {
        out.push("Sacred Waters".into());
    } else if is_arid && matches!(form, F::Animism | F::Discipline | F::Veneration) {
        out.push("Oasis Custodianship".into());
    } else if is_tundra && matches!(form, F::Animism | F::Veneration) {
        out.push("Hearth-Keeping".into());
    } else if is_forest && form == F::Animism {
        out.push("Sacred Groves".into());
    } else if is_steppe && form == F::Animism {
        out.push("Open-Sky Rites".into());
    } else {
        out.push(outreach_tenet.into());
    }

    if !out.iter().any(|t| t == exclusivity_tenet) {
        out.push(exclusivity_tenet.into());
    }
    out.truncate(3);
    out
}
