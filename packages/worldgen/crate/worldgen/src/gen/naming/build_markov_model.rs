//! Port of packages/generator/src/naming/build-markov-model.ts.
//!
//! Strings here are handled as sequences of `char`s where the TS indexes UTF-16 code units: the same
//! thing for every character in the Basic Multilingual Plane, which covers all namebase data (the
//! built-in corpus is ASCII).

use crate::core::PolityRegime;
use fmg_js::num::is_js_whitespace;
use fmg_js::unicode::is_letter;
use rustc_hash::FxHashMap;
use std::cell::RefCell;
use std::rc::Rc;

/// The characters of `VOWEL_RE` = `/[aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū]/i`.
#[cfg_attr(not(test), allow(dead_code))]
const VOWEL_CHARS: &str = "aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū";

/// The `Canonicalize` of a non-unicode `/i` regex: the character's upper case when that is a single
/// character, unless it would map a non-ASCII character to an ASCII one.
#[inline]
fn canonicalize(c: char) -> char {
    let mut up = c.to_uppercase();
    let (Some(u), None) = (up.next(), up.next()) else {
        return c;
    };
    if (c as u32) >= 128 && (u as u32) < 128 {
        return c;
    }
    u
}

/// `VOWEL_RE.test(ch)` for one character.
#[inline]
pub fn is_vowel_char(c: char) -> bool {
    if c.is_ascii() {
        return matches!(c, 'a' | 'e' | 'i' | 'o' | 'u' | 'y' | 'A' | 'E' | 'I' | 'O' | 'U' | 'Y');
    }
    let cc = canonicalize(c);
    VOWEL_CANONICAL.contains(&cc)
}

/// `canonicalize(v)` for every `v` of `VOWEL_CHARS`, in order (each is its single-character upper
/// case; checked by `vowel_canonical_matches_vowel_chars`).
const VOWEL_CANONICAL: [char; 31] = [
    'A', 'E', 'I', 'O', 'U', 'Y', 'Á', 'É', 'Í', 'Ó', 'Ú', 'À', 'È', 'Ì', 'Ò', 'Ù', 'Â', 'Ê', 'Î', 'Ô', 'Û', 'Ä', 'Ë', 'Ï',
    'Ö', 'Ü', 'Ā', 'Ē', 'Ī', 'Ō', 'Ū',
];

#[cfg(test)]
mod vowel_tests {
    use super::*;

    #[test]
    fn vowel_canonical_matches_vowel_chars() {
        let computed: Vec<char> = VOWEL_CHARS.chars().map(canonicalize).collect();
        assert_eq!(computed, VOWEL_CANONICAL.to_vec());
    }
}

const FALLBACK_WORDS: [&str; 5] = ["ala", "bel", "cor", "dar", "eln"];

const FALLBACK_VOWELS: [char; 5] = ['a', 'e', 'i', 'o', 'u'];

const FALLBACK_CONSONANTS: [char; 7] = ['k', 'l', 'm', 'n', 'r', 's', 't'];

/// `DEFAULT_REGIME_TITLES[regime]`.
pub fn default_regime_titles(regime: PolityRegime) -> &'static [&'static str] {
    match regime {
        PolityRegime::Monarchy => &["Kingdom", "Principality", "Grand Duchy", "Empire"],
        PolityRegime::Republic => &["Republic", "Commonwealth", "Free Republic"],
        PolityRegime::Oligarchy => &["Oligarchy", "Merchant League", "Council State"],
        PolityRegime::Theocracy => &["Theocracy", "Holy See", "Sacred Mandate"],
        PolityRegime::Magocracy => &["Magocracy", "Arcane Conclave", "Sorcerous Dominion"],
        PolityRegime::Stratocracy => &["Stratocracy", "Marshalcy", "Iron Directorate"],
        PolityRegime::Confederation => &["Confederation", "League", "Federation"],
    }
}

/// `MarkovModel`. Transition keys are the (one or two) preceding characters; `'^'` pads the start
/// and `'$'` ends a word (neither survives corpus normalisation, so they never collide with letters).
#[derive(Debug)]
pub struct MarkovModel {
    pub word_count: usize,
    pub order2: FxHashMap<(char, char), Vec<char>>,
    pub order1: FxHashMap<char, Vec<char>>,
    pub starts: Vec<char>,
    pub vowels: Vec<char>,
    pub consonants: Vec<char>,
    pub stems: Vec<Vec<char>>,
}

const MAX_MODEL_CACHE: usize = 256;

thread_local! {
    /// `MODEL_CACHE`. A model is a pure function of the word list, so the cache never changes a
    /// result; it is keyed here by the raw words (the TS keys by the normalised words).
    static MODEL_CACHE: RefCell<FxHashMap<String, Rc<MarkovModel>>> = RefCell::new(FxHashMap::default());
}

/// `isVowel`.
#[inline]
pub fn is_vowel(ch: char) -> bool {
    is_vowel_char(ch)
}

/// `containsVowel`.
#[inline]
pub fn contains_vowel(s: &str) -> bool {
    s.chars().any(is_vowel_char)
}

/// `containsVowel(chars.join(''))`.
#[inline]
pub fn contains_vowel_chars(chars: &[char]) -> bool {
    chars.iter().any(|&c| is_vowel_char(c))
}

/// `s.trim()` with JS's whitespace set.
#[inline]
pub fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_whitespace)
}

/// `normalizeCorpusWords`.
fn normalize_corpus_words(words: &[String]) -> Vec<Vec<char>> {
    let mut cleaned: Vec<Vec<char>> = Vec::new();
    for raw in words {
        let lower = js_trim(raw).to_lowercase();
        // .replace(/[^\p{L}-]/gu, '')
        let letters: Vec<char> = lower.chars().filter(|&c| c == '-' || is_letter(c)).collect();
        // .replace(/-{2,}/g, '-')
        let mut collapsed: Vec<char> = Vec::with_capacity(letters.len());
        for c in letters {
            if c == '-' && collapsed.last() == Some(&'-') {
                continue;
            }
            collapsed.push(c);
        }
        // .replace(/^-+|-+$/g, '')
        let mut a = 0;
        let mut b = collapsed.len();
        while a < b && collapsed[a] == '-' {
            a += 1;
        }
        while b > a && collapsed[b - 1] == '-' {
            b -= 1;
        }
        let clean = collapsed[a..b].to_vec();
        if !clean.is_empty() {
            cleaned.push(clean);
        }
    }
    if !cleaned.is_empty() {
        cleaned
    } else {
        FALLBACK_WORDS.iter().map(|w| w.chars().collect()).collect()
    }
}

fn push_transition<K: std::hash::Hash + Eq>(map: &mut FxHashMap<K, Vec<char>>, key: K, value: char) {
    map.entry(key).or_default().push(value);
}

/// `buildMarkovModel`.
pub fn build_markov_model(raw_words: &[String]) -> Rc<MarkovModel> {
    let mut cache_key = String::new();
    for (i, w) in raw_words.iter().enumerate() {
        if i > 0 {
            cache_key.push('\u{1}');
        }
        cache_key.push_str(w);
    }
    if let Some(m) = MODEL_CACHE.with(|c| c.borrow().get(&cache_key).cloned()) {
        return m;
    }
    let words = normalize_corpus_words(raw_words);

    let mut order2: FxHashMap<(char, char), Vec<char>> = FxHashMap::default();
    let mut order1: FxHashMap<char, Vec<char>> = FxHashMap::default();
    let mut starts: Vec<char> = Vec::new();
    let mut vowel_set: Vec<char> = Vec::new();
    let mut consonant_set: Vec<char> = Vec::new();

    for w in &words {
        starts.push(w[0]);
        let mut padded: Vec<char> = Vec::with_capacity(w.len() + 3);
        padded.push('^');
        padded.push('^');
        padded.extend_from_slice(w);
        padded.push('$');
        for i in 2..padded.len() {
            let c2 = padded[i - 2];
            let c1 = padded[i - 1];
            let next = padded[i];
            push_transition(&mut order2, (c2, c1), next);
            push_transition(&mut order1, c1, next);
            if next != '$' && next != '-' {
                // Sets in insertion order.
                if is_vowel(next) {
                    if !vowel_set.contains(&next) {
                        vowel_set.push(next);
                    }
                } else if !consonant_set.contains(&next) {
                    consonant_set.push(next);
                }
            }
        }
    }

    let model = Rc::new(MarkovModel {
        word_count: words.len(),
        order2,
        order1,
        starts,
        vowels: if !vowel_set.is_empty() { vowel_set } else { FALLBACK_VOWELS.to_vec() },
        consonants: if !consonant_set.is_empty() { consonant_set } else { FALLBACK_CONSONANTS.to_vec() },
        stems: words,
    });

    MODEL_CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.len() >= MAX_MODEL_CACHE {
            c.clear();
        }
        c.insert(cache_key, model.clone());
    });
    model
}

/// `trailingRunLength`.
pub fn trailing_run_length(chars: &[char], match_vowel: bool) -> usize {
    let mut run = 0;
    for &ch in chars.iter().rev() {
        if ch == '-' || ch == ' ' {
            break;
        }
        if is_vowel(ch) == match_vowel {
            run += 1;
        } else {
            break;
        }
    }
    run
}

/// `hyphenCount`.
pub fn hyphen_count(chars: &[char]) -> usize {
    chars.iter().filter(|&&c| c == '-').count()
}

/// `lastSegmentLength`.
pub fn last_segment_length(chars: &[char]) -> usize {
    let mut len = 0;
    for &c in chars.iter().rev() {
        if c == '-' {
            break;
        }
        len += 1;
    }
    len
}

/// `lastSegmentHasVowel`.
pub fn last_segment_has_vowel(chars: &[char]) -> bool {
    for &ch in chars.iter().rev() {
        if ch == '-' {
            break;
        }
        if is_vowel(ch) {
            return true;
        }
    }
    false
}

/// `VOWEL_START_RE.test(s)`.
pub fn vowel_start(s: &str) -> bool {
    s.chars().next().is_some_and(is_vowel_char)
}

/// `\p{L}` (a Unicode letter). Approximated by `char::is_alphabetic` minus the combining diacritical
/// marks (which are Alphabetic but not letters); exact for every character in the namebases.
pub fn is_unicode_letter(c: char) -> bool {
    c.is_alphabetic() && !('\u{0300}'..='\u{036F}').contains(&c)
}

/// `containsVowel` on a string.
pub fn contains_vowel_str(s: &str) -> bool {
    s.chars().any(is_vowel_char)
}

pub const MONOTHEISM_EPITHETS: &[&str] = &[
    "The Eternal One",
    "Maker of All",
    "The Undivided Light",
    "Sovereign of Heaven & Earth",
    "The All-Seeing",
    "First & Last",
];

pub const PANTHEISM_EPITHETS: &[&str] =
    &["The World-Soul", "Spirit of All Things", "The Living Cosmos", "Breath of Nature", "The Boundless Whole"];

/// `{ sphere, epithet }`.
#[derive(Clone, Copy, Debug)]
pub struct SphereEpithet {
    pub sphere: &'static str,
    pub epithet: &'static str,
}

pub const DUALISM_PAIRS: &[[SphereEpithet; 2]] = &[
    [
        SphereEpithet { sphere: "Light & Order", epithet: "Lord of the Dawn" },
        SphereEpithet { sphere: "Dark & Chaos", epithet: "Keeper of the Abyss" },
    ],
    [
        SphereEpithet { sphere: "Sky & Truth", epithet: "The Radiant Arbiter" },
        SphereEpithet { sphere: "Earth & Mystery", epithet: "The Hidden Weaver" },
    ],
    [
        SphereEpithet { sphere: "Creation & Flame", epithet: "The Flame-Bringer" },
        SphereEpithet { sphere: "Decay & Ash", epithet: "The Ash-Reaper" },
    ],
    [
        SphereEpithet { sphere: "Solar Law", epithet: "Warden of Day" },
        SphereEpithet { sphere: "Lunar Tide", epithet: "Warden of Night" },
    ],
];

pub const SUPREME_POLYTHEISM_EPITHETS: &[&str] = &[
    "Sovereign of the Firmament",
    "Crown of the Heavens",
    "First Among the Gods",
    "High Arbiter of Fate",
    "Warden of the High Throne",
];

pub const SUPREME_POLYTHEISM_SPHERES: &[&str] =
    &["Sky, Sovereignty & Fate", "Heavens & Cosmic Order", "Crown, Thunder & Destiny"];

pub const PANTHEON_SPHERES: &[&str] = &[
    "Seas & Storms",
    "Harvest & Hearth",
    "Forge & Earth",
    "Sun & Law",
    "Hunt & Wilds",
    "Moon & Memory",
    "Trade & Roads",
    "Lore & Stars",
];

#[derive(Clone, Copy, Debug)]
pub struct SphereTemplate {
    pub names: &'static [&'static str],
    pub epithets: &'static [&'static str],
}

/// `LESSER_DEITY_TEMPLATES[sphere]`.
pub fn lesser_deity_template(sphere: &str) -> Option<SphereTemplate> {
    Some(match sphere {
        "Seas & Storms" => SphereTemplate {
            names: &["The Salt Sovereign", "The Gale-Strider", "The Deep Mother", "The Tempest Stag"],
            epithets: &["Lord of Tempest & Tide", "Watcher of the Shoals", "Mistress of the Monsoon"],
        },
        "Harvest & Hearth" => SphereTemplate {
            names: &["The Golden Sheaf", "The Hearth-Keeper", "The Green Mother", "The Amber Sickle"],
            epithets: &["Lady of Grain & Ember", "Patron of Granaries", "Keeper of the Warm Fire"],
        },
        "Forge & Earth" => SphereTemplate {
            names: &["The Iron Anvil", "The Deep Smith", "The Stone Shaper", "The Copper Hammer"],
            epithets: &["Master of Ore & Kiln", "Warden of the Mountain Roots", "Patron of Masons"],
        },
        "Sun & Law" => SphereTemplate {
            names: &["The Radiant Scales", "The Dawn Arbiter", "The Brazen Spear", "The Sun-Judge"],
            epithets: &["Herald of Noon & Oaths", "Keeper of Just Measure", "Light of the High Court"],
        },
        "Hunt & Wilds" => SphereTemplate {
            names: &["The Silver Stag", "The Thorn Hound", "The Arrow-Swift", "The Forest Stalker"],
            epithets: &["Tracker of the Deep Woods", "Lady of the Bough & Bow", "Warden of Untamed Beasts"],
        },
        "Moon & Memory" => SphereTemplate {
            names: &["The Pale Crescent", "The Night Weaver", "The Silver Lantern", "The Dreaming Owl"],
            epithets: &["Keeper of Forgotten Names", "Watcher of Sleep & Tides", "Mistress of Quiet Hours"],
        },
        "Trade & Roads" => SphereTemplate {
            names: &["The Brass Compass", "The Wayfarer", "The Coin-Bearer", "The Crossroads Fox"],
            epithets: &["Patron of Caravans & Ports", "Warden of Milestones", "Keeper of Fair Bargains"],
        },
        "Lore & Stars" => SphereTemplate {
            names: &["The Starlit Owl", "The Astrolabe", "The Chronicler", "The Ink-Feather"],
            epithets: &["Weaver of Constellations", "Keeper of Scrolls & Signs", "Guide of Scholars"],
        },
        _ => return None,
    })
}
