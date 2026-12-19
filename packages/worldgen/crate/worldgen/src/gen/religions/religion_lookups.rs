//! The per-form defaults and the settlement lookups (namebase, harbor, biome, naming context,
//! palette color) the religion stages share.
//! (Port of the tables and helpers of packages/generator/src/religions/ecological-compatibility.ts.)

use crate::core::{
    Biome, Namebase, ReligionExclusivity, ReligionForm, ReligionOutreach, Settlement, SettlementTerrainFeature,
    WorldState, RELIGION_PALETTE,
};
use crate::gen::languages::resolve_culture_language_namebase;
use crate::gen::naming::ReligionNamingContext;
use rustc_hash::FxHashSet;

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
