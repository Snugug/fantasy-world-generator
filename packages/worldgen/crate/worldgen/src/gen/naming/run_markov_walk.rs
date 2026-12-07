//! Port of packages/generator/src/naming/run-markov-walk.ts.
//!
//! Words are `Vec<char>` (BMP characters = UTF-16 code units, see build_markov_model.rs). Lengths
//! are compared as `i64` so `maxLen - 3` may go negative as in JS.

use super::build_markov_model::{
    contains_vowel, contains_vowel_str, hyphen_count, is_unicode_letter, is_vowel, last_segment_has_vowel,
    last_segment_length, trailing_run_length, MarkovModel,
};
use crate::core::Prng;

/// `ReadonlySet<string>` of repeatable letters.
pub type Repeatable = Vec<char>;

fn is_next_char_allowed(
    chars: &[char],
    next: char,
    min_len: i64,
    max_len: i64,
    repeatable: &Repeatable,
    max_consonant_run: usize,
) -> bool {
    let len = chars.len() as i64;

    if next == '$' {
        if len < min_len {
            return false;
        }
        if len == 0 || chars[chars.len() - 1] == '-' {
            return false;
        }
        if !last_segment_has_vowel(chars) {
            return false;
        }
        if hyphen_count(chars) > 0 && last_segment_length(chars) < 2 {
            return false;
        }
        if !contains_vowel(chars) {
            return false;
        }
        return true;
    }

    if len >= max_len {
        return false;
    }

    if next == '-' {
        if len < 2 || len > max_len - 3 {
            return false;
        }
        if chars[chars.len() - 1] == '-' {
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

    let prev1 = if len >= 1 { Some(chars[chars.len() - 1]) } else { None };
    let prev2 = if len >= 2 { Some(chars[chars.len() - 2]) } else { None };
    if Some(next) == prev1 {
        if !repeatable.contains(&next) {
            return false;
        }
        if Some(next) == prev2 {
            return false;
        }
    }

    if is_vowel(next) {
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

fn has_disallowed_repeats(word: &str, repeatable: &Repeatable) -> bool {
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

pub fn is_valid_generated_word(raw: &str, min_len: i64, max_len: i64, repeatable: &Repeatable) -> bool {
    let len = raw.encode_utf16().count() as i64;
    if len < min_len || len > max_len {
        return false;
    }
    if raw.starts_with('-') || raw.ends_with('-') || raw.contains("--") {
        return false;
    }
    if has_disallowed_repeats(raw, repeatable) {
        return false;
    }
    if !contains_vowel_str(raw) {
        return false;
    }
    for seg in raw.split('-') {
        if seg.encode_utf16().count() < 2 || !contains_vowel_str(seg) {
            return false;
        }
    }
    true
}

/// `capitalizeWord`: lower case, then `/(^|[-\s])(\p{L})/gu` → separator + upper-cased letter.
pub fn capitalize_word(word: &str) -> String {
    let lower: Vec<char> = word.to_lowercase().chars().collect();
    let mut out = String::with_capacity(word.len());
    for (i, &c) in lower.iter().enumerate() {
        let starts_word =
            is_unicode_letter(c) && (i == 0 || lower[i - 1] == '-' || fmg_js::num::is_js_whitespace(lower[i - 1]));
        if starts_word {
            out.extend(c.to_uppercase());
        } else {
            out.push(c);
        }
    }
    out
}

fn strip_disallowed_repeats(chars: &[char], repeatable: &Repeatable) -> Vec<char> {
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

pub fn synthesize_fallback_word(
    model: &MarkovModel,
    min_len: i64,
    max_len: i64,
    repeatable: &Repeatable,
    rng: &mut Prng,
    attempt_offset: i64,
) -> String {
    let mut chars: Vec<char> = Vec::new();
    let n = model.stems.len() as f64;
    let i1 = ((attempt_offset as f64 + rng.int(0.0, n - 1.0)) % n) as usize;
    let s1 = &model.stems[i1];
    let i2 = ((attempt_offset as f64 * 3.0 + rng.int(0.0, n - 1.0)) % n) as usize;
    let s2 = &model.stems[i2];

    let s1_plain: Vec<char> = s1.iter().copied().filter(|&c| c != '-').collect();
    let p1_end = fmg_js::max(2.0, (s1.len() as f64 * 0.6).ceil()) as usize;
    let p1: Vec<char> = s1_plain.iter().copied().take(p1_end).collect();
    let s2_plain: Vec<char> = s2.iter().copied().filter(|&c| c != '-').collect();
    let p2_start = (s2.len() as f64 * 0.35).floor() as usize;
    let p2: Vec<char> = s2_plain.iter().copied().skip(p2_start).collect();

    chars.extend(p1.iter().copied());
    if !chars.is_empty() && !p2.is_empty() && !is_vowel(chars[chars.len() - 1]) && !is_vowel(p2[0]) {
        chars.push(*rng.pick(&model.vowels));
    }
    for &ch in &p2 {
        if chars.len() as i64 >= max_len {
            break;
        }
        chars.push(ch);
    }

    let mut cleaned = strip_disallowed_repeats(&chars, repeatable);

    while (cleaned.len() as i64) < min_len {
        let need_vowel = cleaned.is_empty() || !is_vowel(cleaned[cleaned.len() - 1]);
        let pool = if need_vowel { &model.vowels } else { &model.consonants };
        let candidates: Vec<char> = pool
            .iter()
            .copied()
            .filter(|&ch| is_next_char_allowed(&cleaned, ch, min_len, max_len, repeatable, 3))
            .collect();
        let picked = if !candidates.is_empty() { *rng.pick(&candidates) } else { *rng.pick(&model.vowels) };
        if !cleaned.is_empty() && picked == cleaned[cleaned.len() - 1] && !repeatable.contains(&picked) {
            let alt = model.vowels.iter().copied().find(|&v| v != picked).unwrap_or('a');
            cleaned.push(alt);
        } else {
            cleaned.push(picked);
        }
        cleaned = strip_disallowed_repeats(&cleaned, repeatable);
    }

    if cleaned.len() as i64 > max_len {
        cleaned.truncate(max_len.max(0) as usize);
    }
    while !cleaned.is_empty() && cleaned[cleaned.len() - 1] == '-' {
        cleaned.pop();
    }
    if !contains_vowel(&cleaned) && !cleaned.is_empty() {
        let last = cleaned.len() - 1;
        cleaned[last] = *rng.pick(&model.vowels);
    }

    capitalize_word(&cleaned.iter().collect::<String>())
}

pub fn run_markov_walk(
    model: &MarkovModel,
    min_len: i64,
    max_len: i64,
    repeatable: &Repeatable,
    rng: &mut Prng,
    attempt: i64,
) -> Option<String> {
    let mut chars: Vec<char> = Vec::new();
    let small_corpus = model.word_count < 15;
    let max_consonant_run = 3;
    let empty: Vec<char> = Vec::new();

    for _step in 0..(max_len + 4).max(0) {
        let prev2 = if chars.len() >= 2 { chars[chars.len() - 2] } else { '^' };
        let prev1 = if !chars.is_empty() { chars[chars.len() - 1] } else { '^' };

        let raw2 = model.order2.get(&(prev2, prev1)).unwrap_or(&empty);
        let raw1 = model.order1.get(&prev1).unwrap_or(&empty);

        let allow_early_exit = !(small_corpus && attempt >= 2 && (chars.len() as i64) < max_len - 2);

        let filter_fn = |ch: char| -> bool {
            if ch == '$' && !allow_early_exit && (raw1.iter().any(|&x| x != '$') || raw2.iter().any(|&x| x != '$')) {
                return false;
            }
            is_next_char_allowed(&chars, ch, min_len, max_len, repeatable, max_consonant_run)
        };

        let valid2: Vec<char> = raw2.iter().copied().filter(|&c| filter_fn(c)).collect();
        let valid1: Vec<char> = raw1.iter().copied().filter(|&c| filter_fn(c)).collect();

        let prefer_backoff =
            small_corpus && attempt > 0 && valid1.len() > 1 && (valid2.len() <= 1 || rng.next() < 0.35);

        let chosen: char = if !prefer_backoff && !valid2.is_empty() {
            *rng.pick(&valid2)
        } else if !valid1.is_empty() {
            *rng.pick(&valid1)
        } else if chars.len() as i64 >= min_len
            && is_next_char_allowed(&chars, '$', min_len, max_len, repeatable, max_consonant_run)
        {
            '$'
        } else {
            let need_vowel = !chars.is_empty() && trailing_run_length(&chars, false) >= 2;
            let bridge_pool: Vec<char> = if need_vowel {
                model.vowels.clone()
            } else if chars.is_empty() {
                model.starts.clone()
            } else {
                let mut p = model.starts.clone();
                p.extend(model.vowels.iter().copied());
                p.extend(model.consonants.iter().copied());
                p
            };
            let valid_bridge: Vec<char> = bridge_pool
                .into_iter()
                .filter(|&ch| is_next_char_allowed(&chars, ch, min_len, max_len, repeatable, max_consonant_run))
                .collect();
            if !valid_bridge.is_empty() {
                *rng.pick(&valid_bridge)
            } else {
                return None;
            }
        };

        if chosen == '$' {
            break;
        }
        chars.push(chosen);
        if chars.len() as i64 >= max_len {
            break;
        }
    }

    let candidate: String = chars.iter().collect();
    if !is_valid_generated_word(&candidate, min_len, max_len, repeatable) {
        return None;
    }
    Some(capitalize_word(&candidate))
}
