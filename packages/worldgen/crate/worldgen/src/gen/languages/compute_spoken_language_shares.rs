//! Port of packages/generator/src/languages/compute-spoken-language-shares.ts.

use super::assign_official_languages::{
    has_adjacent_ocean_cell, language_index, official_tier_weight, resolve_living_language_id, OFFICIAL_SLOT_SCALE,
};
use crate::core::{AdministrativeTier, LanguageStatus, RouteMedium, WorldState};
use crate::gen::det_math::det_exp;
use crate::gen::settlement_graph::SettlementGraph;
use fmg_js::num::{string_to_number, to_fixed};
use fmg_js::{max, min, sort, JsMap, JsObject, JsSet};

/// `Number(x.toFixed(4))`.
fn fixed4(x: f64) -> f64 {
    string_to_number(&to_fixed(x, 4))
}

/// `computeSpokenLanguageShares`: per-settlement spoken `languageShares` (summing to 1 over living
/// languages) on Phase 1 pre-industrial routes. Respects `settlement.pinned`.
pub fn compute_spoken_language_shares(state: &mut WorldState, graph: &SettlementGraph) {
    if state.settlements.is_empty() || state.languages.is_empty() {
        return;
    }
    let languages = &state.languages;
    let lang_by_id = language_index(languages);
    let mut living_ids: JsSet<u32> = fmg_js::collections::js_set();
    for l in languages.iter().filter(|l| l.status == LanguageStatus::Living) {
        living_ids.insert(l.id);
    }
    if living_ids.is_empty() {
        for l in languages {
            living_ids.insert(l.id);
        }
    }
    let fallback_living_id = *living_ids.get_index(0).unwrap();

    let mut culture_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, c) in state.cultures.iter().enumerate() {
        culture_by_id.insert(c.id, i);
    }
    let mut polity_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, p) in state.polities.iter().enumerate() {
        polity_by_id.insert(p.id, i);
    }
    let cultures = &state.cultures;
    let s_count = state.settlements.len();

    let mut primary_living = vec![0u32; s_count];
    let mut is_harbor = vec![0u8; s_count];
    for i in 0..s_count {
        let s = &state.settlements[i];
        let c = culture_by_id.get(&s.culture_id).map(|&k| &cultures[k]);
        primary_living[i] = resolve_living_language_id(
            c.map_or(fallback_living_id, |c| c.primary_language_id),
            languages,
            &lang_by_id,
            fallback_living_id,
        );
        is_harbor[i] = if has_adjacent_ocean_cell(state, s) { 1 } else { 0 };
    }

    let mut results: Vec<Option<JsObject<f64>>> = vec![None; s_count];
    for i in 0..s_count {
        let s = &state.settlements[i];
        if s.pinned && !s.language_shares.is_empty() {
            continue;
        }

        let mut weights: JsMap<u32, f64> = fmg_js::collections::js_map();
        let add_weight = |weights: &mut JsMap<u32, f64>, lid: u32, delta: f64| {
            if delta <= 0.0 || !living_ids.contains(&lid) {
                return;
            }
            let cur = weights.get(&lid).copied().unwrap_or(0.0);
            weights.insert(lid, cur + delta);
        };

        // 1. Local cultural vernacular
        let local_lid = primary_living[i];
        let cult_share_entries: Vec<(f64, f64)> = match &s.culture_shares {
            Some(o) => o.iter().filter(|(_, &v)| v > 0.0).map(|(k, &v)| (string_to_number(&k), v)).collect(),
            None => Vec::new(),
        };
        if !cult_share_entries.is_empty() {
            for &(cid_key, c_share) in &cult_share_entries {
                let cult = if cid_key >= 0.0 && cid_key <= u32::MAX as f64 && fmg_js::is_integer(cid_key) {
                    culture_by_id.get(&(cid_key as u32)).map(|&k| &cultures[k])
                } else {
                    None
                };
                let Some(cult) = cult else { continue };
                let c_lid = resolve_living_language_id(cult.primary_language_id, languages, &lang_by_id, fallback_living_id);
                add_weight(&mut weights, c_lid, c_share * 1.0);
                for &sec_id in cult.secondary_language_ids.as_deref().unwrap_or(&[]) {
                    add_weight(&mut weights, sec_id, c_share * 0.15);
                }
            }
        } else {
            let c = culture_by_id.get(&s.culture_id).map(|&k| &cultures[k]);
            add_weight(&mut weights, local_lid, 1.0);
            for &sec_id in c.and_then(|c| c.secondary_language_ids.as_deref()).unwrap_or(&[]) {
                add_weight(&mut weights, sec_id, 0.15);
            }
        }

        // 2. State official language administrative prestige
        if let Some(&pi) = polity_by_id.get(&s.polity_id) {
            let pol = &state.polities[pi];
            if !pol.official_language_ids.is_empty() {
                let tier_base = official_tier_weight(s.administrative_tier);
                let mut living_slot = 0usize;
                for &lid in &pol.official_language_ids {
                    if !living_ids.contains(&lid) {
                        continue;
                    }
                    let slot_mul = OFFICIAL_SLOT_SCALE[std::cmp::min(living_slot, OFFICIAL_SLOT_SCALE.len() - 1)];
                    add_weight(&mut weights, lid, tier_base * slot_mul);
                    living_slot += 1;
                }
            }
        }

        // 3. Trade-route, port & border contact
        let edges = &graph.adj[i];
        let s_pop = max(500.0, s.population);
        let allow_two_hop = is_harbor[i] == 1 || s.administrative_tier == AdministrativeTier::Capital;

        for e1 in edges {
            let j = e1.to_idx;
            let nb = &state.settlements[j];
            let nb_lid = primary_living[j];
            let trade_factor = max(0.0, min(1.0, e1.trade));
            let pop_ratio = (max(200.0, nb.population) / s_pop).sqrt();
            let is_port_or_border = e1.medium.is(RouteMedium::Sea)
                || e1.medium.is(RouteMedium::River)
                || nb.polity_id != s.polity_id
                || is_harbor[i] == 1;
            let mul = if is_port_or_border { 1.35 } else { 1.0 };
            let contact =
                min(0.45, det_exp(-e1.base_cost / 420.0) * (0.4 + 0.6 * trade_factor) * pop_ratio * mul);
            add_weight(&mut weights, nb_lid, contact * 0.42);

            if allow_two_hop {
                for e2 in &graph.adj[j] {
                    let k = e2.to_idx;
                    if k == i {
                        continue;
                    }
                    let nb2 = &state.settlements[k];
                    let nb2_lid = primary_living[k];
                    if nb2_lid == local_lid {
                        continue;
                    }
                    let total_cost = e1.base_cost + e2.base_cost;
                    let t2 = max(0.0, min(1.0, min(e1.trade, e2.trade)));
                    let c2 = min(
                        0.2,
                        det_exp(-total_cost / 420.0) * (0.35 + 0.65 * t2) * (max(200.0, nb2.population) / s_pop).sqrt(),
                    );
                    add_weight(&mut weights, nb2_lid, c2 * 0.22);
                }
            }
        }

        // Normalize, prune noise < 4%, and round to 1.0000
        let mut sum = 0.0;
        for &v in weights.values() {
            sum += v;
        }
        if sum <= 0.0 {
            let mut out = JsObject::new();
            out.insert_num(local_lid as f64, 1.0);
            results[i] = Some(out);
            continue;
        }

        let mut entries: Vec<(u32, f64)> = weights.iter().map(|(&id, &w)| (id, w / sum)).collect();
        sort::sort_by(&mut entries, |a, b| {
            let d = b.1 - a.1;
            if fmg_js::truthy(d) {
                d
            } else {
                a.0 as f64 - b.0 as f64
            }
        });

        let kept: Vec<(u32, f64)> =
            entries.iter().enumerate().filter(|(idx, e)| *idx == 0 || e.1 >= 0.04).map(|(_, e)| *e).collect();
        let mut kept_sum = 0.0;
        for e in &kept {
            kept_sum += e.1;
        }

        let mut out: JsObject<f64> = JsObject::new();
        let mut rounded_sum = 0.0;
        for e in &kept {
            let val = fixed4(e.1 / kept_sum);
            out.insert_num(e.0 as f64, val);
            rounded_sum += val;
        }
        let top_id = kept[0].0 as f64;
        let diff = fixed4(1.0 - rounded_sum);
        if diff != 0.0 {
            let cur = *out.get_num(top_id).unwrap();
            out.insert_num(top_id, fixed4(cur + diff));
        }
        results[i] = Some(out);
    }

    for (s, r) in state.settlements.iter_mut().zip(results) {
        if let Some(r) = r {
            s.language_shares = r;
        }
    }
}
