//! Generate province name (`ProvinceNamingOptions`, `SubdivisionName`, `generate_culture_ethnonym`, `generate_province_name`) for naming.

use super::build_markov_model::js_trim;
use super::generate_polity_name::{apply_state_suffix, generate_markov_word, to_roman, NameSet};
use super::generate_religion_name::{ethnonym_qualifiers, form_ethnonym, CultureEthnonymOptions};
use super::run_markov_walk::capitalize_word;
use super::state_suffix_rules::{pick_weighted_rule, regime_suffix_rules, SuffixRules};
use crate::core::{CultureType, Namebase, PolityRegime, Prng, StateSuffixRule};

/// `generateCultureEthnonym`.
pub fn generate_culture_ethnonym(
    base: &Namebase,
    culture_type: CultureType,
    rng: &mut Prng,
    used_names: &mut NameSet,
    options: &CultureEthnonymOptions<'_>,
) -> String {
    let avoid = options.avoid_names;
    let is_taken = |used: &NameSet, name: &str| used.contains(name) || avoid.is_some_and(|a| a.contains(name));

    for attempt in 0..24usize {
        let candidate: String;
        if options.qualifier && options.parent_stem.as_ref().is_some_and(|p| !p.is_empty()) {
            let quals = ethnonym_qualifiers(culture_type);
            let qual = quals[((rng.int(0.0, quals.len() as f64 - 1.0) as usize) + attempt) % quals.len()];
            candidate = format!("{qual} {}", options.parent_stem.as_ref().unwrap());
        } else {
            let stem = generate_markov_word(base, rng, None);
            candidate = form_ethnonym(&stem, rng, attempt);
        }
        if !is_taken(used_names, &candidate) {
            used_names.insert(candidate.clone());
            return candidate;
        }
    }

    let fallback_stem = match &options.parent_stem {
        Some(p) => p.clone(),
        None => {
            let w = generate_markov_word(base, rng, None);
            form_ethnonym(&w, rng, 0)
        }
    };
    let quals = ethnonym_qualifiers(culture_type);
    for qual in quals {
        let qualified = format!("{qual} {fallback_stem}");
        if !is_taken(used_names, &qualified) {
            used_names.insert(qualified.clone());
            return qualified;
        }
    }
    for i in 2..=99 {
        let fallback = format!("{fallback_stem} {}", to_roman(i as f64));
        if !is_taken(used_names, &fallback) {
            used_names.insert(fallback.clone());
            return fallback;
        }
    }
    used_names.insert(fallback_stem.clone());
    fallback_stem
}

const CITY_STATE_PROVINCE_FORMS: [&str; 2] = ["Free Territory", "City-District"];

fn capital_province_forms(regime: PolityRegime) -> &'static [&'static str] {
    match regime {
        PolityRegime::Monarchy => &["Crownland", "Royal Demesne", "Grand Duchy"],
        PolityRegime::Republic => &["Capital District", "Metropolitan Province", "Federal District"],
        PolityRegime::Oligarchy => &["Charter-District", "High Bailiwick", "Council Territory"],
        PolityRegime::Theocracy => &["High See", "Archdiocese", "Sacred See"],
        PolityRegime::Magocracy => &["Grand Conclave", "High Circle", "Spire-District"],
        PolityRegime::Stratocracy => &["High Command", "Citadel District", "Central Command"],
        PolityRegime::Confederation => &["Federal Canton", "Capital Shire", "Seat-Land"],
    }
}

fn border_province_forms(regime: PolityRegime) -> Option<&'static [&'static str]> {
    match regime {
        PolityRegime::Monarchy => Some(&["March", "Margraviate"]),
        PolityRegime::Stratocracy => Some(&["Border Command", "March"]),
        _ => None,
    }
}

fn standard_province_forms(regime: PolityRegime) -> &'static [&'static str] {
    match regime {
        PolityRegime::Monarchy => &["Duchy", "County", "Earldom", "Principality", "Barony"],
        PolityRegime::Republic => &["Province", "State", "Department", "Canton", "District"],
        PolityRegime::Oligarchy => &["Bailiwick", "Prefecture", "Territory", "Charter-Land"],
        PolityRegime::Theocracy => &["Diocese", "Bishopric", "Prelature", "Exarchate"],
        PolityRegime::Magocracy => &["Circle", "Reach", "Conclave", "Canton"],
        PolityRegime::Stratocracy => &["Command", "Military District", "Garrison", "Prefecture"],
        PolityRegime::Confederation => &["Canton", "Free Land", "Shire", "League-Land"],
    }
}

const PROVINCE_REGIONAL_SUFFIXES: [&str; 7] = ["ia", "land", "mark", "shire", "vale", "reach", "an"];

/// `ProvinceNamingOptions`.
#[derive(Default)]
pub struct ProvinceNamingOptions<'a> {
    pub is_capital_province: bool,
    pub is_border_province: bool,
    pub is_city_state: bool,
    pub used_names: Option<&'a mut NameSet>,
}

/// A generated subdivision name: `{ name, form, fullName }`.
#[derive(Clone, Debug)]
pub struct SubdivisionName {
    pub name: String,
    pub form: String,
    pub full_name: String,
}

/// The administrative form of a province: a city-state's, the capital's, a border march or the
/// regime's standard forms.
fn province_form(regime: PolityRegime, rng: &mut Prng, options: &ProvinceNamingOptions<'_>) -> String {
    if options.is_city_state {
        rng.pick(&CITY_STATE_PROVINCE_FORMS).to_string()
    } else if options.is_capital_province {
        rng.pick(capital_province_forms(regime)).to_string()
    } else if let (true, Some(border)) = (options.is_border_province, border_province_forms(regime)) {
        let border_chance = if regime == PolityRegime::Stratocracy { 0.55 } else { 0.45 };
        if rng.next() < border_chance {
            rng.pick(border).to_string()
        } else {
            rng.pick(standard_province_forms(regime)).to_string()
        }
    } else {
        rng.pick(standard_province_forms(regime)).to_string()
    }
}

/// `tryAccept`: the trimmed candidate, claimed in `used_names`, unless it is empty or taken.
fn try_accept(used_names: &mut Option<&mut NameSet>, cand: String) -> Option<String> {
    let trimmed = js_trim(&cand);
    if trimmed.is_empty() {
        return None;
    }
    if used_names.as_deref().is_some_and(|u| u.contains(trimmed)) {
        return None;
    }
    let trimmed = trimmed.to_string();
    if let Some(u) = used_names.as_deref_mut() {
        u.insert(trimmed.clone());
    }
    Some(trimmed)
}

/// A name derived from the seat's: under a weighted suffix rule, else under the first rule or
/// regional suffix that gives a free name.
fn seat_derived_name(clean_seat: &str, rules: &SuffixRules<'_>, rng: &mut Prng, used_names: &mut Option<&mut NameSet>) -> Option<String> {
    let suffix_pool = &rules.pool;
    let unconditional_rules = &rules.unconditional_rules;
    let picked_rule = pick_weighted_rule(suffix_pool, rng);
    let mut name = try_accept(used_names, apply_state_suffix(clean_seat, &picked_rule.suffix));
    if name.is_none() {
        for rule in suffix_pool.iter().chain(unconditional_rules.iter()) {
            name = try_accept(used_names, apply_state_suffix(clean_seat, &rule.suffix));
            if name.is_some() {
                break;
            }
        }
    }
    if name.is_none() {
        for suf in PROVINCE_REGIONAL_SUFFIXES {
            name = try_accept(used_names, apply_state_suffix(clean_seat, suf));
            if name.is_some() {
                break;
            }
        }
    }
    name
}

/// A name coined from the namebase: up to 16 stems, the earlier ones sometimes under a suffix rule.
fn coined_province_name(base: &Namebase, rules: &SuffixRules<'_>, rng: &mut Prng, used_names: &mut Option<&mut NameSet>) -> Option<String> {
    let suffix_pool = &rules.pool;
    for attempt in 0..16 {
        let stem = generate_markov_word(base, rng, None);
        let cand = if attempt < 8 && rng.next() < 0.45 {
            let rule = pick_weighted_rule(suffix_pool, rng);
            apply_state_suffix(&stem, &rule.suffix)
        } else {
            stem
        };
        let name = try_accept(used_names, cand);
        if name.is_some() {
            return name;
        }
    }
    None
}

/// The last resort: the seat's name under the first suffix rule, numbered; unnumbered, and
/// claimed whether free or not, when every number is taken.
fn numbered_province_name(clean_seat: &str, rules: &SuffixRules<'_>, used_names: &mut Option<&mut NameSet>) -> String {
    let suffix_pool = &rules.pool;
    let fallback_base = apply_state_suffix(clean_seat, suffix_pool.first().map(|r| r.suffix.as_str()).unwrap_or("ia"));
    for i in 2..=99 {
        if let Some(name) = try_accept(used_names, format!("{fallback_base} {}", to_roman(i as f64))) {
            return name;
        }
    }
    if let Some(u) = used_names.as_deref_mut() {
        u.insert(fallback_base.clone());
    }
    fallback_base
}

/// `generateProvinceName`.
pub fn generate_province_name(
    base: &Namebase,
    regime: PolityRegime,
    seat_name: &str,
    rng: &mut Prng,
    options: ProvinceNamingOptions<'_>,
) -> SubdivisionName {
    let form = province_form(regime, rng, &options);
    let mut used_names = options.used_names;

    let clean_seat = if !js_trim(seat_name).is_empty() {
        capitalize_word(js_trim(seat_name))
    } else {
        generate_markov_word(base, rng, None)
    };

    let ia_rule = StateSuffixRule { suffix: "ia".to_string(), weight: Some(1.0), regimes: None };
    let rules = regime_suffix_rules(base, regime, &ia_rule);

    let mut name: Option<String> = None;
    let prefer_seat_derived = rng.next() < 0.55;

    if prefer_seat_derived {
        name = seat_derived_name(&clean_seat, &rules, rng, &mut used_names);
    }
    if name.is_none() {
        name = coined_province_name(base, &rules, rng, &mut used_names);
    }
    let name = match name {
        Some(name) => name,
        None => numbered_province_name(&clean_seat, &rules, &mut used_names),
    };
    let full_name = format!("{form} of {name}");
    SubdivisionName { name, form, full_name }
}
