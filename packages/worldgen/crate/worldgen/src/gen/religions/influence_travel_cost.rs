//! The cost for a religion to travel one edge of the settlement graph.

use super::assign_state_religions::polity_official_religion_weight;
use super::compute_raw_influences::{FaithSpread, SettlementTraits};
use super::ecological_compatibility::ReligionEcology;
use crate::core::{AdministrativeTier, Polity, ReligionForm, RouteMedium, Settlement};
use crate::gen::settlement_graph::{GraphEdge, GraphMedium};

/// The edge's base cost times the religion's border, ecology and form multipliers.
pub(super) fn edge_travel_cost(traits: &SettlementTraits, faith: &FaithSpread, u: usize, edge: &GraphEdge) -> f64 {
    let su = &traits.settlements[u];
    let sv = &traits.settlements[edge.to_idx];
    let v_polity = traits.polity_by_id.get(&sv.polity_id).copied();
    let cost = border_crossing_cost(faith, su, sv, v_polity, edge.base_cost);
    form_travel_cost(traits, faith, edge, v_polity, cost)
}

/// `cost` times what crossing a polity border and a culture border costs the religion.
fn border_crossing_cost(faith: &FaithSpread, su: &Settlement, sv: &Settlement, v_polity: Option<&Polity>, mut cost: f64) -> f64 {
    let r = faith.religion;
    let (border_polity, border_culture) = (faith.border_polity, faith.border_culture);
    let crosses_polity = su.polity_id != sv.polity_id;
    let crosses_culture = su.culture_id != sv.culture_id;

    if crosses_polity {
        cost *= if v_polity.is_some_and(|p| p.state_religion_id == Some(r.id)) { 0.78 } else { border_polity };
    }
    if crosses_culture {
        if r.form == ReligionForm::Animism {
            cost *= 1.45;
        } else if r.form == ReligionForm::Veneration {
            cost *= if Some(sv.culture_id) == r.origin_culture_id { 0.55 } else { 3.2 };
        } else {
            cost *= border_culture;
        }
    }
    cost
}

/// `cost` times what the edge's far end and medium mean to a religion of this form and ecology.
fn form_travel_cost(
    traits: &SettlementTraits,
    faith: &FaithSpread,
    edge: &GraphEdge,
    v_polity: Option<&Polity>,
    mut cost: f64,
) -> f64 {
    let r = faith.religion;
    let r_ecology = faith.ecology;
    let v = edge.to_idx;
    let sv = &traits.settlements[v];
    let s_elev = &traits.s_elev;
    let v_eco_compat = traits.eco_compat(r_ecology, v);
    let is_sea = edge.medium == GraphMedium::Route(RouteMedium::Sea);

    if r.form == ReligionForm::Animism {
        cost *= if v_eco_compat >= 0.85 {
            0.92
        } else {
            f64::min(4.2, 1.15 / f64::max(0.22, v_eco_compat))
        };
    } else if r.form == ReligionForm::Veneration {
        if Some(sv.culture_id) == r.origin_culture_id {
            cost *= if is_sea { 0.48 } else { 0.45 };
        } else {
            cost *= 2.4;
        }
    } else if r.form == ReligionForm::Patron {
        if is_sea || edge.medium == GraphMedium::OpenSea {
            cost *= if r_ecology == ReligionEcology::Maritime { 1.25 } else { 4.0 };
        } else if r_ecology != ReligionEcology::Universal && v_eco_compat < 0.5 {
            cost *= 1.9;
        }
    } else if r.form == ReligionForm::Discipline {
        if sv.population >= 6_000.0 || s_elev[v] as f64 >= 600.0 || sv.administrative_tier != AdministrativeTier::None {
            cost *= 0.6;
        } else {
            cost *= 1.35;
        }
        if r_ecology != ReligionEcology::Universal && v_eco_compat < 0.5 {
            cost *= 1.5;
        }
    } else if r.form == ReligionForm::Mystery {
        if edge.trade >= 0.5 || is_sea {
            cost *= 0.62;
        }
    } else if r.form == ReligionForm::Sovereign && polity_official_religion_weight(v_polity, r.id) > 0.0 {
        cost *= if polity_official_religion_weight(v_polity, r.id) >= 1.0 { 0.72 } else { 0.85 };
    } else if r_ecology != ReligionEcology::Universal && v_eco_compat < 0.5 {
        cost *= 1.65;
    }
    cost
}
