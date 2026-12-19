//! Run markov walk helpers (`is_valid_generated_word`, `capitalize_word`, `synthesize_fallback_word`) for naming.

use super::build_markov_model::{
    contains_vowel, contains_vowel_chars, hyphen_count, is_vowel, last_segment_has_vowel, last_segment_length,
    trailing_run_length, MarkovModel,
};
use crate::core::Prng;
use rustc_hash::FxHashSet;

/// The `repeatable` letter set.
pub type CharSet = FxHashSet<char>;

/// The end-of-word sentinel `'$'`.
pub const END: char = '$';

/// `isNextCharAllowed`.
fn is_next_char_allowed(
    chars: &[char],
    next: char,
    min_len: usize,
    max_len: usize,
    repeatable: &CharSet,
    max_consonant_run: usize,
) -> bool {
    let len = chars.len();

    if next == END {
        if len < min_len {
            return false;
        }
        if len == 0 || chars[len - 1] == '-' {
            return false;
        }
        if !last_segment_has_vowel(chars) {
            return false;
        }
        if hyphen_count(chars) > 0 && last_segment_length(chars) < 2 {
            return false;
        }
        if !contains_vowel_chars(chars) {
            return false;
        }
        return true;
    }

    if len >= max_len {
        return false;
    }

    if next == '-' {
        // `len > maxLen - 3` in JS numbers (maxLen >= 1, so maxLen - 3 may be negative).
        if len < 2 || (len as f64) > (max_len as f64 - 3.0) {
            return false;
        }
        if chars[len - 1] == '-' {
            return false;
        }
        if hyphen_count(chars) >= 1 {
            return false;
        }
        if !last_segment_has_vowel(chars) {
            return false;
        }
        return true;
    }

    let prev1 = if len >= 1 { Some(chars[len - 1]) } else { None };
    let prev2 = if len >= 2 { Some(chars[len - 2]) } else { None };
    if Some(next) == prev1 {
        if !repeatable.contains(&next) {
            return false;
        }
        if Some(next) == prev2 {
            return false;
        }
    }

    let next_is_vowel = is_vowel(next);
    if next_is_vowel {
        if trailing_run_length(chars, true) >= 3 {
            return false;
        }
    } else {
        let cons_run = trailing_run_length(chars, false);
        if cons_run >= max_consonant_run {
            return false;
        }
    }

    true
}

/// `hasDisallowedRepeats`.
fn has_disallowed_repeats(word: &str, repeatable: &CharSet) -> bool {
    let lower: Vec<char> = word.to_lowercase().chars().collect();
    let mut run = 1;
    for i in 1..lower.len() {
        let ch = lower[i];
        if ch == lower[i - 1] {
            run += 1;
            if run > 2 || !repeatable.contains(&ch) || ch == '-' {
                return true;
            }
        } else {
            run = 1;
        }
    }
    false
}

/// `isValidGeneratedWord`.
pub fn is_valid_generated_word(raw: &str, min_len: usize, max_len: usize, repeatable: &CharSet) -> bool {
    let len = raw.chars().count();
    if len < min_len || len > max_len {
        return false;
    }
    if raw.starts_with('-') || raw.ends_with('-') || raw.contains("--") {
        return false;
    }
    if has_disallowed_repeats(raw, repeatable) {
        return false;
    }
    if !contains_vowel(raw) {
        return false;
    }
    for seg in raw.split('-') {
        if seg.chars().count() < 2 || !contains_vowel(seg) {
            return false;
        }
    }
    true
}

/// `capitalizeWord`: lower-case, then upper-case every letter at the start or after `-` / whitespace.
pub fn capitalize_word(word: &str) -> String {
    let lower = word.to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut prev: Option<char> = None;
    for ch in lower.chars() {
        let at_boundary = match prev {
            None => true,
            Some(p) => p == '-' || p.is_whitespace(),
        };
        if at_boundary && ch.is_alphabetic() {
            out.extend(ch.to_uppercase());
        } else {
            out.push(ch);
        }
        prev = Some(ch);
    }
    out
}

/// `capitalizeWord(chars.join(''))`.
fn capitalize_chars(chars: &[char]) -> String {
    let s: String = chars.iter().collect();
    capitalize_word(&s)
}

/// `stripDisallowedRepeats`.
fn strip_disallowed_repeats(chars: &[char], repeatable: &CharSet) -> Vec<char> {
    let mut out: Vec<char> = Vec::with_capacity(chars.len());
    for &ch in chars {
        if ch == '-' && (out.is_empty() || out[out.len() - 1] == '-') {
            continue;
        }
        let len = out.len();
        if len >= 1 && out[len - 1] == ch {
            if !repeatable.contains(&ch) || ch == '-' {
                continue;
            }
            if len >= 2 && out[len - 2] == ch {
                continue;
            }
        }
        out.push(ch);
    }
    out
}

/// `synthesizeFallbackWord`.
pub fn synthesize_fallback_word(
    model: &MarkovModel,
    min_len: usize,
    max_len: usize,
    repeatable: &CharSet,
    rng: &mut Prng,
    attempt_offset: usize,
) -> String {
    let mut chars: Vec<char> = Vec::new();
    let n_stems = model.stems.len();
    let s1 = &model.stems[(attempt_offset + rng.int(0.0, n_stems as f64 - 1.0) as usize) % n_stems];
    let s2 = &model.stems[(attempt_offset * 3 + rng.int(0.0, n_stems as f64 - 1.0) as usize) % n_stems];

    // s1.replace(/-/g, '').slice(0, Math.max(2, Math.ceil(s1.length * 0.6)))
    let s1_clean: Vec<char> = s1.iter().copied().filter(|&c| c != '-').collect();
    let take1 = f64::max(2.0, (s1.len() as f64 * 0.6).ceil()) as usize;
    let p1: Vec<char> = s1_clean[..take1.min(s1_clean.len())].to_vec();
    // s2.replace(/-/g, '').slice(Math.floor(s2.length * 0.35))
    let s2_clean: Vec<char> = s2.iter().copied().filter(|&c| c != '-').collect();
    let from2 = (s2.len() as f64 * 0.35).floor() as usize;
    let p2: Vec<char> = if from2 < s2_clean.len() { s2_clean[from2..].to_vec() } else { Vec::new() };

    chars.extend_from_slice(&p1);
    if !chars.is_empty() && !p2.is_empty() && !is_vowel(chars[chars.len() - 1]) && !is_vowel(p2[0]) {
        chars.push(*rng.pick(&model.vowels));
    }
    for &ch in &p2 {
        if chars.len() >= max_len {
            break;
        }
        chars.push(ch);
    }

    let mut cleaned = strip_disallowed_repeats(&chars, repeatable);

    while cleaned.len() < min_len {
        let need_vowel = cleaned.is_empty() || !is_vowel(cleaned[cleaned.len() - 1]);
        let pool = if need_vowel { &model.vowels } else { &model.consonants };
        let candidates: Vec<char> =
            pool.iter().copied().filter(|&ch| is_next_char_allowed(&cleaned, ch, min_len, max_len, repeatable, 3)).collect();
        let picked = if !candidates.is_empty() { *rng.pick(&candidates) } else { *rng.pick(&model.vowels) };
        if !cleaned.is_empty() && picked == cleaned[cleaned.len() - 1] && !repeatable.contains(&picked) {
            let alt = model.vowels.iter().copied().find(|&v| v != picked).unwrap_or('a');
            cleaned.push(alt);
        } else {
            cleaned.push(picked);
        }
        cleaned = strip_disallowed_repeats(&cleaned, repeatable);
    }

    if cleaned.len() > max_len {
        cleaned.truncate(max_len);
    }
    while !cleaned.is_empty() && cleaned[cleaned.len() - 1] == '-' {
        cleaned.pop();
    }
    if !contains_vowel_chars(&cleaned) && !cleaned.is_empty() {
        let last = cleaned.len() - 1;
        cleaned[last] = *rng.pick(&model.vowels);
    }

    capitalize_chars(&cleaned)
}

/// The most consonants a word may run together.
const MAX_CONSONANT_RUN: usize = 3;

/// A character to carry the walk on when the model offers no allowed transition: a vowel after
/// two consonants, a start character for an empty word, else any character; `None` when none fits.
fn pick_bridge_char(model: &MarkovModel, chars: &[char], min_len: usize, max_len: usize, repeatable: &CharSet, rng: &mut Prng) -> Option<char> {
    let max_consonant_run = MAX_CONSONANT_RUN;
    let need_vowel = !chars.is_empty() && trailing_run_length(chars, false) >= 2;
    let bridge_pool: Vec<char> = if need_vowel {
        model.vowels.clone()
    } else if chars.is_empty() {
        model.starts.clone()
    } else {
        let mut v = model.starts.clone();
        v.extend_from_slice(&model.vowels);
        v.extend_from_slice(&model.consonants);
        v
    };
    let valid_bridge: Vec<char> = bridge_pool
        .into_iter()
        .filter(|&ch| is_next_char_allowed(chars, ch, min_len, max_len, repeatable, max_consonant_run))
        .collect();
    if !valid_bridge.is_empty() {
        Some(*rng.pick(&valid_bridge))
    } else {
        None
    }
}

/// `runMarkovWalk`.
pub fn run_markov_walk(
    model: &MarkovModel,
    min_len: usize,
    max_len: usize,
    repeatable: &CharSet,
    rng: &mut Prng,
    attempt: usize,
) -> Option<String> {
    let mut chars: Vec<char> = Vec::with_capacity(max_len + 4);
    let small_corpus = model.word_count < 15;
    let max_consonant_run = MAX_CONSONANT_RUN;
    let empty: Vec<char> = Vec::new();
    let mut valid2: Vec<char> = Vec::new();
    let mut valid1: Vec<char> = Vec::new();

    for _step in 0..(max_len + 4) {
        let prev2 = if chars.len() >= 2 { chars[chars.len() - 2] } else { '^' };
        let prev1 = if !chars.is_empty() { chars[chars.len() - 1] } else { '^' };

        let raw2 = model.order2.get(&(prev2, prev1)).unwrap_or(&empty);
        let raw1 = model.order1.get(&prev1).unwrap_or(&empty);

        // !(smallCorpus && attempt >= 2 && chars.length < maxLen - 2), in JS numbers.
        let allow_early_exit = !(small_corpus && attempt >= 2 && (chars.len() as f64) < (max_len as f64 - 2.0));

        let has_non_end = !allow_early_exit && (raw1.iter().any(|&x| x != END) || raw2.iter().any(|&x| x != END));
        let filter_fn = |ch: char| -> bool {
            if ch == END && has_non_end {
                return false;
            }
            is_next_char_allowed(&chars, ch, min_len, max_len, repeatable, max_consonant_run)
        };

        valid2.clear();
        valid2.extend(raw2.iter().copied().filter(|&c| filter_fn(c)));
        valid1.clear();
        valid1.extend(raw1.iter().copied().filter(|&c| filter_fn(c)));

        let prefer_backoff =
            small_corpus && attempt > 0 && valid1.len() > 1 && (valid2.len() <= 1 || rng.next() < 0.35);

        let chosen: char;
        if !prefer_backoff && !valid2.is_empty() {
            chosen = *rng.pick(&valid2);
        } else if !valid1.is_empty() {
            chosen = *rng.pick(&valid1);
        } else if chars.len() >= min_len && is_next_char_allowed(&chars, END, min_len, max_len, repeatable, max_consonant_run)
        {
            chosen = END;
        } else {
            chosen = pick_bridge_char(model, &chars, min_len, max_len, repeatable, rng)?;
        }

        if chosen == END {
            break;
        }
        chars.push(chosen);
        if chars.len() >= max_len {
            break;
        }
    }

    let candidate: String = chars.iter().collect();
    if !is_valid_generated_word(&candidate, min_len, max_len, repeatable) {
        return None;
    }
    Some(capitalize_word(&candidate))
}
