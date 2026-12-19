//! Port of packages/generator/src/naming/generate-religion-name.ts.
//!
//! Ported: the ethnonym helpers (`formEthnonym`, `ETHNONYM_QUALIFIERS`) and
//! `generateReligionName` / `generateReligionTenets` (religions stage). Language names are in
//! `generate_language_name`.

use super::generate_language_name::{ends_with_vowel, glottonym_base_word};
use super::generate_polity_name::{generate_markov_word, strip_trailing_vowels, to_roman, NameSet, ReligionNamingContext};
use crate::core::{
    Biome, CultureType, Deity, Namebase, Prng, ReligionExclusivity, ReligionForm, ReligionOriginKind,
    ReligionOutreach,
};
use rustc_hash::FxHashSet;

const ETHNONYM_VOWEL_SUFFIXES: [&str; 6] = ["n", "an", "i", "te", "ni", "ri"];

const ETHNONYM_CONSONANT_SUFFIXES: [&str; 8] = ["i", "an", "ian", "ite", "en", "ai", "ish", "ic"];

/// `ETHNONYM_QUALIFIERS[cultureType]`.
pub fn ethnonym_qualifiers(t: CultureType) -> &'static [&'static str] {
    match t {
        CultureType::Naval => &["Coastal", "Maritime", "Pelagic"],
        CultureType::Highland => &["Highland", "Upland", "Alpine"],
        CultureType::River => &["River", "Valley", "Delta"],
        CultureType::Lake => &["Lakeshore", "Basin", "Mere"],
        CultureType::Nomadic => &["Steppe", "Plains", "Veld"],
        CultureType::Hunting => &["Woodland", "Forest", "Weald"],
        CultureType::Generic => &["Marcher", "Lowland", "Northern", "Southern"],
    }
}

/// `formEthnonym`.
pub fn form_ethnonym(stem: &str, rng: &mut Prng, suffix_offset: usize) -> String {
    let base_word = glottonym_base_word(stem);
    if ends_with_vowel(&base_word) {
        let trimmed = strip_trailing_vowels(&base_word);
        let root = if trimmed.chars().count() >= 3 { trimmed } else { base_word.clone() };
        let n = ETHNONYM_VOWEL_SUFFIXES.len();
        let suffix = ETHNONYM_VOWEL_SUFFIXES[((rng.int(0.0, n as f64 - 1.0) as usize) + suffix_offset) % n];
        return format!("{root}{suffix}");
    }
    let n = ETHNONYM_CONSONANT_SUFFIXES.len();
    let suffix = ETHNONYM_CONSONANT_SUFFIXES[((rng.int(0.0, n as f64 - 1.0) as usize) + suffix_offset) % n];
    format!("{base_word}{suffix}")
}

/// `CultureEthnonymOptions`.
#[derive(Default)]
pub struct CultureEthnonymOptions<'a> {
    pub avoid_names: Option<&'a NameSet>,
    pub qualifier: bool,
    pub parent_stem: Option<String>,
}

/// What a religion's name is built from: its paradigm and lineage, and the names of its chief
/// figures and of its hearth.
struct ReligionNameParts<'a> {
    form: ReligionForm,
    origin_kind: ReligionOriginKind,
    context: &'a ReligionNamingContext,
    supreme: String,
    second: Option<String>,
    hearth: String,
}

impl ReligionNameParts<'_> {
    /// The names of a schism: a rite of its hearth, or a reform of its parent.
    fn schism_candidates(&self, stem: &str) -> Vec<String> {
        let (context, supreme, hearth) = (self.context, &self.supreme, &self.hearth);
        let parent_short = context
            .parent_name
            .as_deref()
            .and_then(|p| p.split(' ').next_back())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| supreme.clone());
        vec![
            format!("{hearth} Rite"),
            format!("Reformed {parent_short}"),
            format!("Free Order of {supreme}"),
            format!("New {stem} Covenant"),
        ]
    }

    /// The names of a syncretic faith: a concord of its hearth.
    fn syncretic_candidates(&self, stem: &str) -> Vec<String> {
        let hearth = &self.hearth;
        vec![
            format!("{hearth} Concord"),
            format!("Harmonized Way of {stem}"),
            format!("Twin-Rite of {hearth}"),
            format!("United {stem} Accord"),
        ]
    }

    /// The names of a sovereign faith: of its rival pair when it has a second deity.
    fn sovereign_candidates(&self, stem: &str) -> Vec<String> {
        let supreme = &self.supreme;
        match &self.second {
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
        }
    }

    /// The four names the religion may take around `stem`, by lineage and then by paradigm.
    fn candidates(&self, stem: &str) -> Vec<String> {
        let (supreme, hearth) = (&self.supreme, &self.hearth);
        if self.origin_kind == ReligionOriginKind::Schism {
            return self.schism_candidates(stem);
        }
        if self.origin_kind == ReligionOriginKind::Syncretic {
            return self.syncretic_candidates(stem);
        }
        match self.form {
            ReligionForm::Pantheon => vec![
                format!("{supreme} Pantheon"),
                format!("Rites of {stem}"),
                format!("The {stem} Divines"),
                format!("Circle of {supreme}"),
            ],
            ReligionForm::Sovereign => self.sovereign_candidates(stem),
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
    }
}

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
    let hearth = match context.hearth_name.as_deref().map(|h| h.trim()) {
        Some(h) if !h.is_empty() => h.to_string(),
        _ => generate_markov_word(base, rng, None),
    };

    let parts = ReligionNameParts { form, origin_kind, context, supreme, second, hearth };
    let build_candidates = |stem: &str| -> Vec<String> { parts.candidates(stem) };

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
