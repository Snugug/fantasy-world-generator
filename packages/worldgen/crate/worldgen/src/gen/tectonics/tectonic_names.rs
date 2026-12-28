//! Procedural tectonic plate and volcano name generators.

use crate::core::{Prng, TectonicCrustKind, VolcanoKind};
use rustc_hash::FxHashSet;

const PLATE_PREFIXES: &[&str] = &[
    "Aethel", "Bore", "Casp", "Dael", "Eryth", "Fael", "Gond", "Hesper", "Iber", "Jor", "Kald", "Laur", "Merid", "Norr", "Ophir",
    "Pelag", "Quir", "Rhod", "Sarm", "Teth", "Ural", "Vael", "Wester", "Zeph",
];

const PLATE_SUFFIXES: &[&str] = &["ian", "ic", "ean", "or", "is", "an", "al", "on"];

const VOLCANO_STEMS_A: &[&str] = &[
    "Ash", "Bel", "Cal", "Drak", "Et", "Fyr", "Gal", "Hek", "Ign", "Kar", "Krak", "Lav", "Mor", "Nar", "Oru", "Pel", "Pyr", "Rau",
    "Sar", "Strom", "Surt", "Tamb", "Tar", "Thyr", "Val", "Ves", "Vul", "Zor",
];

const VOLCANO_STEMS_B: &[&str] =
    &["a", "an", "ar", "ath", "ea", "el", "en", "er", "ia", "ir", "is", "oa", "on", "or", "os", "ua", "ul", "ur"];

/// Generates a unique procedural tectonic plate name.
pub fn generate_plate_name(rng: &mut Prng, crust_kind: TectonicCrustKind, used: &mut FxHashSet<String>) -> String {
    for _ in 0..32 {
        let a = *rng.pick(PLATE_PREFIXES);
        let b = *rng.pick(PLATE_SUFFIXES);
        let base = format!("{a}{b}");
        let label = if crust_kind == TectonicCrustKind::Oceanic && rng.next_unit() < 0.35 {
            format!("{base} Basin Plate")
        } else {
            format!("{base} Plate")
        };
        if !used.contains(&label) {
            used.insert(label.clone());
            return label;
        }
    }
    let fallback = format!("Plate {}", used.len() + 1);
    used.insert(fallback.clone());
    fallback
}

/// Generates a unique procedural initial volcano name for the given kind.
pub fn generate_initial_volcano_name(rng: &mut Prng, kind: VolcanoKind, used: &mut FxHashSet<String>) -> String {
    for _ in 0..32 {
        let a = *rng.pick(VOLCANO_STEMS_A);
        let b = *rng.pick(VOLCANO_STEMS_B);
        let core = format!("{a}{b}");
        let label = match kind {
            VolcanoKind::Caldera => {
                if rng.next_unit() < 0.65 {
                    format!("{core} Caldera")
                } else {
                    format!("{core} Crater")
                }
            }
            VolcanoKind::RiftFissure => {
                if rng.next_unit() < 0.6 {
                    format!("{core} Fissure")
                } else {
                    format!("{core} Rift")
                }
            }
            VolcanoKind::Shield => {
                if rng.next_unit() < 0.65 {
                    format!("Mount {core}")
                } else {
                    format!("{core} Dome")
                }
            }
            _ => {
                if rng.next_unit() < 0.72 {
                    format!("Mount {core}")
                } else {
                    format!("{core} Peak")
                }
            }
        };
        if !used.contains(&label) {
            used.insert(label.clone());
            return label;
        }
    }
    let suffix = match kind {
        VolcanoKind::Caldera => "Caldera",
        VolcanoKind::RiftFissure => "Fissure",
        VolcanoKind::Shield => "Dome",
        _ => "Peak",
    };
    for n in 2..=99 {
        let a = *rng.pick(VOLCANO_STEMS_A);
        let b = *rng.pick(VOLCANO_STEMS_B);
        let candidate = format!("{a}{b} {suffix} {n}");
        if !used.contains(&candidate) {
            used.insert(candidate.clone());
            return candidate;
        }
    }
    let a = *rng.pick(VOLCANO_STEMS_A);
    let b = *rng.pick(VOLCANO_STEMS_B);
    let fallback = format!("{a}{b} {suffix} {}", used.len() + 1);
    used.insert(fallback.clone());
    fallback
}
