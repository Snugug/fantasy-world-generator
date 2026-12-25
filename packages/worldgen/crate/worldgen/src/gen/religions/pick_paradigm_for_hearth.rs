//! Pick paradigm for hearth helpers (`pick_paradigm_for_hearth`, `roll_levers`) for religions.

use super::religion_lookups::{biome_of, default_exclusivity, default_outreach, settlement_has_harbor, NON_MYSTERY_FORMS};
use crate::core::{
    AdministrativeTier, Biome, Polity, PolityRegime, Prng, ReligionExclusivity, ReligionForm, ReligionOutreach, Settlement,
    WorldState,
};
use rustc_hash::FxHashMap;

/// The weight of each non-mystery paradigm for a new religion.
struct ParadigmWeights {
    pantheon: f64,
    sovereign: f64,
    animism: f64,
    veneration: f64,
    patron: f64,
    discipline: f64,
    communion: f64,
}

impl ParadigmWeights {
    /// What the regime of the hearth's polity favours.
    fn weigh_regime(&mut self, regime: Option<PolityRegime>) {
        let ParadigmWeights { pantheon, sovereign, veneration, patron, discipline, communion, .. } = self;
        match regime {
            Some(PolityRegime::Theocracy) => {
                *sovereign += 1.6;
                *patron += 0.9;
            }
            Some(PolityRegime::Monarchy) | Some(PolityRegime::Stratocracy) => {
                *sovereign += 0.5;
                *patron += 0.4;
                *veneration += 0.35;
            }
            Some(PolityRegime::Republic) | Some(PolityRegime::Oligarchy) | Some(PolityRegime::Confederation) => {
                *pantheon += 0.7;
                *discipline += 0.4;
                *communion += 0.35;
            }
            Some(PolityRegime::Magocracy) => {
                *discipline += 0.9;
                *communion += 0.85;
                *patron += 0.5;
            }
            None => {}
        }
    }

    /// What the hearth's biome, height, harbor and rank favour.
    fn weigh_hearth_setting(&mut self, state: &WorldState, hearth: &Settlement) {
        let c = hearth.cell_id as usize;
        let biome = biome_of(state.cells.biome_id[c]);
        let elev = state.cells.elevation_meters.get(c).map_or(0.0, |&v| v as f64);
        let flux = state.cells.runoff_flux.get(c).map_or(0.0, |&v| v as f64);
        let ParadigmWeights { pantheon, animism, veneration, patron, discipline, .. } = self;
        if matches!(
            biome,
            Some(Biome::TemperateDeciduousForest)
                | Some(Biome::TemperateRainforest)
                | Some(Biome::TropicalRainforest)
                | Some(Biome::BorealForest)
                | Some(Biome::Wetland)
        ) || flux >= 10.0
        {
            *animism += 1.2;
        } else if matches!(biome, Some(Biome::Desert) | Some(Biome::Tundra) | Some(Biome::Ice)) {
            *animism *= 0.55;
        }
        if elev >= 600.0 || biome == Some(Biome::Alpine) {
            *discipline += 1.1;
            *animism += 0.6;
            *patron += 0.4;
        }
        if settlement_has_harbor(state, hearth) {
            *pantheon += 0.5;
            *patron += 0.35;
        }
        if matches!(hearth.administrative_tier, AdministrativeTier::None | AdministrativeTier::Municipal) {
            *veneration += 0.6;
            *animism += 0.5;
        }
    }

    fn weight_of(&self, form: ReligionForm) -> f64 {
        match form {
            ReligionForm::Pantheon => self.pantheon,
            ReligionForm::Sovereign => self.sovereign,
            ReligionForm::Animism => self.animism,
            ReligionForm::Veneration => self.veneration,
            ReligionForm::Patron => self.patron,
            ReligionForm::Discipline => self.discipline,
            ReligionForm::Communion => self.communion,
            ReligionForm::Mystery => 0.0,
        }
    }
}

pub fn pick_paradigm_for_hearth(
    state: &WorldState,
    hearth: &Settlement,
    polity: Option<&Polity>,
    existing_counts: &FxHashMap<ReligionForm, f64>,
    rng: &mut Prng,
) -> ReligionForm {
    let regime = polity.map(|p| p.regime);

    // Indexed by `ReligionForm::ALL` order (the TS record's key order).
    let mut weights = ParadigmWeights {
        pantheon: 1.5,
        sovereign: 1.4,
        animism: 1.0,
        veneration: 1.1,
        patron: 0.9,
        discipline: 1.0,
        communion: 0.75,
    };
    weights.weigh_regime(regime);
    weights.weigh_hearth_setting(state, hearth);

    let mut total = 0.0;
    let mut adjusted: Vec<(ReligionForm, f64)> = Vec::with_capacity(NON_MYSTERY_FORMS.len());
    for &form in NON_MYSTERY_FORMS {
        let count = existing_counts.get(&form).copied().unwrap_or(0.0);
        let diversity_factor = if count == 0.0 { 1.55 } else { 1.0 / (1.0 + count * 1.15) };
        let w = f64::max(0.05, weights.weight_of(form) * diversity_factor);
        adjusted.push((form, w));
        total += w;
    }

    let mut roll = rng.next_unit() * total;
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
    if form != ReligionForm::Mystery && rng.next_unit() < 0.15 {
        exclusivity = match exclusivity {
            ReligionExclusivity::Exclusive => ReligionExclusivity::Pluralist,
            ReligionExclusivity::Pluralist => {
                if rng.next_unit() < 0.5 {
                    ReligionExclusivity::Exclusive
                } else {
                    ReligionExclusivity::Syncretic
                }
            }
            ReligionExclusivity::Syncretic => ReligionExclusivity::Pluralist,
        };
    }
    if form != ReligionForm::Mystery && form != ReligionForm::Animism && form != ReligionForm::Veneration && rng.next_unit() < 0.15 {
        outreach = match outreach {
            ReligionOutreach::Missionary => ReligionOutreach::Communal,
            ReligionOutreach::Communal => {
                if rng.next_unit() < 0.6 {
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
