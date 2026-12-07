//! Port of packages/generator/src/naming/generate-polity-name.ts.
//!
//! Ported so far: `generateMarkovWord`, `generateBurgName`, `toRoman`, `ReligionNamingContext`
//! (what the religions stage reaches). `pickWeightedRule`, `applyStateSuffix`, `generatePolityName`,
//! `generateRiverName` are not yet ported.

use super::build_markov_model::build_markov_model;
use super::run_markov_walk::{capitalize_word, is_valid_generated_word, run_markov_walk, synthesize_fallback_word, Repeatable};
use crate::core::{Biome, Namebase, Prng};
use rustc_hash::FxHashSet;

/// Generates a deterministic order-2 Markov word (with order-1 backoff) honoring `minLength`,
/// `maxLength`, `repeatableLetters`, pronounceability guards, and optional `usedNames` deduplication.
pub fn generate_markov_word(base: &Namebase, rng: &mut Prng, mut used_names: Option<&mut FxHashSet<String>>) -> String {
    let min_len = (base.min_length.min(base.max_length) as i64).max(1);
    let max_len = min_len.max(base.max_length as i64);
    let repeatable: Repeatable = base.repeatable_letters.to_lowercase().chars().collect();
    let model = build_markov_model(&base.words);

    let max_attempts = if used_names.is_some() { 48 } else { 28 };
    for attempt in 0..max_attempts {
        let Some(word) = run_markov_walk(&model, min_len, max_len, &repeatable, rng, attempt) else {
            continue;
        };
        if let Some(u) = used_names.as_deref_mut() {
            if u.contains(&word) {
                continue;
            }
            u.insert(word.clone());
        }
        return word;
    }

    for fb in 0..32 {
        let word = synthesize_fallback_word(&model, min_len, max_len, &repeatable, rng, fb);
        if is_valid_generated_word(&word.to_lowercase(), min_len, max_len, &repeatable) {
            match used_names.as_deref_mut() {
                None => return word,
                Some(u) => {
                    if !u.contains(&word) {
                        u.insert(word.clone());
                        return word;
                    }
                }
            }
        }
    }

    let base_word = synthesize_fallback_word(&model, min_len, max_len, &repeatable, rng, 99);
    let Some(u) = used_names else {
        return base_word;
    };
    if !u.contains(&base_word) {
        u.insert(base_word.clone());
        return base_word;
    }

    let mut alphabet: Vec<char> = model.consonants.clone();
    alphabet.extend(model.vowels.iter().copied());
    let lower: Vec<char> = base_word.to_lowercase().chars().collect();
    let mut pos = lower.len() as i64 - 1;
    while pos >= 1 {
        for &ch in &alphabet {
            let mut trial = lower.clone();
            trial[pos as usize] = ch;
            let joined: String = trial.iter().collect();
            if is_valid_generated_word(&joined, min_len, max_len, &repeatable) {
                let cap = capitalize_word(&joined);
                if !u.contains(&cap) {
                    u.insert(cap.clone());
                    return cap;
                }
            }
        }
        pos -= 1;
    }

    u.insert(base_word.clone());
    base_word
}

/// `generateBurgName`.
pub fn generate_burg_name(base: &Namebase, rng: &mut Prng, used_names: Option<&mut FxHashSet<String>>) -> String {
    generate_markov_word(base, rng, used_names)
}

/// `toRoman(n)`.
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
