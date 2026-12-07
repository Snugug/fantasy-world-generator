//! Port of packages/generator/src/religions/ecological-compatibility.ts.

use crate::core::{
    Biome, Namebase, Religion, ReligionExclusivity, ReligionForm, ReligionOutreach, Settlement, SettlementTerrainFeature,
    WorldState, RELIGION_PALETTE,
};
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::ReligionNamingContext;
use rustc_hash::FxHashSet;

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

/// Classifies a religion's ecological affinity from its paradigm, tenets, sacred figures, and hearth.
pub fn derive_religion_ecology(
    r: &Religion,
    hearth_biome: Biome,
    hearth_elev: f64,
    hearth_flux: f64,
    hearth_harbor: bool,
) -> ReligionEcology {
    let tenets = &r.tenets;
    let has_tenet = |t: &str| tenets.iter().any(|x| x == t);
    let sphere_has = |pat: &str| r.deities.iter().any(|d| d.sphere.contains(pat));
    use ReligionEcology as E;
    if r.form == ReligionForm::Animism {
        if has_tenet("Sacred Waters") || sphere_has("Rivers") {
            return E::Riparian;
        }
        if has_tenet("Tidal Offerings") || sphere_has("Tides") {
            return E::Maritime;
        }
        if has_tenet("Sacred Groves") || sphere_has("Groves") {
            return E::Forest;
        }
        if has_tenet("Highland Sanctuaries") || sphere_has("Peaks") {
            return E::Highland;
        }
        if has_tenet("Oasis Custodianship") || sphere_has("Oases") {
            return E::Arid;
        }
        if has_tenet("Hearth-Keeping") || sphere_has("Frost") {
            return E::Tundra;
        }
        if has_tenet("Open-Sky Rites") || sphere_has("Sky & Thunder") {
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
        return E::Universal;
    }
    if matches!(r.form, ReligionForm::Patron | ReligionForm::Pantheon | ReligionForm::Discipline) {
        if has_tenet("Tidal Offerings") || r.deities.iter().any(|d| d.sphere.contains("Tides") || d.sphere.contains("Seas")) {
            return E::Maritime;
        }
        if has_tenet("Highland Sanctuaries") && (hearth_elev >= 600.0 || hearth_biome == Biome::Alpine) {
            return E::Highland;
        }
        if has_tenet("Oasis Custodianship") && hearth_biome == Biome::Desert {
            return E::Arid;
        }
    }
    E::Universal
}

/// Ecological compatibility `[0.16..1.12]` of a religion's ecology with a settlement's environment.
pub fn ecological_compatibility(ecology: ReligionEcology, biome: Biome, elev: f64, flux: f64, has_harbor: bool) -> f64 {
    use Biome as B;
    match ecology {
        ReligionEcology::Universal => 1.0,
        ReligionEcology::Riparian => {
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
        ReligionEcology::Forest => {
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
        ReligionEcology::Maritime => {
            if has_harbor {
                return 1.12;
            }
            if flux >= 12.0 || biome == B::Wetland {
                return 0.68;
            }
            0.22
        }
        ReligionEcology::Highland => {
            if elev >= 550.0 || biome == B::Alpine {
                return 1.1;
            }
            if elev >= 300.0 {
                return 0.68;
            }
            0.28
        }
        ReligionEcology::Arid => {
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
        ReligionEcology::Tundra => {
            if matches!(biome, B::Tundra | B::Ice | B::BorealForest | B::Alpine) {
                return 1.1;
            }
            if matches!(biome, B::TemperateDeciduousForest | B::TemperateGrassland) {
                return 0.48;
            }
            0.16
        }
        ReligionEcology::Steppe => {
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
    }
}

/// `DEFAULT_EXCLUSIVITY[form]`.
pub fn default_exclusivity(form: ReligionForm) -> ReligionExclusivity {
    use ReligionExclusivity as X;
    match form {
        ReligionForm::Pantheon => X::Pluralist,
        ReligionForm::Sovereign => X::Exclusive,
        ReligionForm::Animism => X::Syncretic,
        ReligionForm::Veneration => X::Pluralist,
        ReligionForm::Patron => X::Exclusive,
        ReligionForm::Discipline => X::Syncretic,
        ReligionForm::Communion => X::Exclusive,
        ReligionForm::Mystery => X::Syncretic,
    }
}

/// `DEFAULT_OUTREACH[form]`.
pub fn default_outreach(form: ReligionForm) -> ReligionOutreach {
    use ReligionOutreach as O;
    match form {
        ReligionForm::Pantheon => O::Communal,
        ReligionForm::Sovereign => O::Missionary,
        ReligionForm::Animism => O::Insular,
        ReligionForm::Veneration => O::Insular,
        ReligionForm::Patron => O::Communal,
        ReligionForm::Discipline => O::Missionary,
        ReligionForm::Communion => O::Missionary,
        ReligionForm::Mystery => O::Communal,
    }
}

/// `EXCLUSIVITY_EXPONENT[exclusivity]`.
pub fn exclusivity_exponent(x: ReligionExclusivity) -> f64 {
    match x {
        ReligionExclusivity::Exclusive => 1.4,
        ReligionExclusivity::Pluralist => 1.0,
        ReligionExclusivity::Syncretic => 0.86,
    }
}

/// `BORDER_MULTIPLIER[outreach]` → `(polity, culture)`.
pub fn border_multiplier(o: ReligionOutreach) -> (f64, f64) {
    match o {
        ReligionOutreach::Missionary => (1.15, 1.18),
        ReligionOutreach::Communal => (1.45, 1.65),
        ReligionOutreach::Insular => (2.1, 2.6),
    }
}

pub const NON_MYSTERY_FORMS: &[ReligionForm] = &[
    ReligionForm::Pantheon,
    ReligionForm::Sovereign,
    ReligionForm::Animism,
    ReligionForm::Veneration,
    ReligionForm::Patron,
    ReligionForm::Discipline,
    ReligionForm::Communion,
];

pub fn resolve_namebase_for_culture(state: &WorldState, culture_id: Option<u32>) -> Namebase {
    resolve_culture_language_namebase(state, culture_id).clone()
}

pub fn settlement_has_harbor(state: &WorldState, s: &Settlement) -> bool {
    if s.physical_form.terrain_features.contains(&SettlementTerrainFeature::Harbor) {
        return true;
    }
    let mesh = &state.mesh;
    let cells = &state.cells;
    let c = s.cell_id as usize;
    if c >= mesh.cell_count as usize {
        return false;
    }
    let start = mesh.cell_neighbor_offsets[c] as usize;
    let end = mesh.cell_neighbor_offsets[c + 1] as usize;
    for i in start..end {
        if cells.waterbody_id[mesh.cell_neighbor_ids[i] as usize] == 0 {
            return true;
        }
    }
    false
}

/// `BIOMES[id]` (`undefined` past the end).
pub fn biome_of(id: u8) -> Option<Biome> {
    Biome::ALL.get(id as usize).copied()
}

pub fn build_naming_context(state: &WorldState, s: &Settlement) -> ReligionNamingContext {
    let c = s.cell_id as usize;
    let biome = biome_of(state.cells.biome_id[c]);
    let elev = state.cells.elevation_meters.get(c).map_or(0.0, |&v| v as f64);
    let flux = state.cells.runoff_flux.get(c).map_or(0.0, |&v| v as f64);
    let tf = &s.physical_form.terrain_features;
    ReligionNamingContext {
        biome,
        has_harbor: Some(settlement_has_harbor(state, s)),
        has_river: Some(flux >= 6.0 || tf.contains(&SettlementTerrainFeature::RiverCrossing)),
        is_highland: Some(elev >= 600.0 || tf.contains(&SettlementTerrainFeature::Bluffs)),
        hearth_name: Some(s.name.clone()),
        parent_name: None,
        secondary_parent_name: None,
    }
}

pub fn pick_palette_color(used_colors: &mut FxHashSet<String>, avoid_colors: &FxHashSet<String>, start_idx: usize) -> String {
    let n = RELIGION_PALETTE.len();
    for i in 0..n {
        let c = RELIGION_PALETTE[(start_idx + i) % n];
        let low = c.to_lowercase();
        if !used_colors.contains(&low) && !avoid_colors.contains(&low) {
            used_colors.insert(low);
            return c.to_string();
        }
    }
    for i in 0..n {
        let c = RELIGION_PALETTE[(start_idx + i) % n];
        if !avoid_colors.contains(&c.to_lowercase()) {
            used_colors.insert(c.to_lowercase());
            return c.to_string();
        }
    }
    RELIGION_PALETTE[start_idx % n].to_string()
}
