//! `generateLanguageName` and the glottonym helpers it uses (naming/religion-names.ts).

use super::build_markov_model::{is_vowel_char, js_trim};
use super::generate_polity_name::{generate_markov_word, strip_trailing_vowels, to_roman, NameSet};
use crate::core::{CultureType, LanguageKind, LanguageStatus, Namebase, Prng};
/// `DIALECT_QUALIFIERS[cultureType]`.
fn dialect_qualifiers(t: CultureType) -> &'static [&'static str] {
    match t {
        CultureType::Naval => &["Coastal", "Maritime", "Pelagic", "Seaboard"],
        CultureType::Highland => &["Highland", "Upland", "Mountain", "Crag"],
        CultureType::River => &["River", "Valley", "Delta", "Riparian"],
        CultureType::Lake => &["Lakeshore", "Basin", "Mere", "Inland"],
        CultureType::Nomadic => &["Steppe", "Plains", "Nomad", "Frontier"],
        CultureType::Hunting => &["Forest", "Woodland", "Timber", "Sylvan"],
        CultureType::Generic => &["Low", "Court", "Marcher", "Northern", "Southern", "Eastern", "Western"],
    }
}

const CLASSICAL_PREFIXES: [&str; 3] = ["Classical", "Old", "High"];

/// `stem.replace(/[^a-zA-ZÀ-ɏ]/g, '')`, then the `'Vael'` fallback for short stems.
pub(super) fn glottonym_base_word(stem: &str) -> String {
    let clean: String = stem.chars().filter(|&c| c.is_ascii_alphabetic() || ('\u{C0}'..='\u{24F}').contains(&c)).collect();
    if clean.chars().count() >= 3 {
        clean
    } else {
        "Vael".to_string()
    }
}

/// `/[aeiouy…]$/i.test(baseWord)`.
pub(super) fn ends_with_vowel(s: &str) -> bool {
    s.chars().last().is_some_and(is_vowel_char)
}

/// `formGlottonym`.
fn form_glottonym(stem: &str, rng: &mut Prng) -> String {
    let base_word = glottonym_base_word(stem);
    if ends_with_vowel(&base_word) {
        let trimmed = strip_trailing_vowels(&base_word);
        let root = if trimmed.chars().count() >= 3 { trimmed } else { base_word.clone() };
        let suffix = rng.pick(&["an", "ic", "ian", "ish", "i", "ese"]);
        return format!("{root}{suffix}");
    }
    let suffix = rng.pick(&["ic", "ian", "an", "ish", "i", "ese"]);
    format!("{base_word}{suffix}")
}

/// `LanguageNamingOptions`.
#[derive(Clone, Debug, Default)]
pub struct LanguageNamingOptions {
    pub kind: Option<LanguageKind>,
    pub status: Option<LanguageStatus>,
    pub parent_name: Option<String>,
    pub culture_type: Option<CultureType>,
}

/// `name.replace(/^(Classical|Old|High)\s+/i, '')`.
fn strip_classical_prefix(name: &str) -> &str {
    for prefix in CLASSICAL_PREFIXES {
        let n = prefix.len();
        if name.len() >= n && name.is_char_boundary(n) && name[..n].eq_ignore_ascii_case(prefix) {
            let rest = &name[n..];
            let trimmed = rest.trim_start();
            if trimmed.len() < rest.len() {
                return trimmed;
            }
        }
    }
    name
}

/// `generateLanguageName`.
pub fn generate_language_name(
    base: &Namebase,
    rng: &mut Prng,
    used_names: &mut NameSet,
    options: &LanguageNamingOptions,
) -> String {
    let kind = options.kind.unwrap_or(LanguageKind::Language);
    let status = options.status.unwrap_or(LanguageStatus::Living);
    // `options.parentName ? … : undefined` ('' is falsy).
    let parent_base: Option<String> = match &options.parent_name {
        Some(p) if !p.is_empty() => Some(js_trim(strip_classical_prefix(p)).to_string()),
        _ => None,
    };
    let parent_truthy = parent_base.as_ref().is_some_and(|p| !p.is_empty());

    for attempt in 0..16usize {
        let candidate: String;
        if status == LanguageStatus::Liturgical || status == LanguageStatus::Extinct {
            let root = if attempt < 6 && parent_truthy {
                parent_base.clone().unwrap()
            } else {
                let w = generate_markov_word(base, rng, None);
                form_glottonym(&w, rng)
            };
            let prefix = CLASSICAL_PREFIXES
                [((rng.int(0.0, CLASSICAL_PREFIXES.len() as f64 - 1.0) as usize) + attempt) % CLASSICAL_PREFIXES.len()];
            candidate = format!("{prefix} {root}");
        } else if kind == LanguageKind::Dialect && parent_truthy {
            let use_regional = attempt < 10 && rng.next() < 0.6;
            if use_regional {
                let quals = dialect_qualifiers(options.culture_type.unwrap_or(CultureType::Generic));
                let qual = quals[((rng.int(0.0, quals.len() as f64 - 1.0) as usize) + attempt) % quals.len()];
                candidate = format!("{qual} {}", parent_base.as_ref().unwrap());
            } else {
                let w = generate_markov_word(base, rng, None);
                candidate = form_glottonym(&w, rng);
            }
        } else {
            let w = generate_markov_word(base, rng, None);
            candidate = form_glottonym(&w, rng);
        }

        if !used_names.contains(&candidate) {
            used_names.insert(candidate.clone());
            return candidate;
        }
    }

    let fallback_root = match &parent_base {
        Some(p) => p.clone(),
        None => {
            let w = generate_markov_word(base, rng, None);
            form_glottonym(&w, rng)
        }
    };
    for i in 2..=99 {
        let fallback = format!("{fallback_root} {}", to_roman(i as f64));
        if !used_names.contains(&fallback) {
            used_names.insert(fallback.clone());
            return fallback;
        }
    }
    used_names.insert(fallback_root.clone());
    fallback_root
}
