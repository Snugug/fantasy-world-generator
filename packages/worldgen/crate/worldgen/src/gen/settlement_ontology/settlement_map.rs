//! Port of packages/generator/src/settlement-ontology/settlement-map.ts.
//!
//! Part of `synthesizeSettlementOntologies`: `settlementMap` (pilgrimage and military traffic).

use crate::core::WorldState;
use crate::gen::religions::compute_pilgrimage_traffic::compute_pilgrimage_traffic;
use fmg_js as js;
use rustc_hash::FxHashMap;

pub fn settlement_ontologies_settlement_map(state: &mut WorldState) {
    // Update pilgrimage (via two-pass religion pilgrimage routing when religions exist) & military traffic
    let settlement_map: FxHashMap<i64, usize> =
        state.settlements.iter().enumerate().map(|(i, s)| (s.id as i64, i)).collect();
    let no_religions = state.religions.is_empty();
    let settlements = &state.settlements;
    for r in state.routes.iter_mut() {
        if r.pinned {
            continue;
        }
        let a = settlement_map.get(&(r.from_settlement_id as i64)).map(|&i| &settlements[i]);
        let b = settlement_map.get(&(r.to_settlement_id as i64)).map(|&i| &settlements[i]);
        let (Some(a), Some(b)) = (a, b) else { continue };
        let sector = |s: &crate::core::Settlement, k: &str| s.economy.sectors.get(k).copied().unwrap_or(0.0);
        if no_religions {
            r.traffic.pilgrimage = js::max(sector(a, "pilgrimage"), sector(b, "pilgrimage"));
        }
        r.traffic.military = js::max(sector(a, "garrison"), sector(b, "garrison"));
    }
    if !state.religions.is_empty() {
        compute_pilgrimage_traffic(state);
    }
}
