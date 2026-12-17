//! Port of packages/generator/src/religions/pick-paradigm-for-hearth.ts.

use super::ecological_compatibility::{biome_of, default_exclusivity, default_outreach, settlement_has_harbor, NON_MYSTERY_FORMS};
use crate::core::{
    AdministrativeTier, Biome, Polity, PolityRegime, Prng, ReligionExclusivity, ReligionForm, ReligionOutreach, Settlement,
    WorldState,
};
use rustc_hash::FxHashMap;

pub fn pick_paradigm_for_hearth(
    state: &WorldState,
    hearth: &Settlement,
    polity: Option<&Polity>,
    existing_counts: &FxHashMap<ReligionForm, f64>,
    rng: &mut Prng,
) -> ReligionForm {
    let c = hearth.cell_id as usize;
    let biome = biome_of(state.cells.biome_id[c]);
    let elev = state.cells.elevation_meters.get(c).map_or(0.0, |&v| v as f64);
    let flux = state.cells.runoff_flux.get(c).map_or(0.0, |&v| v as f64);
    let regime = polity.map(|p| p.regime);

    // Indexed by `ReligionForm::ALL` order (the TS record's key order).
    let mut pantheon = 1.5;
    let mut sovereign = 1.4;
    let mut animism = 1.0;
    let mut veneration = 1.1;
    let mut patron = 0.9;
    let mut discipline = 1.0;
    let mut communion = 0.75;
    let mystery = 0.0;

    match regime {
        Some(PolityRegime::Theocracy) => {
            sovereign += 1.6;
            patron += 0.9;
        }
        Some(PolityRegime::Monarchy) | Some(PolityRegime::Stratocracy) => {
            sovereign += 0.5;
            patron += 0.4;
            veneration += 0.35;
        }
        Some(PolityRegime::Republic) | Some(PolityRegime::Oligarchy) | Some(PolityRegime::Confederation) => {
            pantheon += 0.7;
            discipline += 0.4;
            communion += 0.35;
        }
        Some(PolityRegime::Magocracy) => {
            discipline += 0.9;
            communion += 0.85;
            patron += 0.5;
        }
        None => {}
    }

    if matches!(
        biome,
        Some(Biome::TemperateDeciduousForest)
            | Some(Biome::TemperateRainforest)
            | Some(Biome::TropicalRainforest)
            | Some(Biome::BorealForest)
            | Some(Biome::Wetland)
    ) || flux >= 10.0
    {
        animism += 1.2;
    } else if matches!(biome, Some(Biome::Desert) | Some(Biome::Tundra) | Some(Biome::Ice)) {
        animism *= 0.55;
    }
    if elev >= 600.0 || biome == Some(Biome::Alpine) {
        discipline += 1.1;
        animism += 0.6;
        patron += 0.4;
    }
    if settlement_has_harbor(state, hearth) {
        pantheon += 0.5;
        patron += 0.35;
    }
    if matches!(hearth.administrative_tier, AdministrativeTier::None | AdministrativeTier::Municipal) {
        veneration += 0.6;
        animism += 0.5;
    }

    let weight_of = |form: ReligionForm| -> f64 {
        match form {
            ReligionForm::Pantheon => pantheon,
            ReligionForm::Sovereign => sovereign,
            ReligionForm::Animism => animism,
            ReligionForm::Veneration => veneration,
            ReligionForm::Patron => patron,
            ReligionForm::Discipline => discipline,
            ReligionForm::Communion => communion,
            ReligionForm::Mystery => mystery,
        }
    };

    let mut total = 0.0;
    let mut adjusted: Vec<(ReligionForm, f64)> = Vec::with_capacity(NON_MYSTERY_FORMS.len());
    for &form in NON_MYSTERY_FORMS {
        let count = existing_counts.get(&form).copied().unwrap_or(0.0);
        let diversity_factor = if count == 0.0 { 1.55 } else { 1.0 / (1.0 + count * 1.15) };
        let w = f64::max(0.05, weight_of(form) * diversity_factor);
        adjusted.push((form, w));
        total += w;
    }

    let mut roll = rng.next() * total;
    for &(form, w) in &adjusted {
        roll -= w;
        if roll <= 0.0 {
            return form;
        }
    }
    adjusted[adjusted.len() - 1].0
}

pub fn roll_levers(form: ReligionForm, rng: &mut Prng) -> (ReligionExclusivity, ReligionOutreach) {
    let mut exclusivity = default_exclusivity(form);
    let mut outreach = default_outreach(form);
    if form != ReligionForm::Mystery && rng.next() < 0.15 {
        exclusivity = match exclusivity {
            ReligionExclusivity::Exclusive => ReligionExclusivity::Pluralist,
            ReligionExclusivity::Pluralist => {
                if rng.next() < 0.5 {
                    ReligionExclusivity::Exclusive
                } else {
                    ReligionExclusivity::Syncretic
                }
            }
            ReligionExclusivity::Syncretic => ReligionExclusivity::Pluralist,
        };
    }
    if form != ReligionForm::Mystery && form != ReligionForm::Animism && form != ReligionForm::Veneration && rng.next() < 0.15 {
        outreach = match outreach {
            ReligionOutreach::Missionary => ReligionOutreach::Communal,
            ReligionOutreach::Communal => {
                if rng.next() < 0.6 {
                    ReligionOutreach::Missionary
                } else {
                    ReligionOutreach::Insular
                }
            }
            ReligionOutreach::Insular => ReligionOutreach::Communal,
        };
    }
    (exclusivity, outreach)
}
