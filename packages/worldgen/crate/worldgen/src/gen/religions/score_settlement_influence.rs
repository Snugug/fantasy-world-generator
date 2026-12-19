//! One religion's raw influence over one settlement, from the travel cost to reach it.

use super::assign_state_religions::{polity_official_religion_weight, state_hierarchy_bonus};
use super::compute_raw_influences::{FaithSpread, SettlementTraits};
use super::ecological_compatibility::ReligionEcology;
use crate::core::geo::haversine_meters;
use crate::core::{AdministrativeTier, ReligionForm, Settlement};

/// The raw influence of the religion over settlement `i`, `eff_d` of travel cost from its hearth.
pub(super) fn score_settlement_influence(traits: &SettlementTraits, faith: &FaithSpread, i: usize, eff_d: f64) -> f64 {
    let r = faith.religion;
    let s = &traits.settlements[i];
    let pol = traits.polity_by_id.get(&s.polity_id).copied();
    let state_weight = polity_official_religion_weight(pol, r.id);
    let is_state_faith = state_weight > 0.0;

    if r.form == ReligionForm::Mystery && s.population < 2_500.0 && !is_state_faith {
        return 0.0;
    }

    let score = reach_score(faith, s, i, eff_d, is_state_faith);
    let i_eco_compat = traits.eco_compat(faith.ecology, i);
    let (mut score, patron_radial) = apply_form_affinity(traits, faith, i, eff_d, score, i_eco_compat);

    if is_state_faith {
        let state_bonus = state_hierarchy_bonus(pol.map(|p| p.regime), s.administrative_tier, r.form) * state_weight;
        score += if r.form == ReligionForm::Patron { state_bonus * (0.35 + 0.65 * patron_radial) } else { state_bonus };
    }

    score
}

/// The distance decay of the religion's influence within its reach, floored at its hearth.
fn reach_score(faith: &FaithSpread, s: &Settlement, i: usize, eff_d: f64, is_state_faith: bool) -> f64 {
    let r = faith.religion;
    let hearth_idx = faith.hearth_idx;
    let scale_km = faith.scale_km;
    let max_reach_eff = faith.max_reach_eff;
    let within_reach = eff_d.is_finite()
        && (eff_d <= max_reach_eff
            || is_state_faith
            || (r.form == ReligionForm::Veneration && Some(s.culture_id) == r.origin_culture_id));
    let mut score = if within_reach && eff_d.is_finite() { f64::exp(-eff_d / scale_km) } else { 0.0 };

    if i == hearth_idx {
        score = f64::max(
            score,
            if r.form == ReligionForm::Patron {
                2.6
            } else if r.form == ReligionForm::Mystery {
                0.85
            } else {
                1.55
            },
        );
    }
    score
}

/// `score` adjusted for how a religion of this form takes to settlement `i`, and the patron's
/// straight-line decay there (1 for every other form).
fn apply_form_affinity(
    traits: &SettlementTraits,
    faith: &FaithSpread,
    i: usize,
    eff_d: f64,
    mut score: f64,
    i_eco_compat: f64,
) -> (f64, f64) {
    let (r, r_ecology, hearth_idx, expansionism) = (faith.religion, faith.ecology, faith.hearth_idx, faith.expansionism);
    let s = &traits.settlements[i];
    let hearth = &traits.settlements[hearth_idx];
    let (s_elev, s_trade_sum, radius) = (&traits.s_elev, &traits.s_trade_sum, traits.radius);
    let mut patron_radial = 1.0;
    match r.form {
        ReligionForm::Patron => {
            let direct_km = haversine_meters(hearth.lon, hearth.lat, s.lon, s.lat, radius) / 1000.0;
            patron_radial = f64::exp(-direct_km / (210.0 * expansionism));
            score = score * 0.55 + patron_radial * 0.75 * (if i == hearth_idx { 2.0 } else { 1.0 });
            if r_ecology != ReligionEcology::Universal && i != hearth_idx {
                score *= 0.45 + 0.55 * i_eco_compat;
            }
        }
        ReligionForm::Animism => {
            if i_eco_compat >= 0.85 && eff_d < 520.0 {
                score += if i == hearth_idx { 0.5 } else { 0.28 * f64::exp(-eff_d / 360.0) };
            } else if i_eco_compat < 0.85 {
                score *= i_eco_compat;
            }
        }
        ReligionForm::Veneration => {
            if Some(s.culture_id) == r.origin_culture_id {
                score += if i == hearth_idx { 0.45 } else { 0.32 * f64::exp(-eff_d / 520.0) };
            } else {
                score *= 0.22;
            }
        }
        ReligionForm::Discipline => {
            if s.population >= 6_000.0 || s_elev[i] as f64 >= 600.0 || s.administrative_tier != AdministrativeTier::None {
                score *= 1.4;
            } else if s.population < 2_500.0 && (s_elev[i] as f64) < 450.0 {
                score *= 0.45;
            }
            if r_ecology != ReligionEcology::Universal && i != hearth_idx {
                score *= 0.55 + 0.45 * i_eco_compat;
            }
        }
        ReligionForm::Pantheon => {
            score *= 1.0 + f64::min(0.28, s_trade_sum[i] as f64 * 0.12);
            if r_ecology != ReligionEcology::Universal && i != hearth_idx {
                score *= 0.55 + 0.45 * i_eco_compat;
            }
        }
        ReligionForm::Mystery => {
            score *= mystery_urban_pull(traits, s, i);
        }
        _ => {}
    }
    (score, patron_radial)
}

/// How strongly a settlement's size, harbor, inequality and trade draw a mystery cult.
fn mystery_urban_pull(traits: &SettlementTraits, s: &Settlement, i: usize) -> f64 {
    let (s_harbor, s_trade_sum) = (&traits.s_harbor, &traits.s_trade_sum);
    (if s.population >= 15_000.0 {
        0.48
    } else if s.population >= 6_000.0 {
        0.24
    } else {
        0.09
    }) + (if s_harbor[i] { 0.14 } else { 0.0 })
        + s.economy.inequality * 0.22
        + f64::min(0.18, s_trade_sum[i] as f64 * 0.09)
}
