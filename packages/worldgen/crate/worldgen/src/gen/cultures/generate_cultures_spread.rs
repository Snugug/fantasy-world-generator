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
use crate::gen::settlement_graph::{build_settlement_graph, SettlementGraph};
use std::collections::{BTreeMap, BTreeSet};

/// What every settlement's culture shares are worked out from.
struct ShareInputs {
    living_ids: BTreeSet<u32>,
    graph: SettlementGraph,
    /// Each settlement's own living culture: its culture, else its cell's, else the first living one.
    base_living_cid: Vec<u16>,
    is_harbor: Vec<u8>,
}

impl ShareInputs {
    fn new(state: &WorldState, living_ids: BTreeSet<u32>) -> Self {
        let first_living_id = *living_ids.first().unwrap();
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
        ShareInputs { living_ids, graph, base_living_cid, is_harbor }
    }

    /// Adds `delta` to the weight of living culture `cid`.
    fn add_weight(&self, weights: &mut BTreeMap<u32, f64>, cid: u32, delta: f64) {
        if delta <= 0.0 || !self.living_ids.contains(&cid) {
            return;
        }
        let cur = weights.get(&cid).copied().unwrap_or(0.0);
        weights.insert(cid, cur + delta);
    }
}

/// `generateCulturesSpread` (Phase B, Stage 5): Phase 1 pre-industrial `Settlement.cultureShares`,
/// living culture shares projected onto `WorldCells`, and `Settlement.architecture` palimpsests.
pub fn generate_cultures_spread(state: &mut WorldState) {
    if state.cultures.is_empty() {
        project_cultures_to_cells(state);
        return;
    }

    let mut culture_by_id: BTreeMap<u32, usize> = BTreeMap::new();
    for (i, c) in state.cultures.iter().enumerate() {
        culture_by_id.insert(c.id, i);
    }
    let mut polity_by_id: BTreeMap<u32, usize> = BTreeMap::new();
    for (i, p) in state.polities.iter().enumerate() {
        polity_by_id.insert(p.id, i);
    }
    let living_ids = living_culture_ids(state);

    if state.settlements.is_empty() {
        project_cultures_to_cells(state);
        return;
    }

    let inputs = ShareInputs::new(state, living_ids);
    let s_count = state.settlements.len();

    for i in 0..s_count {
        let s = &state.settlements[i];
        if s.pinned && s.culture_shares.as_ref().is_some_and(|o| !o.is_empty()) {
            if s.architecture.is_none() {
                let arch = resolve_settlement_architecture(state, s, &polity_by_id, &culture_by_id);
                state.settlements[i].architecture = Some(arch);
            }
            continue;
        }

        let weights = settlement_culture_weights(state, &inputs, &polity_by_id, i);
        let base_cid = inputs.base_living_cid[i] as u32;
        let normalized = normalize_culture_weights(&weights, base_cid);
        let top_cid = leading_culture(&normalized, base_cid);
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

/// The ids of the living cultures (of every culture, when none is living).
fn living_culture_ids(state: &WorldState) -> BTreeSet<u32> {
    let mut living_ids: BTreeSet<u32> = BTreeSet::new();
    for c in state.cultures.iter().filter(|c| is_living_culture(c)) {
        living_ids.insert(c.id);
    }
    if living_ids.is_empty() {
        for c in &state.cultures {
            living_ids.insert(c.id);
        }
    }
    living_ids
}

/// The raw culture weights of settlement `i`: its own living culture, its rulers', its
/// substrate's, and its trade partners'.
fn settlement_culture_weights(
    state: &WorldState,
    inputs: &ShareInputs,
    polity_by_id: &BTreeMap<u32, usize>,
    i: usize,
) -> BTreeMap<u32, f64> {
    let s = &state.settlements[i];
    let living_ids = &inputs.living_ids;
    let base_cid = inputs.base_living_cid[i] as u32;
    let mut weights: BTreeMap<u32, f64> = BTreeMap::new();
    weights.insert(base_cid, 1.0);

    // 1. Elite dominance / ruling superstrate enclave
    if let Some(&pi) = polity_by_id.get(&s.polity_id) {
        let polity = &state.polities[pi];
        if living_ids.contains(&polity.dominant_culture_id) && polity.dominant_culture_id != base_cid {
            inputs.add_weight(&mut weights, polity.dominant_culture_id, ruling_enclave_weight(s.administrative_tier));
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
        inputs.add_weight(&mut weights, sub_cid, sub_str * substrate_urban_mult(s.administrative_tier));
    }

    // 3. Trade-partner, port & cross-border minorities
    let mut seen_two_hop = add_neighbor_minorities(state, inputs, &mut weights, i);
    let allow_two_hop =
        inputs.is_harbor[i] == 1 || s.population >= 10_000.0 || s.administrative_tier == AdministrativeTier::Capital;
    if allow_two_hop {
        add_two_hop_minorities(state, inputs, &mut weights, &mut seen_two_hop, i);
    }
    weights
}

/// Adds the cultures of the settlement's direct trade partners, weighted by contact (stronger
/// by water, through a harbor and across a border). Returns the settlements seen so far.
fn add_neighbor_minorities(
    state: &WorldState,
    inputs: &ShareInputs,
    weights: &mut BTreeMap<u32, f64>,
    i: usize,
) -> BTreeSet<usize> {
    let s = &state.settlements[i];
    let (living_ids, base_living_cid, is_harbor) = (&inputs.living_ids, &inputs.base_living_cid, &inputs.is_harbor);
    let base_cid = base_living_cid[i] as u32;
    let edges = &inputs.graph.adj[i];
    let mut seen_two_hop: BTreeSet<usize> = BTreeSet::new();
    seen_two_hop.insert(i);
    for edge in edges {
        seen_two_hop.insert(edge.to_idx);
        let nb = &state.settlements[edge.to_idx];
        let nb_cid = base_living_cid[edge.to_idx] as u32;
        if nb_cid == base_cid || !living_ids.contains(&nb_cid) {
            continue;
        }

        let trade_factor = f64::min(1.0, f64::max(0.0, edge.trade));
        let raw_contact = f64::exp(-edge.base_cost / 440.0)
            * (0.35 + 0.65 * trade_factor)
            * (f64::max(100.0, nb.population) / f64::max(600.0, s.population)).sqrt();
        let mut contact = f64::min(0.38, f64::max(0.0, raw_contact));
        if edge.medium.is(RouteMedium::Sea) || edge.medium.is(RouteMedium::River) || is_harbor[i] == 1 {
            contact *= 1.4;
        }
        if nb.polity_id != s.polity_id {
            contact *= 1.3;
        }
        inputs.add_weight(weights, nb_cid, contact * 0.36);
    }
    seen_two_hop
}

/// Adds, for a harbor, large city or capital, the cultures of the settlements two trade hops away.
fn add_two_hop_minorities(
    state: &WorldState,
    inputs: &ShareInputs,
    weights: &mut BTreeMap<u32, f64>,
    seen_two_hop: &mut BTreeSet<usize>,
    i: usize,
) {
    let s = &state.settlements[i];
    let (living_ids, base_living_cid, graph) = (&inputs.living_ids, &inputs.base_living_cid, &inputs.graph);
    let base_cid = base_living_cid[i] as u32;
    let edges = &graph.adj[i];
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
            let raw_contact = f64::exp(-total_cost / 440.0)
                * (0.35 + 0.65 * trade_factor)
                * (f64::max(100.0, nb2.population) / f64::max(600.0, s.population)).sqrt();
            let mut contact = f64::min(0.38, f64::max(0.0, raw_contact)) * 0.35;
            if e1.medium.is(RouteMedium::Sea) || e2.medium.is(RouteMedium::Sea) {
                contact *= 1.3;
            }
            inputs.add_weight(weights, nb2_cid, contact * 0.36);
        }
    }
}

/// The id of the culture with the largest normalized share (the lowest id on a tie).
fn leading_culture(normalized: &fmg_js::JsObject<f64>, base_cid: u32) -> f64 {
    let mut top_cid = base_cid as f64;
    let mut top_share = -1.0;
    for (k, &v) in normalized.iter() {
        let cid = crate::parse_num(&k);
        if v > top_share || (v == top_share && cid < top_cid) {
            top_share = v;
            top_cid = cid;
        }
    }
    top_cid
}
