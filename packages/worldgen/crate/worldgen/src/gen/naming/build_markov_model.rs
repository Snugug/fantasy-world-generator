//! Port of packages/generator/src/naming/build-markov-model.ts.
//!
//! Strings are handled as `char`s: JS indexes UTF-16 code units, which are the same as `char`s for
//! the Basic Multilingual Plane (all namebase words are BMP: ASCII plus a few Latin diacritics).

use crate::core::PolityRegime;
use rustc_hash::FxHashMap;
use std::cell::RefCell;
use std::rc::Rc;

/// The vowels of `VOWEL_RE` / `VOWEL_START_RE` / `TRAILING_VOWELS_RE` (`/[...]/i`).
const VOWEL_CHARS: &str = "aeiouyáéíóúàèìòùâêîôûäëïöüāēīōū";

/// The `Canonicalize` of a non-unicode case-insensitive JS regex: the upper case of `c` when that is
/// a single character, except that a non-ASCII character never maps onto ASCII.
fn regex_canonicalize(c: char) -> char {
    let mut up = c.to_uppercase();
    let (Some(u), None) = (up.next(), up.next()) else {
        return c;
    };
    if u as u32 > 0xffff || (c as u32 >= 128 && (u as u32) < 128) {
        return c;
    }
    u
}

thread_local! {
    static VOWEL_CANON: Vec<char> = VOWEL_CHARS.chars().map(regex_canonicalize).collect();
}

/// `/[aeiouy...]/i` matching one character.
pub fn is_vowel_char(c: char) -> bool {
    if c.is_ascii() {
        return matches!(c.to_ascii_lowercase(), 'a' | 'e' | 'i' | 'o' | 'u' | 'y');
    }
    let k = regex_canonicalize(c);
    VOWEL_CANON.with(|v| v.contains(&k))
}

/// `TRAILING_VOWELS_RE`-strip: `s.replace(TRAILING_VOWELS_RE, '')`.
pub fn strip_trailing_vowels(s: &str) -> String {
    s.trim_end_matches(is_vowel_char).to_string()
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

const FALLBACK_WORDS: [&str; 5] = ["ala", "bel", "cor", "dar", "eln"];
const FALLBACK_VOWELS: [char; 5] = ['a', 'e', 'i', 'o', 'u'];
const FALLBACK_CONSONANTS: [char; 7] = ['k', 'l', 'm', 'n', 'r', 's', 't'];

/// `DEFAULT_REGIME_TITLES`.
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

/// `MarkovModel`. `order2` is keyed by the two preceding characters, `order1` by one (`'^'` pads the
/// word start, `'$'` marks its end); both are lookup-only.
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

thread_local! {
    /// `MODEL_CACHE`: the model depends only on the normalized words, so caching never changes a
    /// result (the TS cache's 256-entry eviction is likewise unobservable).
    static MODEL_CACHE: RefCell<FxHashMap<String, Rc<MarkovModel>>> = RefCell::new(FxHashMap::default());
}

pub fn is_vowel(ch: char) -> bool {
    is_vowel_char(ch)
}

pub fn contains_vowel(s: &[char]) -> bool {
    s.iter().any(|&c| is_vowel_char(c))
}

/// `containsVowel` on a string.
pub fn contains_vowel_str(s: &str) -> bool {
    s.chars().any(is_vowel_char)
}

fn normalize_corpus_words(words: &[String]) -> Vec<String> {
    let mut cleaned: Vec<String> = Vec::new();
    for raw in words {
        let lower = raw.trim_matches(fmg_js::num::is_js_whitespace).to_lowercase();
        // .replace(NON_WORD_CHAR_RE, '')
        let letters: String = lower.chars().filter(|&c| c == '-' || is_unicode_letter(c)).collect();
        // .replace(/-{2,}/g, '-')
        let mut collapsed = String::with_capacity(letters.len());
        for c in letters.chars() {
            if c == '-' && collapsed.ends_with('-') {
                continue;
            }
            collapsed.push(c);
        }
        // .replace(/^-+|-+$/g, '')
        let clean = collapsed.trim_matches('-');
        if !clean.is_empty() {
            cleaned.push(clean.to_string());
        }
    }
    if cleaned.is_empty() {
        FALLBACK_WORDS.iter().map(|s| s.to_string()).collect()
    } else {
        cleaned
    }
}

pub fn build_markov_model(raw_words: &[String]) -> Rc<MarkovModel> {
    let words = normalize_corpus_words(raw_words);
    let cache_key = words.join("\u{1}");
    if let Some(m) = MODEL_CACHE.with(|c| c.borrow().get(&cache_key).cloned()) {
        return m;
    }

    let mut order2: FxHashMap<(char, char), Vec<char>> = FxHashMap::default();
    let mut order1: FxHashMap<char, Vec<char>> = FxHashMap::default();
    let mut starts: Vec<char> = Vec::new();
    let mut vowel_set: Vec<char> = Vec::new();
    let mut consonant_set: Vec<char> = Vec::new();

    for w in &words {
        starts.push(w.chars().next().unwrap());
        let mut padded: Vec<char> = vec!['^', '^'];
        padded.extend(w.chars());
        padded.push('$');
        for i in 2..padded.len() {
            let c2 = padded[i - 2];
            let c1 = padded[i - 1];
            let next = padded[i];
            order2.entry((c2, c1)).or_default().push(next);
            order1.entry(c1).or_default().push(next);
            if next != '$' && next != '-' {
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
        stems: words.iter().map(|w| w.chars().collect()).collect(),
    });
    MODEL_CACHE.with(|c| c.borrow_mut().insert(cache_key, model.clone()));
    model
}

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

pub fn hyphen_count(chars: &[char]) -> usize {
    chars.iter().filter(|&&c| c == '-').count()
}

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
