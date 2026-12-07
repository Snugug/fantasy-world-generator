//! Port of packages/generator/src/naming/generate-province-name.ts.

use super::build_markov_model::js_trim;
use super::generate_polity_name::{apply_state_suffix, generate_markov_word, pick_weighted_rule, to_roman, NameSet};
use super::generate_religion_name::{ethnonym_qualifiers, form_ethnonym, CultureEthnonymOptions};
use super::run_markov_walk::capitalize_word;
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

/// `generateProvinceName`.
pub fn generate_province_name(
    base: &Namebase,
    regime: PolityRegime,
    seat_name: &str,
    rng: &mut Prng,
    options: ProvinceNamingOptions<'_>,
) -> SubdivisionName {
    let mut used_names = options.used_names;
    let form: String = if options.is_city_state {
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
    };

    let clean_seat = if !js_trim(seat_name).is_empty() {
        capitalize_word(js_trim(seat_name))
    } else {
        generate_markov_word(base, rng, None)
    };

    let regime_rules: Vec<&StateSuffixRule> = base
        .state_suffix_rules
        .iter()
        .filter(|r| r.regimes.as_ref().is_some_and(|g| !g.is_empty() && g.contains(&regime)))
        .collect();
    let unconditional_rules: Vec<&StateSuffixRule> =
        base.state_suffix_rules.iter().filter(|r| r.regimes.as_ref().is_none_or(|g| g.is_empty())).collect();
    let ia_rule = StateSuffixRule { suffix: "ia".to_string(), weight: Some(1.0), regimes: None };
    let suffix_pool: Vec<&StateSuffixRule> = if !regime_rules.is_empty() {
        regime_rules
    } else if !unconditional_rules.is_empty() {
        unconditional_rules.clone()
    } else {
        vec![&ia_rule]
    };

    let mut try_accept = |cand: String| -> Option<String> {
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
    };

    let mut name: Option<String> = None;
    let prefer_seat_derived = rng.next() < 0.55;

    if prefer_seat_derived {
        let picked_rule = pick_weighted_rule(&suffix_pool, rng);
        name = try_accept(apply_state_suffix(&clean_seat, &picked_rule.suffix));
        if name.is_none() {
            for rule in suffix_pool.iter().chain(unconditional_rules.iter()) {
                name = try_accept(apply_state_suffix(&clean_seat, &rule.suffix));
                if name.is_some() {
                    break;
                }
            }
        }
        if name.is_none() {
            for suf in PROVINCE_REGIONAL_SUFFIXES {
                name = try_accept(apply_state_suffix(&clean_seat, suf));
                if name.is_some() {
                    break;
                }
            }
        }
    }

    if name.is_none() {
        for attempt in 0..16 {
            let stem = generate_markov_word(base, rng, None);
            let cand = if attempt < 8 && rng.next() < 0.45 {
                let rule = pick_weighted_rule(&suffix_pool, rng);
                apply_state_suffix(&stem, &rule.suffix)
            } else {
                stem
            };
            name = try_accept(cand);
            if name.is_some() {
                break;
            }
        }
    }

    if name.is_none() {
        let fallback_base = apply_state_suffix(&clean_seat, suffix_pool.first().map(|r| r.suffix.as_str()).unwrap_or("ia"));
        for i in 2..=99 {
            name = try_accept(format!("{fallback_base} {}", to_roman(i as f64)));
            if name.is_some() {
                break;
            }
        }
        if name.is_none() {
            drop(try_accept);
            if let Some(u) = used_names.as_deref_mut() {
                u.insert(fallback_base.clone());
            }
            name = Some(fallback_base);
        }
    }

    let name = name.unwrap();
    let full_name = format!("{form} of {name}");
    SubdivisionName { name, form, full_name }
}

const fn municipality_forms(regime: PolityRegime) -> &'static [&'static str] {
    match regime {
        PolityRegime::Monarchy => &["Shire", "Borough", "Barony", "Hundred"],
        PolityRegime::Republic => &["Commune", "Municipality", "Township", "District"],
        PolityRegime::Oligarchy => &["Ward", "Bailiwick", "Charter-Town", "Borough"],
        PolityRegime::Theocracy => &["Parish", "Deanery", "Chapter"],
        PolityRegime::Magocracy => &["Precinct", "Canton", "Ward", "Circle-Town"],
        PolityRegime::Stratocracy => &["Sector", "Garrison", "Post", "District"],
        PolityRegime::Confederation => &["Commune", "Parish", "Township", "Borough"],
    }
}

const fn capital_municipality_forms(regime: PolityRegime) -> &'static [&'static str] {
    match regime {
        PolityRegime::Monarchy => &["Royal Borough"],
        PolityRegime::Republic => &["Metropolis", "Capital Commune"],
        PolityRegime::Oligarchy => &["Free Borough"],
        PolityRegime::Theocracy => &["Cathedral Parish"],
        PolityRegime::Magocracy => &["High Precinct"],
        PolityRegime::Stratocracy => &["Central Garrison"],
        PolityRegime::Confederation => &["Capital Commune"],
    }
}

/// `MunicipalityNamingOptions`.
#[derive(Default)]
pub struct MunicipalityNamingOptions<'a> {
    pub is_capital: bool,
    pub is_provincial_seat: bool,
    pub used_names: Option<&'a mut NameSet>,
}

/// `generateMunicipalityName`.
pub fn generate_municipality_name(
    regime: PolityRegime,
    seat_name: &str,
    rng: &mut Prng,
    options: MunicipalityNamingOptions<'_>,
) -> SubdivisionName {
    let form: String = if options.is_capital {
        rng.pick(capital_municipality_forms(regime)).to_string()
    } else if options.is_provincial_seat && regime == PolityRegime::Monarchy {
        rng.pick(&["Shire", "Borough"]).to_string()
    } else {
        rng.pick(municipality_forms(regime)).to_string()
    };

    let base_name = if !js_trim(seat_name).is_empty() { capitalize_word(js_trim(seat_name)) } else { "Township".to_string() };
    let mut used_names = options.used_names;
    let mut name = base_name.clone();
    if let Some(u) = used_names.as_deref() {
        if u.contains(&name) {
            for i in 2..=99 {
                let cand = format!("{base_name} {}", to_roman(i as f64));
                if !u.contains(&cand) {
                    name = cand;
                    break;
                }
            }
        }
    }
    if let Some(u) = used_names.as_deref_mut() {
        u.insert(name.clone());
    }
    let full_name = format!("{form} of {name}");
    SubdivisionName { name, form, full_name }
}
