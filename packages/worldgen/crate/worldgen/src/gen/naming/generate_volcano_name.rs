//! Port of packages/generator/src/naming/generate-volcano-name.ts.

use super::generate_polity_name::{generate_markov_word, to_roman, NameSet};
use crate::core::{Namebase, Prng, VolcanoKind};

/// A volcano's name around `stem`, in a form that suits its kind.
fn volcano_label(kind: VolcanoKind, stem: &str, rng: &mut Prng) -> String {
    match kind {
        VolcanoKind::Caldera => {
            let r = rng.next();
            if r < 0.62 {
                format!("{stem} Caldera")
            } else if r < 0.88 {
                format!("{stem} Crater")
            } else {
                format!("Mount {stem}")
            }
        }
        VolcanoKind::RiftFissure => {
            let r = rng.next();
            if r < 0.55 {
                format!("{stem} Fissure")
            } else if r < 0.85 {
                format!("{stem} Rift")
            } else {
                format!("{stem} Vent")
            }
        }
        VolcanoKind::Shield => {
            let r = rng.next();
            if r < 0.65 {
                format!("Mount {stem}")
            } else if r < 0.88 {
                format!("{stem} Dome")
            } else {
                format!("{stem} Shield")
            }
        }
        _ => {
            let r = rng.next();
            if r < 0.68 {
                format!("Mount {stem}")
            } else if r < 0.9 {
                format!("{stem} Peak")
            } else {
                format!("{stem} Cone")
            }
        }
    }
}

/// `generateVolcanoName`.
pub fn generate_volcano_name(base: &Namebase, kind: VolcanoKind, rng: &mut Prng, mut used_names: Option<&mut NameSet>) -> String {
    for _attempt in 0..32 {
        let stem = generate_markov_word(base, rng, None);
        let label = volcano_label(kind, &stem, rng);
        if !used_names.as_deref().is_some_and(|u| u.contains(&label)) {
            if let Some(u) = used_names.as_deref_mut() {
                u.insert(label.clone());
            }
            return label;
        }
    }

    let fallback_stem = generate_markov_word(base, rng, None);
    let suffix = match kind {
        VolcanoKind::Caldera => "Caldera",
        VolcanoKind::RiftFissure => "Fissure",
        VolcanoKind::Shield => "Dome",
        _ => "Peak",
    };
    let use_mount_prefix = (kind == VolcanoKind::Stratovolcano || kind == VolcanoKind::Shield) && rng.next() < 0.5;
    for i in 2..=50 {
        let candidate = if use_mount_prefix {
            format!("Mount {fallback_stem} {}", to_roman(i as f64))
        } else {
            format!("{fallback_stem} {suffix} {}", to_roman(i as f64))
        };
        if !used_names.as_deref().is_some_and(|u| u.contains(&candidate)) {
            if let Some(u) = used_names.as_deref_mut() {
                u.insert(candidate.clone());
            }
            return candidate;
        }
    }

    let final_name = if use_mount_prefix { format!("Mount {fallback_stem}") } else { format!("{fallback_stem} {suffix}") };
    if let Some(u) = used_names.as_deref_mut() {
        u.insert(final_name.clone());
    }
    final_name
}
