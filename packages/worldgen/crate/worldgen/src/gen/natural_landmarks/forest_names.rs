//! Forest names, given once sacred sites are known: groves for sacred woods, then by biome
//! (taiga, wildwood, jungle), highland woods, and plain forests.

use super::context::LandmarkContext;
use super::forests::PendingForest;
use super::LandmarkBuild;
use crate::core::Biome;

/// The name forms of a forest (`_` for its word) with their weights, and a fallback form.
fn forest_forms(f: &PendingForest) -> (&'static [&'static str], &'static [f64], Option<&'static str>) {
    let sacred = !f.landmark.sacred_religion_ids.is_empty() || f.landmark.sacred_religion_id.is_some();
    match f.biome {
        _ if sacred => (&["_ Grove", "_ Sacred Wood", "_ Sanctuary Wood"], &[0.55, 0.25, 0.2], Some("_ Wood")),
        Biome::BorealForest => (&["_ Taiga", "_ Pines", "_ Boreal Wood"], &[0.5, 0.3, 0.2], Some("_ Wood")),
        Biome::TemperateRainforest => (&["_ Wildwood", "_ Rainforest", "_ Moss Wood"], &[0.5, 0.3, 0.2], Some("_ Wood")),
        Biome::TropicalSeasonalForest | Biome::TropicalRainforest => {
            (&["_ Jungle", "_ Deepwood", "_ Canopy"], &[0.55, 0.25, 0.2], Some("_ Wilds"))
        }
        _ if f.mean_elev >= 550.0 => (&["_ Wold", "_ Highwood", "_ Ridgewood"], &[0.4, 0.35, 0.25], Some("_ Forest")),
        _ => (&["_ Forest", "_ Wood", "_ Weald", "_ Timberland"], &[0.48, 0.24, 0.16, 0.12], None),
    }
}

/// Names every pending forest and adds it to the landmarks.
pub(super) fn name_forests(ctx: &mut LandmarkContext, build: &mut LandmarkBuild) {
    for mut f in std::mem::take(&mut build.forests) {
        let (forms, weights, fallback) = forest_forms(&f);
        let mut candidates = ctx.prioritize(LandmarkContext::named(&f.word, forms), weights);
        candidates.extend(fallback.map(|form| form.replace('_', &f.word)));
        f.landmark.name = ctx.unique_name(candidates);
        build.landmarks.push(f.landmark);
    }
}
