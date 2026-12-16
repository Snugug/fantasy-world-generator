//! Port of packages/generator/src/cultures/generate-cultures-spread.ts.
//!
//! Ported: `generateCulturesSpread`. `recomputeCultures` (an editing operation that reaches
//! `generateCultures`, languages and settlement ontology) is not ported yet.

use super::project_cultures_to_cells::project_cultures_to_cells;
use super::resolve_settlement_architecture::{
    has_adjacent_ocean_cell, normalize_culture_weights, resolve_settlement_architecture, ruling_enclave_weight,
    substrate_urban_mult,
};
use crate::core::{is_living_culture, AdministrativeTier, RouteMedium, WorldState};
use crate::gen::settlement_graph::build_settlement_graph;
use fmg_js::{JsMap, JsSet};

/// `generateCulturesSpread` (Phase B, Stage 5): Phase 1 pre-industrial `Settlement.cultureShares`,
/// living culture shares projected onto `WorldCells`, and `Settlement.architecture` palimpsests.
pub fn generate_cultures_spread(state: &mut WorldState) {
    if state.cultures.is_empty() {
        project_cultures_to_cells(state);
        return;
    }

    let mut culture_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, c) in state.cultures.iter().enumerate() {
        culture_by_id.insert(c.id, i);
    }
    let mut polity_by_id: JsMap<u32, usize> = fmg_js::collections::js_map();
    for (i, p) in state.polities.iter().enumerate() {
        polity_by_id.insert(p.id, i);
    }
    let mut living_ids: JsSet<u32> = fmg_js::collections::js_set();
    for c in state.cultures.iter().filter(|c| is_living_culture(c)) {
        living_ids.insert(c.id);
    }
    if living_ids.is_empty() {
        for c in &state.cultures {
            living_ids.insert(c.id);
        }
    }
    let first_living_id = *living_ids.get_index(0).unwrap();

    if state.settlements.is_empty() {
        project_cultures_to_cells(state);
        return;
    }

    let graph = build_settlement_graph(state, false);
    let s_count = state.settlements.len();
    let mut base_living_cid = vec![0u16; s_count];
    let mut is_harbor = vec![0u8; s_count];

    for i in 0..s_count {
        let s = &state.settlements[i];
        let cell = s.cell_id as usize;
        let cell_cid: u32 = if cell < state.cells.culture_id.len() { state.cells.culture_id[cell] as u32 } else { 0 };
        let v = if living_ids.contains(&s.culture_id) {
            s.culture_id
        } else if living_ids.contains(&cell_cid) {
            cell_cid
        } else {
            first_living_id
        };
        base_living_cid[i] = (v as f64) as i64 as u16;
        is_harbor[i] = if has_adjacent_ocean_cell(state, s) { 1 } else { 0 };
    }

    for i in 0..s_count {
        let s = &state.settlements[i];
        if s.pinned && s.culture_shares.as_ref().is_some_and(|o| !o.is_empty()) {
            if s.architecture.is_none() {
                let arch = resolve_settlement_architecture(state, s, &polity_by_id, &culture_by_id);
                state.settlements[i].architecture = Some(arch);
            }
            continue;
        }

        let base_cid = base_living_cid[i] as u32;
        let mut weights: JsMap<u32, f64> = fmg_js::collections::js_map();
        weights.insert(base_cid, 1.0);
        let add_weight = |weights: &mut JsMap<u32, f64>, cid: u32, delta: f64| {
            if delta <= 0.0 || !living_ids.contains(&cid) {
                return;
            }
            let cur = weights.get(&cid).copied().unwrap_or(0.0);
            weights.insert(cid, cur + delta);
        };

        // 1. Elite dominance / ruling superstrate enclave
        if let Some(&pi) = polity_by_id.get(&s.polity_id) {
            let polity = &state.polities[pi];
            if living_ids.contains(&polity.dominant_culture_id) && polity.dominant_culture_id != base_cid {
                add_weight(&mut weights, polity.dominant_culture_id, ruling_enclave_weight(s.administrative_tier));
            }
        }

        // 2. Surviving living substrate urban community
        let cell = s.cell_id as usize;
        let sub_cid: u32 =
            if cell < state.cells.substrate_culture_id.len() { state.cells.substrate_culture_id[cell] as u32 } else { 0 };
        let sub_str: f64 = if cell < state.cells.substrate_strength.len() {
            state.cells.substrate_strength[cell] as f64 / 255.0
        } else {
            0.0
        };
        if sub_cid > 0 && sub_cid != base_cid && living_ids.contains(&sub_cid) && sub_str >= 0.35 {
            add_weight(&mut weights, sub_cid, sub_str * substrate_urban_mult(s.administrative_tier));
        }

        // 3. Trade-partner, port & cross-border minorities
        let edges = &graph.adj[i];
        let mut seen_two_hop: JsSet<usize> = fmg_js::collections::js_set();
        seen_two_hop.insert(i);
        for edge in edges {
            seen_two_hop.insert(edge.to_idx);
            let nb = &state.settlements[edge.to_idx];
            let nb_cid = base_living_cid[edge.to_idx] as u32;
            if nb_cid == base_cid || !living_ids.contains(&nb_cid) {
                continue;
            }

            let trade_factor = f64::min(1.0, f64::max(0.0, edge.trade));
            let raw_contact = libm::exp(-edge.base_cost / 440.0)
                * (0.35 + 0.65 * trade_factor)
                * (f64::max(100.0, nb.population) / f64::max(600.0, s.population)).sqrt();
            let mut contact = f64::min(0.38, f64::max(0.0, raw_contact));
            if edge.medium.is(RouteMedium::Sea) || edge.medium.is(RouteMedium::River) || is_harbor[i] == 1 {
                contact *= 1.4;
            }
            if nb.polity_id != s.polity_id {
                contact *= 1.3;
            }
            add_weight(&mut weights, nb_cid, contact * 0.36);
        }

        let allow_two_hop =
            is_harbor[i] == 1 || s.population >= 10_000.0 || s.administrative_tier == AdministrativeTier::Capital;
        if allow_two_hop {
            for e1 in edges {
                let mid_edges = &graph.adj[e1.to_idx];
                for e2 in mid_edges {
                    if seen_two_hop.contains(&e2.to_idx) {
                        continue;
                    }
                    seen_two_hop.insert(e2.to_idx);
                    let nb2 = &state.settlements[e2.to_idx];
                    let nb2_cid = base_living_cid[e2.to_idx] as u32;
                    if nb2_cid == base_cid || !living_ids.contains(&nb2_cid) {
                        continue;
                    }
                    let total_cost = e1.base_cost + e2.base_cost;
                    let trade_factor = f64::min(1.0, f64::max(0.0, f64::min(e1.trade, e2.trade)));
                    let raw_contact = libm::exp(-total_cost / 440.0)
                        * (0.35 + 0.65 * trade_factor)
                        * (f64::max(100.0, nb2.population) / f64::max(600.0, s.population)).sqrt();
                    let mut contact = f64::min(0.38, f64::max(0.0, raw_contact)) * 0.35;
                    if e1.medium.is(RouteMedium::Sea) || e2.medium.is(RouteMedium::Sea) {
                        contact *= 1.3;
                    }
                    add_weight(&mut weights, nb2_cid, contact * 0.36);
                }
            }
        }

        let normalized = normalize_culture_weights(&weights, base_cid);

        let mut top_cid = base_cid as f64;
        let mut top_share = -1.0;
        for (k, &v) in normalized.iter() {
            let cid = crate::parse_num(&k);
            if v > top_share || (v == top_share && cid < top_cid) {
                top_share = v;
                top_cid = cid;
            }
        }
        let s = &mut state.settlements[i];
        s.culture_shares = Some(normalized);
        s.culture_id = top_cid as u32;
    }

    project_cultures_to_cells(state);

    for i in 0..s_count {
        let s = &state.settlements[i];
        if s.pinned && s.architecture.is_some() {
            continue;
        }
        let arch = resolve_settlement_architecture(state, s, &polity_by_id, &culture_by_id);
        state.settlements[i].architecture = Some(arch);
    }
}
