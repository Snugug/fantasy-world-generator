//! The characters a world's labels are written in.

use crate::bakeoff_world_gpu::studio_layers::NATURAL_MARKER_CHARS;
use crate::core::WorldState;
use crate::loaded_world::LoadedWorld;

/// Printable ASCII, which every atlas holds.
pub const DEFAULT_ASCII_CHARSET: &str =
    " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~";

/// The accented letters and punctuation town labels (wards, landmarks, building styles) may use
/// beyond ASCII; `ARCHITECTURAL_LABEL_EXTRA_CHARS` of `@fantasy-maps/core`.
pub const ARCHITECTURAL_LABEL_EXTRA_CHARS: &str = "āēīōūĀĒĪŌŪöüäÖÜÄéáóúíÁÉÓÚÍûîêâôãñÑæÆśŚṣṢṇṆḍḌʻ’‘“”–—";

/// The UTF-16 code units of `ch` (the second is 0 for a character of the basic plane).
fn utf16_units(ch: char) -> [u16; 2] {
    let mut units = [0; 2];
    ch.encode_utf16(&mut units);
    units
}

/// Every character of the default sets, of `state`'s names and of `landmark_names`, each once,
/// ordered by UTF-16 code unit. The order decides where each glyph is packed, so a given set of
/// characters always makes the same atlas.
pub fn world_atlas_charset<'a>(state: &'a WorldState, landmark_names: impl IntoIterator<Item = &'a str>) -> String {
    let mut chars: Vec<char> = DEFAULT_ASCII_CHARSET.chars().chain(ARCHITECTURAL_LABEL_EXTRA_CHARS.chars()).collect();
    chars.extend(NATURAL_MARKER_CHARS);
    let mut add = |name: &str| chars.extend(name.chars());
    for s in &state.settlements {
        add(&s.name);
        s.wards.iter().for_each(|w| add(&w.name));
    }
    state.polities.iter().for_each(|p| add(&p.name));
    for p in &state.provinces {
        add(&p.name);
        add(&p.name.to_uppercase());
    }
    state.municipalities.iter().for_each(|m| add(&m.name));
    state.rivers.iter().for_each(|r| add(&r.name));
    state.waterfalls.iter().flatten().for_each(|w| add(&w.name));
    state.volcanoes.iter().for_each(|v| add(&v.name));
    state.rural_sites.iter().flatten().for_each(|r| add(&r.name));
    landmark_names.into_iter().for_each(&mut add);
    chars.sort_unstable_by_key(|&ch| utf16_units(ch));
    chars.dedup();
    chars.into_iter().collect()
}

impl LoadedWorld {
    /// The characters of this world's glyph atlas: [`world_atlas_charset`] of its names and its
    /// natural landmarks' names.
    pub fn glyph_atlas_charset(&self) -> String {
        let landmarks = &self.natural_landmarks().natural_landmarks;
        world_atlas_charset(&self.state, landmarks.iter().map(|lm| lm.name.as_str()))
    }
}
