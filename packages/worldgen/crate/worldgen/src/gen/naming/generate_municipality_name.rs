//! `generateMunicipalityName` of packages/generator/src/naming/generate-province-name.ts.

use super::build_markov_model::js_trim;
use super::generate_polity_name::{to_roman, NameSet};
use super::generate_province_name::SubdivisionName;
use super::run_markov_walk::capitalize_word;
use crate::core::{PolityRegime, Prng};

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
