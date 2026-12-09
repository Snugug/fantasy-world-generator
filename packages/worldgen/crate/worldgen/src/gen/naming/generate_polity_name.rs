//! Port of packages/generator/src/naming/generate-polity-name.ts.

use super::build_markov_model::{build_markov_model, default_regime_titles, is_vowel_char, js_trim};
use super::run_markov_walk::{capitalize_word, is_valid_generated_word, run_markov_walk, synthesize_fallback_word, CharSet};
use crate::core::{Biome, Namebase, PolityRegime, Prng, StateSuffixRule};
use rustc_hash::FxHashSet;

/// A `Set<string>` of names (only `has` / `add` are used, so iteration order is never observed).
pub type NameSet = FxHashSet<String>;

/// `generateMarkovWord`.
pub fn generate_markov_word(base: &Namebase, rng: &mut Prng, mut used_names: Option<&mut NameSet>) -> String {
    let min_len = fmg_js::max(1.0, fmg_js::min(base.min_length as f64, base.max_length as f64)) as usize;
    let max_len = fmg_js::max(min_len as f64, base.max_length as f64) as usize;
    let repeatable: CharSet = base.repeatable_letters.to_lowercase().chars().collect();
    let model = build_markov_model(&base.words);

    let max_attempts = if used_names.is_some() { 48 } else { 28 };
    for attempt in 0..max_attempts {
        let Some(word) = run_markov_walk(&model, min_len, max_len, &repeatable, rng, attempt) else {
            continue;
        };
        if let Some(u) = used_names.as_deref() {
            if u.contains(&word) {
                continue;
            }
        }
        if let Some(u) = used_names.as_deref_mut() {
            u.insert(word.clone());
        }
        return word;
    }

    for fb in 0..32 {
        let word = synthesize_fallback_word(&model, min_len, max_len, &repeatable, rng, fb);
        if is_valid_generated_word(&word.to_lowercase(), min_len, max_len, &repeatable) {
            let taken = used_names.as_deref().is_some_and(|u| u.contains(&word));
            if !taken {
                if let Some(u) = used_names.as_deref_mut() {
                    u.insert(word.clone());
                }
                return word;
            }
        }
    }

    let base_word = synthesize_fallback_word(&model, min_len, max_len, &repeatable, rng, 99);
    let Some(used) = used_names else {
        return base_word;
    };
    if !used.contains(&base_word) {
        used.insert(base_word.clone());
        return base_word;
    }

    let mut alphabet: Vec<char> = model.consonants.clone();
    alphabet.extend_from_slice(&model.vowels);
    let lower: Vec<char> = base_word.to_lowercase().chars().collect();
    let mut pos = lower.len() as isize - 1;
    while pos >= 1 {
        for &ch in &alphabet {
            let mut trial = lower.clone();
            trial[pos as usize] = ch;
            let joined: String = trial.iter().collect();
            if is_valid_generated_word(&joined, min_len, max_len, &repeatable) {
                let cap = capitalize_word(&joined);
                if !used.contains(&cap) {
                    used.insert(cap.clone());
                    return cap;
                }
            }
        }
        pos -= 1;
    }

    used.insert(base_word.clone());
    base_word
}

/// `generateBurgName`.
pub fn generate_burg_name(base: &Namebase, rng: &mut Prng, used_names: Option<&mut NameSet>) -> String {
    generate_markov_word(base, rng, used_names)
}

/// `pickWeightedRule`.
pub fn pick_weighted_rule<'a>(rules: &[&'a StateSuffixRule], rng: &mut Prng) -> &'a StateSuffixRule {
    let mut total = 0.0;
    for r in rules {
        total += fmg_js::max(0.0, r.weight.unwrap_or(1.0));
    }
    if total <= 0.0 {
        return *rng.pick(rules);
    }
    let mut roll = rng.next() * total;
    for r in rules {
        roll -= fmg_js::max(0.0, r.weight.unwrap_or(1.0));
        if roll <= 0.0 {
            return r;
        }
    }
    rules[rules.len() - 1]
}

/// `TRAILING_VOWELS_RE` replace: drops the trailing run of vowels.
pub fn strip_trailing_vowels(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    let mut end = chars.len();
    while end > 0 && is_vowel_char(chars[end - 1]) {
        end -= 1;
    }
    chars[..end].iter().collect()
}

/// `applyStateSuffix`.
pub fn apply_state_suffix(stem: &str, raw_suffix: &str) -> String {
    let suffix = js_trim(raw_suffix.trim_start_matches('-')).to_lowercase();
    let base_stem = js_trim(stem);
    if base_stem.is_empty() {
        return capitalize_word(if suffix.is_empty() { "ia" } else { &suffix });
    }
    if suffix.is_empty() {
        return capitalize_word(base_stem);
    }

    let lower_stem = base_stem.to_lowercase();
    let suffix_len = suffix.chars().count();
    if lower_stem.ends_with(&suffix) && lower_stem.chars().count() > suffix_len + 2 {
        return capitalize_word(base_stem);
    }

    let mut root: String = base_stem.to_string();
    let suffix_first = suffix.chars().next().unwrap();
    if is_vowel_char(suffix_first) {
        let stripped = strip_trailing_vowels(base_stem);
        let last_seg_after_hyphen = stripped.split('-').next_back().unwrap_or("");
        if stripped.chars().count() >= 2 && (!base_stem.contains('-') || !last_seg_after_hyphen.is_empty()) {
            root = stripped;
        }
    } else if let Some(last) = root.chars().last() {
        if last.to_lowercase().eq(std::iter::once(suffix_first)) && root.chars().count() >= 3 {
            root.pop();
        }
    }

    capitalize_word(&(root + &suffix))
}

/// `toRoman`.
pub fn to_roman(n: f64) -> String {
    const NUMERALS: [(f64, &str); 5] = [(10.0, "X"), (9.0, "IX"), (5.0, "V"), (4.0, "IV"), (1.0, "I")];
    let mut rem = fmg_js::max(1.0, n.floor());
    let mut out = String::new();
    for (val, sym) in NUMERALS {
        while rem >= val {
            out.push_str(sym);
            rem -= val;
        }
    }
    out
}

/// The `options` of `generatePolityName`.
#[derive(Default)]
pub struct PolityNameOptions<'a> {
    pub is_city_state: bool,
    pub used_names: Option<&'a mut NameSet>,
}

/// `generatePolityName`: `(name, fullTitle)`.
pub fn generate_polity_name(
    base: &Namebase,
    regime: PolityRegime,
    capital_name: &str,
    rng: &mut Prng,
    options: PolityNameOptions<'_>,
) -> (String, String) {
    let mut used_names = options.used_names;
    let cap = if !js_trim(capital_name).is_empty() {
        capitalize_word(js_trim(capital_name))
    } else {
        generate_markov_word(base, rng, None)
    };

    if options.is_city_state {
        let base_title = format!("Free City of {cap}");
        let mut candidate = base_title.clone();
        if let Some(u) = used_names.as_deref() {
            if u.contains(&candidate) {
                for i in 2..=25 {
                    let alt = format!("{base_title} {}", to_roman(i as f64));
                    if !u.contains(&alt) {
                        candidate = alt;
                        break;
                    }
                }
            }
        }
        if let Some(u) = used_names.as_deref_mut() {
            u.insert(candidate.clone());
        }
        return (candidate.clone(), candidate);
    }

    let regime_rules: Vec<&StateSuffixRule> = base
        .state_suffix_rules
        .iter()
        .filter(|r| r.regimes.as_ref().is_some_and(|g| !g.is_empty() && g.contains(&regime)))
        .collect();
    let unconditional_rules: Vec<&StateSuffixRule> =
        base.state_suffix_rules.iter().filter(|r| r.regimes.as_ref().is_none_or(|g| g.is_empty())).collect();
    let ia_rule = StateSuffixRule { suffix: "ia".to_string(), weight: Some(1.0), regimes: None };
    let primary_pool: Vec<&StateSuffixRule> = if !regime_rules.is_empty() {
        regime_rules
    } else if !unconditional_rules.is_empty() {
        unconditional_rules.clone()
    } else {
        vec![&ia_rule]
    };

    let selected_rule = pick_weighted_rule(&primary_pool, rng);
    let mut polity_name = apply_state_suffix(&cap, &selected_rule.suffix);

    if let Some(used) = used_names.as_deref() {
        if used.contains(&polity_name) {
            let mut resolved = false;
            let ia_rule2 = StateSuffixRule { suffix: "ia".to_string(), weight: Some(1.0), regimes: None };
            let mut fallback_rules: Vec<&StateSuffixRule> = primary_pool.clone();
            fallback_rules.extend(unconditional_rules.iter().copied());
            fallback_rules.push(&ia_rule2);
            for rule in &fallback_rules {
                let candidate = apply_state_suffix(&cap, &rule.suffix);
                if !used.contains(&candidate) {
                    polity_name = candidate;
                    resolved = true;
                    break;
                }
            }
            if !resolved {
                for _attempt in 0..16 {
                    let stem = generate_markov_word(base, rng, None);
                    let rule = pick_weighted_rule(&primary_pool, rng);
                    let candidate = apply_state_suffix(&stem, &rule.suffix);
                    if !used.contains(&candidate) {
                        polity_name = candidate;
                        resolved = true;
                        break;
                    }
                }
            }
            if !resolved {
                for i in 2..=25 {
                    let candidate = format!("{polity_name} {}", to_roman(i as f64));
                    if !used.contains(&candidate) {
                        polity_name = candidate;
                        break;
                    }
                }
            }
        }
    }

    if let Some(u) = used_names.as_deref_mut() {
        u.insert(polity_name.clone());
    }

    let custom_titles = base.regime_titles.get(regime.as_str());
    let title: String = match custom_titles {
        Some(t) if !t.is_empty() => rng.pick(t).clone(),
        _ => rng.pick(default_regime_titles(regime)).to_string(),
    };
    let full_title =
        if title.contains("{name}") { title.replace("{name}", &polity_name) } else { format!("{title} of {polity_name}") };

    (polity_name, full_title)
}

/// `generateRiverName`.
pub fn generate_river_name(base: &Namebase, rng: &mut Prng, mut used_names: Option<&mut NameSet>) -> String {
    for _attempt in 0..32 {
        let stem = generate_markov_word(base, rng, None);
        let river_name = format!("{stem} River");
        if !used_names.as_deref().is_some_and(|u| u.contains(&river_name)) {
            if let Some(u) = used_names.as_deref_mut() {
                u.insert(river_name.clone());
            }
            return river_name;
        }
    }

    let fallback_stem = generate_markov_word(base, rng, None);
    for i in 2..=50 {
        let candidate = format!("{fallback_stem} River {}", to_roman(i as f64));
        if !used_names.as_deref().is_some_and(|u| u.contains(&candidate)) {
            if let Some(u) = used_names.as_deref_mut() {
                u.insert(candidate.clone());
            }
            return candidate;
        }
    }

    let final_name = format!("{fallback_stem} River");
    if let Some(u) = used_names.as_deref_mut() {
        u.insert(final_name.clone());
    }
    final_name
}

/// `ReligionNamingContext`.
#[derive(Clone, Debug, Default)]
pub struct ReligionNamingContext {
    pub biome: Option<Biome>,
    pub has_harbor: Option<bool>,
    pub has_river: Option<bool>,
    pub is_highland: Option<bool>,
    pub hearth_name: Option<String>,
    pub parent_name: Option<String>,
    pub secondary_parent_name: Option<String>,
}
