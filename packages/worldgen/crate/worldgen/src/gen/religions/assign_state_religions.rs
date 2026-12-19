//! Assign state religions helpers (`assign_state_religions`, `polity_official_religion_weight`, `assign_co_official_religions`) for religions.

use super::ecological_compatibility::{derive_religion_ecology, ecological_compatibility, ReligionEcology};
use super::religion_lookups::{biome_of, settlement_has_harbor};
use crate::core::{
    AdministrativeTier, Biome, Polity, PolityRegime, Prng, Religion, ReligionExclusivity, ReligionForm, Settlement,
    WorldState,
};
use crate::core::geo::haversine_meters;
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::JsObject;
use rustc_hash::FxHashSet;
use std::collections::BTreeMap;

fn cell_elev(state: &WorldState, c: u32) -> f64 {
    state.cells.elevation_meters.get(c as usize).map_or(0.0, |&v| v as f64)
}

fn cell_flux(state: &WorldState, c: u32) -> f64 {
    state.cells.runoff_flux.get(c as usize).map_or(0.0, |&v| v as f64)
}

pub fn assign_state_religions(state: &mut WorldState, religions: &[Religion], graph: &SettlementGraph, rng: &mut Prng) {
    if religions.is_empty() {
        return;
    }
    let valid_ids: FxHashSet<u32> = religions.iter().map(|r| r.id).collect();
    let mut settlement_by_id: BTreeMap<u32, usize> = BTreeMap::new();
    for (i, s) in state.settlements.iter().enumerate() {
        settlement_by_id.insert(s.id, i);
    }
    for pi in 0..state.polities.len() {
        let p = &state.polities[pi];
        if p.pinned {
            let cleaned = valid_official_religions(p, &valid_ids);
            let p = &mut state.polities[pi];
            p.state_religion_id = cleaned.first().copied();
            p.official_religion_ids = cleaned;
            continue;
        }

        if matches!(p.regime, PolityRegime::Republic | PolityRegime::Oligarchy) && rng.next() < 0.1 {
            let p = &mut state.polities[pi];
            p.official_religion_ids = Vec::new();
            p.state_religion_id = None;
            continue;
        }

        let Some(&cap_idx) = settlement_by_id.get(&p.capital_settlement_id) else {
            let fallback_id =
                religions.iter().find(|r| r.form != ReligionForm::Mystery).map(|r| r.id).unwrap_or(religions[0].id);
            let p = &mut state.polities[pi];
            p.official_religion_ids = vec![fallback_id];
            p.state_religion_id = Some(fallback_id);
            continue;
        };
        let cap = &state.settlements[cap_idx];

        let best_id = pick_state_religion(state, graph, &settlement_by_id, p, cap, religions, rng);

        let chosen = best_id.or_else(|| religions.iter().find(|r| r.form != ReligionForm::Mystery).map(|r| r.id));
        let p = &mut state.polities[pi];
        p.official_religion_ids = chosen.map_or_else(Vec::new, |c| vec![c]);
        p.state_religion_id = chosen;
    }
}

/// A pinned polity's official religions that still exist, without repeats (its state religion
/// when none of them does).
fn valid_official_religions(p: &Polity, valid_ids: &FxHashSet<u32>) -> Vec<u32> {
    let mut cleaned: Vec<u32> = Vec::new();
    for &rid in &p.official_religion_ids {
        if valid_ids.contains(&rid) && !cleaned.contains(&rid) {
            cleaned.push(rid);
        }
    }
    if cleaned.is_empty() {
        if let Some(sr) = p.state_religion_id {
            if valid_ids.contains(&sr) {
                cleaned.push(sr);
            }
        }
    }
    cleaned
}

/// The religion scoring highest as the state religion of `p`, whose capital is `cap`. A mystery
/// is only considered by a theocracy or magocracy it was founded in, on one draw of `rng`.
fn pick_state_religion(
    state: &WorldState,
    graph: &SettlementGraph,
    settlement_by_id: &BTreeMap<u32, usize>,
    p: &Polity,
    cap: &Settlement,
    religions: &[Religion],
    rng: &mut Prng,
) -> Option<u32> {
    let mut best_id: Option<u32> = None;
    let mut best_score = f64::NEG_INFINITY;

    for r in religions {
        let Some(&h_idx) = settlement_by_id.get(&r.center_settlement_id) else {
            continue;
        };
        let hearth = &state.settlements[h_idx];
        if r.form == ReligionForm::Mystery
            && ((p.regime != PolityRegime::Theocracy && p.regime != PolityRegime::Magocracy)
                || hearth.polity_id != p.id
                || rng.next() >= 0.15)
        {
            continue;
        }
        let score = state_religion_score(state, graph, p, cap, r, hearth);

        if score > best_score {
            best_score = score;
            best_id = Some(r.id);
        }
    }
    best_id
}

/// How well religion `r`, founded at `hearth`, suits polity `p` as its state religion: near and
/// native hearths, the regime's taste, and an ecology its capital `cap` can live with.
fn state_religion_score(
    state: &WorldState,
    graph: &SettlementGraph,
    p: &Polity,
    cap: &Settlement,
    r: &Religion,
    hearth: &Settlement,
) -> f64 {
    let radius = state.meta.planet_radius_meters;
    let dist_km = f64::max(10.0, haversine_meters(cap.lon, cap.lat, hearth.lon, hearth.lat, radius) / 1000.0);
    let mut score = 400.0 / (dist_km + 80.0);
    if hearth.polity_id == p.id {
        score += 2.2;
    }
    if r.origin_culture_id == Some(p.dominant_culture_id) {
        score += 1.4;
    }
    if r.form == ReligionForm::Sovereign {
        score += if p.regime == PolityRegime::Theocracy { 1.2 } else { 0.4 };
    }
    if r.form == ReligionForm::Patron && hearth.id == cap.id {
        score += 2.8;
    }
    if r.form == ReligionForm::Animism {
        score -= 0.35;
    }

    let h_biome = biome_of(state.cells.biome_id[hearth.cell_id as usize]).unwrap_or(Biome::TemperateGrassland);
    let h_elev = cell_elev(state, hearth.cell_id);
    let h_flux = cell_flux(state, hearth.cell_id);
    let r_ecology = derive_religion_ecology(r, h_biome, h_elev, h_flux, settlement_has_harbor(state, hearth));
    if r_ecology != ReligionEcology::Universal {
        let cap_biome = biome_of(state.cells.biome_id[cap.cell_id as usize]).unwrap_or(Biome::TemperateGrassland);
        let cap_compat = ecological_compatibility(
            r_ecology,
            cap_biome,
            cell_elev(state, cap.cell_id),
            cell_flux(state, cap.cell_id),
            settlement_has_harbor(state, cap),
        );
        if cap_compat < 0.45 {
            score -= 2.4 * (1.0 - cap_compat);
        }
    }
    if let Some(&h) = graph.idx_by_id.get(&hearth.id) {
        score += f64::min(0.3, graph.adj.get(h).map_or(0, |a| a.len()) as f64 * 0.05);
    }
    score
}

pub fn polity_official_religion_weight(pol: Option<&Polity>, religion_id: u32) -> f64 {
    let Some(pol) = pol else {
        return 0.0;
    };
    let list = &pol.official_religion_ids;
    if !list.is_empty() {
        return match list.iter().position(|&x| x == religion_id) {
            Some(0) => 1.0,
            Some(_) => 0.5,
            None => 0.0,
        };
    }
    if pol.state_religion_id == Some(religion_id) {
        1.0
    } else {
        0.0
    }
}

/// Adopts co-official religions from Pass 1 settlement shares; true if any polity's
/// `officialReligionIds` changed.
pub fn assign_co_official_religions(state: &mut WorldState, religions: &[Religion], pass_shares: &[JsObject<f64>]) -> bool {
    let rel_by_id: BTreeMap<u32, &Religion> = religions.iter().map(|r| (r.id, r)).collect();
    let mut changed = false;
    let empty = JsObject::new();

    for pi in 0..state.polities.len() {
        let p = &state.polities[pi];
        if p.pinned {
            continue;
        }
        let Some(primary_id) = p.official_religion_ids.first().copied().or(p.state_religion_id) else {
            continue;
        };
        let Some(primary) = rel_by_id.get(&primary_id) else {
            continue;
        };
        if primary.exclusivity == ReligionExclusivity::Exclusive {
            continue;
        }
        let eligible_regime =
            matches!(p.regime, PolityRegime::Confederation | PolityRegime::Republic | PolityRegime::Oligarchy);
        let eligible_faith =
            matches!(primary.exclusivity, ReligionExclusivity::Pluralist | ReligionExclusivity::Syncretic);
        if !eligible_regime && !eligible_faith {
            continue;
        }

        let (pop_by_rel, total_pop) = polity_population_by_religion(state, p, pass_shares, &empty);
        if total_pop <= 0.0 {
            continue;
        }

        let best_second_id = leading_second_religion(&pop_by_rel, total_pop, primary_id, &rel_by_id);

        let next_official: Vec<u32> = match best_second_id {
            Some(b) => vec![primary_id, b],
            None => vec![primary_id],
        };
        if next_official != p.official_religion_ids {
            let p = &mut state.polities[pi];
            p.state_religion_id = next_official.first().copied();
            p.official_religion_ids = next_official;
            changed = true;
        }
    }
    changed
}

/// The population of polity `p` following each religion, and its whole population.
fn polity_population_by_religion(
    state: &WorldState,
    p: &Polity,
    pass_shares: &[JsObject<f64>],
    empty: &JsObject<f64>,
) -> (BTreeMap<u32, f64>, f64) {
    let mut pop_by_rel: BTreeMap<u32, f64> = BTreeMap::new();
    let mut total_pop = 0.0;
    for (i, s) in state.settlements.iter().enumerate() {
        if s.polity_id != p.id {
            continue;
        }
        let pop = f64::max(1.0, s.population);
        total_pop += pop;
        let sh = pass_shares.get(i).unwrap_or(empty);
        for (k, &v) in sh.iter() {
            if v <= 0.0 {
                continue;
            }
            let rid = crate::parse_num(&k) as u32;
            *pop_by_rel.entry(rid).or_insert(0.0) += pop * v;
        }
    }
    (pop_by_rel, total_pop)
}

/// The open, non-mystery religion other than `primary_id` followed by the largest share of the
/// polity, if a quarter or more (the lowest id on a tie).
fn leading_second_religion(
    pop_by_rel: &BTreeMap<u32, f64>,
    total_pop: f64,
    primary_id: u32,
    rel_by_id: &BTreeMap<u32, &Religion>,
) -> Option<u32> {
    let mut best_second_id: Option<u32> = None;
    let mut best_second_share = 0.0;
    for (&rid, &pop) in pop_by_rel.iter() {
        if rid == primary_id {
            continue;
        }
        let Some(rel) = rel_by_id.get(&rid) else {
            continue;
        };
        if rel.form == ReligionForm::Mystery || rel.exclusivity == ReligionExclusivity::Exclusive {
            continue;
        }
        let share = pop / total_pop;
        if share >= 0.25
            && (share > best_second_share
                || (share == best_second_share && best_second_id.is_none_or(|b| rid < b)))
        {
            best_second_share = share;
            best_second_id = Some(rid);
        }
    }
    best_second_id
}

pub fn state_hierarchy_bonus(regime: Option<PolityRegime>, tier: AdministrativeTier, form: ReligionForm) -> f64 {
    let base = match regime {
        Some(PolityRegime::Theocracy) => 1.15,
        Some(PolityRegime::Monarchy) => 0.62,
        Some(PolityRegime::Stratocracy) | Some(PolityRegime::Magocracy) => 0.48,
        _ => 0.28,
    };
    let tier_mul = match tier {
        AdministrativeTier::Capital => 1.35,
        AdministrativeTier::Provincial => 1.15,
        AdministrativeTier::Municipal => 0.95,
        AdministrativeTier::None => 0.72,
    };
    let form_mul = match form {
        ReligionForm::Sovereign => 1.35,
        ReligionForm::Patron => 1.1,
        ReligionForm::Animism => 0.55,
        _ => 0.85,
    };
    base * tier_mul * form_mul
}
