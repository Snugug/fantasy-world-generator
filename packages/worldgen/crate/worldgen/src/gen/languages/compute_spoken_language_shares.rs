//! Implements `compute_spoken_language_shares` for languages.

use super::assign_official_languages::{
    has_adjacent_ocean_cell, language_index, official_tier_weight, resolve_living_language_id, OFFICIAL_SLOT_SCALE,
};
use crate::core::{AdministrativeTier, Culture, Language, LanguageStatus, Polity, RouteMedium, Settlement, WorldState};
use crate::gen::settlement_graph::SettlementGraph;
use std::collections::{BTreeMap, BTreeSet};

/// `Number(x.toFixed(4))`.
fn fixed4(x: f64) -> f64 {
    crate::round_to(x, 4)
}

fn add_living_weight(weights: &mut BTreeMap<u32, f64>, living_ids: &BTreeSet<u32>, lid: u32, delta: f64) {
    if delta <= 0.0 || !living_ids.contains(&lid) {
        return;
    }
    let cur = weights.get(&lid).copied().unwrap_or(0.0);
    weights.insert(lid, cur + delta);
}

/// The world's cultures and languages with their indices by id, the ids of the living languages,
/// and the living language used when none other applies.
#[derive(Clone, Copy)]
struct LanguageTables<'p> {
    cultures: &'p [Culture],
    culture_by_id: &'p BTreeMap<u32, usize>,
    languages: &'p [Language],
    lang_by_id: &'p BTreeMap<u32, usize>,
    living_ids: &'p BTreeSet<u32>,
    fallback_living_id: u32,
}

fn add_local_vernacular_weights(
    s: &Settlement,
    local_lid: u32,
    tables: LanguageTables<'_>,
    weights: &mut BTreeMap<u32, f64>,
) {
    let LanguageTables { cultures, culture_by_id, languages, lang_by_id, living_ids, fallback_living_id } = tables;
    let cult_share_entries: Vec<(u32, f64)> = match &s.culture_shares {
        Some(o) => o.iter().filter(|(_, &v)| v > 0.0).map(|(&id, &v)| (id, v)).collect(),
        None => Vec::new(),
    };
    if !cult_share_entries.is_empty() {
        for &(cid_key, c_share) in &cult_share_entries {
            let Some(&k) = culture_by_id.get(&cid_key) else { continue };
            let cult = &cultures[k];
            let c_lid = resolve_living_language_id(cult.primary_language_id, languages, lang_by_id, fallback_living_id);
            add_living_weight(weights, living_ids, c_lid, c_share * 1.0);
            for &sec_id in cult.secondary_language_ids.as_deref().unwrap_or(&[]) {
                add_living_weight(weights, living_ids, sec_id, c_share * 0.15);
            }
        }
    } else {
        let c = culture_by_id.get(&s.culture_id).map(|&k| &cultures[k]);
        add_living_weight(weights, living_ids, local_lid, 1.0);
        for &sec_id in c.and_then(|c| c.secondary_language_ids.as_deref()).unwrap_or(&[]) {
            add_living_weight(weights, living_ids, sec_id, 0.15);
        }
    }
}

fn add_official_language_weights(
    s: &Settlement,
    polities: &[Polity],
    polity_by_id: &BTreeMap<u32, usize>,
    living_ids: &BTreeSet<u32>,
    weights: &mut BTreeMap<u32, f64>,
) {
    if let Some(&pi) = polity_by_id.get(&s.polity_id) {
        let pol = &polities[pi];
        if !pol.official_language_ids.is_empty() {
            let tier_base = official_tier_weight(s.administrative_tier);
            let mut living_slot = 0usize;
            for &lid in &pol.official_language_ids {
                if !living_ids.contains(&lid) {
                    continue;
                }
                let slot_mul = OFFICIAL_SLOT_SCALE[std::cmp::min(living_slot, OFFICIAL_SLOT_SCALE.len() - 1)];
                add_living_weight(weights, living_ids, lid, tier_base * slot_mul);
                living_slot += 1;
            }
        }
    }
}

fn add_trade_contact_weights(
    i: usize,
    settlements: &[Settlement],
    graph: &SettlementGraph,
    primary_living: &[u32],
    is_harbor: &[u8],
    living_ids: &BTreeSet<u32>,
    weights: &mut BTreeMap<u32, f64>,
) {
    let s = &settlements[i];
    let local_lid = primary_living[i];
    let s_pop = f64::max(500.0, s.population);
    let allow_two_hop = is_harbor[i] == 1 || s.administrative_tier == AdministrativeTier::Capital;

    for e1 in &graph.adj[i] {
        let j = e1.to_idx;
        let nb = &settlements[j];
        let nb_lid = primary_living[j];
        let trade_factor = crate::math::clamp_nan_hi(e1.trade, 0.0, 1.0);
        let pop_ratio = (f64::max(200.0, nb.population) / s_pop).sqrt();
        let is_port_or_border = e1.medium.is(RouteMedium::Sea)
            || e1.medium.is(RouteMedium::River)
            || nb.polity_id != s.polity_id
            || is_harbor[i] == 1;
        let mul = if is_port_or_border { 1.35 } else { 1.0 };
        let contact =
            f64::min(0.45, f64::exp(-e1.base_cost / 420.0) * (0.4 + 0.6 * trade_factor) * pop_ratio * mul);
        add_living_weight(weights, living_ids, nb_lid, contact * 0.42);

        if allow_two_hop {
            for e2 in &graph.adj[j] {
                let k = e2.to_idx;
                if k == i || primary_living[k] == local_lid {
                    continue;
                }
                let nb2 = &settlements[k];
                let total_cost = e1.base_cost + e2.base_cost;
                let t2 = crate::math::clamp_nan_hi(f64::min(e1.trade, e2.trade), 0.0, 1.0);
                let c2 = f64::min(
                    0.2,
                    f64::exp(-total_cost / 420.0) * (0.35 + 0.65 * t2) * (f64::max(200.0, nb2.population) / s_pop).sqrt(),
                );
                add_living_weight(weights, living_ids, primary_living[k], c2 * 0.22);
            }
        }
    }
}

fn normalize_spoken_shares(weights: &BTreeMap<u32, f64>, local_lid: u32) -> BTreeMap<u32, f64> {
    let mut sum = 0.0;
    for &v in weights.values() {
        sum += v;
    }
    if sum <= 0.0 {
        let mut out = BTreeMap::new();
        out.insert(local_lid, 1.0);
        return out;
    }

    let mut entries: Vec<(u32, f64)> = weights.iter().map(|(&id, &w)| (id, w / sum)).collect();
    entries.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));

    let kept: Vec<(u32, f64)> =
        entries.iter().enumerate().filter(|(idx, e)| *idx == 0 || e.1 >= 0.04).map(|(_, e)| *e).collect();
    let mut kept_sum = 0.0;
    for e in &kept {
        kept_sum += e.1;
    }

    let mut out: BTreeMap<u32, f64> = BTreeMap::new();
    let mut rounded_sum = 0.0;
    for e in &kept {
        let val = fixed4(e.1 / kept_sum);
        out.insert(e.0, val);
        rounded_sum += val;
    }
    let top_id = kept[0].0;
    let diff = fixed4(1.0 - rounded_sum);
    if diff != 0.0 {
        if let Some(cur) = out.get_mut(&top_id) {
            *cur = fixed4(*cur + diff);
        }
    }
    out
}

/// `computeSpokenLanguageShares`: per-settlement spoken `languageShares` (summing to 1 over living
/// languages) on Phase 1 pre-industrial routes. Respects `settlement.pinned`.
pub fn compute_spoken_language_shares(state: &mut WorldState, graph: &SettlementGraph) {
    if state.settlements.is_empty() || state.languages.is_empty() {
        return;
    }
    let languages = &state.languages;
    let lang_by_id = language_index(languages);
    let mut living_ids: BTreeSet<u32> =
        languages.iter().filter(|l| l.status == LanguageStatus::Living).map(|l| l.id).collect();
    if living_ids.is_empty() {
        living_ids.extend(languages.iter().map(|l| l.id));
    }
    let fallback_living_id = *living_ids.first().unwrap();

    let culture_by_id: BTreeMap<u32, usize> = state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let polity_by_id: BTreeMap<u32, usize> = state.polities.iter().enumerate().map(|(i, p)| (p.id, i)).collect();
    let s_count = state.settlements.len();

    let mut primary_living = vec![0u32; s_count];
    let mut is_harbor = vec![0u8; s_count];
    for i in 0..s_count {
        let s = &state.settlements[i];
        let c = culture_by_id.get(&s.culture_id).map(|&k| &state.cultures[k]);
        primary_living[i] = resolve_living_language_id(
            c.map_or(fallback_living_id, |c| c.primary_language_id),
            languages,
            &lang_by_id,
            fallback_living_id,
        );
        is_harbor[i] = if has_adjacent_ocean_cell(state, s) { 1 } else { 0 };
    }

    let mut results: Vec<Option<BTreeMap<u32, f64>>> = vec![None; s_count];
    for i in 0..s_count {
        let s = &state.settlements[i];
        if s.pinned && !s.language_shares.is_empty() {
            continue;
        }
        let mut weights: BTreeMap<u32, f64> = BTreeMap::new();
        add_local_vernacular_weights(
            s, primary_living[i],
            LanguageTables {
                cultures: &state.cultures, culture_by_id: &culture_by_id, languages, lang_by_id: &lang_by_id,
                living_ids: &living_ids, fallback_living_id,
            },
            &mut weights,
        );
        add_official_language_weights(s, &state.polities, &polity_by_id, &living_ids, &mut weights);
        add_trade_contact_weights(i, &state.settlements, graph, &primary_living, &is_harbor, &living_ids, &mut weights);
        results[i] = Some(normalize_spoken_shares(&weights, primary_living[i]));
    }

    for (s, r) in state.settlements.iter_mut().zip(results) {
        if let Some(r) = r {
            s.language_shares = r;
        }
    }
}
