//! Port of packages/generator/src/religions/ecological-compatibility.ts: a religion's ecological
//! affinity and how well a settlement's environment suits it.

use crate::core::{Biome, Religion, ReligionForm};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReligionEcology {
    Universal,
    Forest,
    Riparian,
    Maritime,
    Highland,
    Arid,
    Tundra,
    Steppe,
}

/// `FOREST_RELIGION_BIOMES.has(b)`.
fn is_forest_religion_biome(b: Biome) -> bool {
    matches!(
        b,
        Biome::TemperateDeciduousForest
            | Biome::TemperateRainforest
            | Biome::BorealForest
            | Biome::TropicalRainforest
            | Biome::TropicalSeasonalForest
    )
}

fn has_tenet(r: &Religion, t: &str) -> bool {
    r.tenets.iter().any(|x| x == t)
}

fn sphere_has(r: &Religion, pat: &str) -> bool {
    r.deities.iter().any(|d| d.sphere.contains(pat))
}

/// Classifies a religion's ecological affinity from its paradigm, tenets, sacred figures, and hearth.
pub fn derive_religion_ecology(
    r: &Religion,
    hearth_biome: Biome,
    hearth_elev: f64,
    hearth_flux: f64,
    hearth_harbor: bool,
) -> ReligionEcology {
    use ReligionEcology as E;
    if r.form == ReligionForm::Animism {
        return derive_animist_ecology(r, hearth_biome, hearth_elev, hearth_flux, hearth_harbor);
    }
    if matches!(r.form, ReligionForm::Patron | ReligionForm::Pantheon | ReligionForm::Discipline) {
        if has_tenet(r, "Tidal Offerings") || r.deities.iter().any(|d| d.sphere.contains("Tides") || d.sphere.contains("Seas")) {
            return E::Maritime;
        }
        if has_tenet(r, "Highland Sanctuaries") && (hearth_elev >= 600.0 || hearth_biome == Biome::Alpine) {
            return E::Highland;
        }
        if has_tenet(r, "Oasis Custodianship") && hearth_biome == Biome::Desert {
            return E::Arid;
        }
    }
    E::Universal
}

/// An animist religion's ecology: named by its tenets or sacred figures, else its hearth's land.
fn derive_animist_ecology(
    r: &Religion,
    hearth_biome: Biome,
    hearth_elev: f64,
    hearth_flux: f64,
    hearth_harbor: bool,
) -> ReligionEcology {
    use ReligionEcology as E;
    if has_tenet(r, "Sacred Waters") || sphere_has(r, "Rivers") {
        return E::Riparian;
    }
    if has_tenet(r, "Tidal Offerings") || sphere_has(r, "Tides") {
        return E::Maritime;
    }
    if has_tenet(r, "Sacred Groves") || sphere_has(r, "Groves") {
        return E::Forest;
    }
    if has_tenet(r, "Highland Sanctuaries") || sphere_has(r, "Peaks") {
        return E::Highland;
    }
    if has_tenet(r, "Oasis Custodianship") || sphere_has(r, "Oases") {
        return E::Arid;
    }
    if has_tenet(r, "Hearth-Keeping") || sphere_has(r, "Frost") {
        return E::Tundra;
    }
    if has_tenet(r, "Open-Sky Rites") || sphere_has(r, "Sky & Thunder") {
        return E::Steppe;
    }
    if hearth_flux >= 6.0 || hearth_biome == Biome::Wetland {
        return E::Riparian;
    }
    if is_forest_religion_biome(hearth_biome) {
        return E::Forest;
    }
    if hearth_harbor {
        return E::Maritime;
    }
    if hearth_elev >= 600.0 || hearth_biome == Biome::Alpine {
        return E::Highland;
    }
    if hearth_biome == Biome::Desert {
        return E::Arid;
    }
    if hearth_biome == Biome::Tundra || hearth_biome == Biome::Ice {
        return E::Tundra;
    }
    if hearth_biome == Biome::TemperateGrassland || hearth_biome == Biome::Savanna {
        return E::Steppe;
    }
    E::Universal
}

/// Ecological compatibility `[0.16..1.12]` of a religion's ecology with a settlement's environment.
pub fn ecological_compatibility(ecology: ReligionEcology, biome: Biome, elev: f64, flux: f64, has_harbor: bool) -> f64 {
    match ecology {
        ReligionEcology::Universal => 1.0,
        ReligionEcology::Riparian => riparian_compatibility(biome, flux, has_harbor),
        ReligionEcology::Forest => forest_compatibility(biome),
        ReligionEcology::Maritime => maritime_compatibility(biome, flux, has_harbor),
        ReligionEcology::Highland => highland_compatibility(biome, elev),
        ReligionEcology::Arid => arid_compatibility(biome),
        ReligionEcology::Tundra => tundra_compatibility(biome),
        ReligionEcology::Steppe => steppe_compatibility(biome),
    }
}

/// River and wetland faiths: at home on running water, lost in deserts and on ice.
fn riparian_compatibility(biome: Biome, flux: f64, has_harbor: bool) -> f64 {
    use Biome as B;
    if flux >= 6.0 || biome == B::Wetland {
        return 1.1;
    }
    if is_forest_religion_biome(biome) || has_harbor {
        return 0.72;
    }
    if matches!(biome, B::Desert | B::Tundra | B::Ice) {
        return 0.16;
    }
    0.48
}

/// Grove faiths: at home in forest, lost wherever trees do not grow.
fn forest_compatibility(biome: Biome) -> f64 {
    use Biome as B;
    if is_forest_religion_biome(biome) {
        return 1.1;
    }
    if biome == B::Wetland {
        return 0.75;
    }
    if matches!(biome, B::Desert | B::Tundra | B::Ice | B::Alpine) {
        return 0.16;
    }
    0.36
}

/// Sea faiths: at home in a harbor, tolerable on a great river or wetland.
fn maritime_compatibility(biome: Biome, flux: f64, has_harbor: bool) -> f64 {
    use Biome as B;
    if has_harbor {
        return 1.12;
    }
    if flux >= 12.0 || biome == B::Wetland {
        return 0.68;
    }
    0.22
}

/// Mountain faiths: at home in the heights, weaker in the hills, weakest in the lowlands.
fn highland_compatibility(biome: Biome, elev: f64) -> f64 {
    use Biome as B;
    if elev >= 550.0 || biome == B::Alpine {
        return 1.1;
    }
    if elev >= 300.0 {
        return 0.68;
    }
    0.28
}

/// Desert faiths: at home in dry land, lost in rainforest and on ice.
fn arid_compatibility(biome: Biome) -> f64 {
    use Biome as B;
    if matches!(biome, B::Desert | B::MediterraneanScrub) {
        return 1.1;
    }
    if matches!(biome, B::Savanna | B::TemperateGrassland) {
        return 0.72;
    }
    if matches!(biome, B::Tundra | B::Ice | B::TropicalRainforest | B::TemperateRainforest) {
        return 0.18;
    }
    0.42
}

/// Frost faiths: at home in the cold, weak in temperate land, lost elsewhere.
fn tundra_compatibility(biome: Biome) -> f64 {
    use Biome as B;
    if matches!(biome, B::Tundra | B::Ice | B::BorealForest | B::Alpine) {
        return 1.1;
    }
    if matches!(biome, B::TemperateDeciduousForest | B::TemperateGrassland) {
        return 0.48;
    }
    0.16
}

/// Open-sky faiths: at home on grassland, lost in rainforest, wetland and on ice.
fn steppe_compatibility(biome: Biome) -> f64 {
    use Biome as B;
    if matches!(biome, B::TemperateGrassland | B::Savanna | B::MediterraneanScrub) {
        return 1.1;
    }
    if matches!(biome, B::Desert | B::Tundra) {
        return 0.55;
    }
    if matches!(biome, B::TropicalRainforest | B::TemperateRainforest | B::Wetland | B::Ice) {
        return 0.24;
    }
    0.5
}
