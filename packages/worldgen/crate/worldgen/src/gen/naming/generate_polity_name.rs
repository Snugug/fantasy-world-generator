//! Generate polity name (`PolityNameOptions`, `ReligionNamingContext`, `generate_markov_word`, `generate_burg_name`) for naming.

use super::build_markov_model::{build_markov_model, default_regime_titles, is_vowel_char, js_trim};
use super::run_markov_walk::{capitalize_word, is_valid_generated_word, run_markov_walk, synthesize_fallback_word, CharSet};
use super::state_suffix_rules::{pick_weighted_rule, regime_suffix_rules, SuffixRules};
use crate::core::{Biome, Namebase, PolityRegime, Prng, StateSuffixRule};
use rustc_hash::FxHashSet;

/// A `Set<string>` of names (only `has` / `add` are used, so iteration order is never observed).
pub type NameSet = FxHashSet<String>;

/// `generateMarkovWord`.
pub fn generate_markov_word(base: &Namebase, rng: &mut Prng, mut used_names: Option<&mut NameSet>) -> String {
    let min_len = f64::max(1.0, f64::min(base.min_length as f64, base.max_length as f64)) as usize;
    let max_len = f64::max(min_len as f64, base.max_length as f64) as usize;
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
    let mut rem = f64::max(1.0, n.floor());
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

/// `Free City of <cap>` as both name and title, numbered when taken; claims it.
fn free_city_name(cap: &str, used_names: &mut Option<&mut NameSet>) -> (String, String) {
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
    (candidate.clone(), candidate)
}

/// A name not in `used` for a polity whose first choice `polity_name` is taken: `cap` under
/// another suffix rule, else a coined stem under a weighted rule, else `polity_name` numbered
/// (or as it is when every number is taken).
fn unused_polity_name(base: &Namebase, rng: &mut Prng, cap: &str, mut polity_name: String, used: &NameSet, rules: &SuffixRules<'_>) -> String {
    let primary_pool = &rules.pool;
    let unconditional_rules = &rules.unconditional_rules;
    let mut resolved = false;
    let ia_rule2 = StateSuffixRule { suffix: "ia".to_string(), weight: Some(1.0), regimes: None };
    let mut fallback_rules: Vec<&StateSuffixRule> = primary_pool.clone();
    fallback_rules.extend(unconditional_rules.iter().copied());
    fallback_rules.push(&ia_rule2);
    for rule in &fallback_rules {
        let candidate = apply_state_suffix(cap, &rule.suffix);
        if !used.contains(&candidate) {
            polity_name = candidate;
            resolved = true;
            break;
        }
    }
    if !resolved {
        for _attempt in 0..16 {
            let stem = generate_markov_word(base, rng, None);
            let rule = pick_weighted_rule(primary_pool, rng);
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
    polity_name
}

/// `fullTitle`: one of the regime's titles (the namebase's own when it has any) around the name.
fn polity_full_title(base: &Namebase, regime: PolityRegime, polity_name: &str, rng: &mut Prng) -> String {
    let custom_titles = base.regime_titles.get(regime.as_str());
    let title: String = match custom_titles {
        Some(t) if !t.is_empty() => rng.pick(t).clone(),
        _ => rng.pick(default_regime_titles(regime)).to_string(),
    };
    if title.contains("{name}") { title.replace("{name}", polity_name) } else { format!("{title} of {polity_name}") }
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
        return free_city_name(&cap, &mut used_names);
    }

    let ia_rule = StateSuffixRule { suffix: "ia".to_string(), weight: Some(1.0), regimes: None };
    let rules = regime_suffix_rules(base, regime, &ia_rule);
    let primary_pool = &rules.pool;

    let selected_rule = pick_weighted_rule(primary_pool, rng);
    let mut polity_name = apply_state_suffix(&cap, &selected_rule.suffix);

    if let Some(used) = used_names.as_deref() {
        if used.contains(&polity_name) {
            polity_name = unused_polity_name(base, rng, &cap, polity_name, used, &rules);
        }
    }

    if let Some(u) = used_names.as_deref_mut() {
        u.insert(polity_name.clone());
    }

    let full_title = polity_full_title(base, regime, &polity_name, rng);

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
