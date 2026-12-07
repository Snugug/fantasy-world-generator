//! Port of packages/generator/src/settlement-ontology/register-endpoint.ts.
//!
//! Part of `synthesizeSettlementOntologies`: the lookups every settlement's synthesis reads. The
//! `Map`s of the TS are only ever looked up (never iterated), so they are hash maps here; the
//! culture / religion / polity maps hold indexes into `state.cultures` / `state.religions` /
//! `state.polities` (a later duplicate id wins, as with `new Map(entries)`).

use crate::core::{ReligionForm, RouteMedium, WorldState};
use crate::gen::rail::{compute_settlement_commodity_profiles, SettlementCommodityProfile};
use crate::gen::settlement_commerce::{compute_settlement_trade_contexts, top_manufacturer_ids, SettlementTradeContext};
use fmg_js as js;
use fmg_js::JsMap;
use rustc_hash::FxHashMap;

/// A `Set<RouteMedium>` as a bit mask (only `has` is ever asked).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct MediumSet(u8);

impl MediumSet {
    fn bit(m: RouteMedium) -> u8 {
        match m {
            RouteMedium::Land => 1,
            RouteMedium::River => 2,
            RouteMedium::Sea => 4,
            RouteMedium::Rail => 8,
            RouteMedium::Airship => 16,
            RouteMedium::Teleportation => 32,
        }
    }

    pub fn add(&mut self, m: RouteMedium) {
        self.0 |= Self::bit(m);
    }

    pub fn has(&self, m: RouteMedium) -> bool {
        self.0 & Self::bit(m) != 0
    }
}

pub struct SettlementOntologiesRegisterEndpoint {
    pub commodity_profiles: JsMap<u32, SettlementCommodityProfile>,
    pub connected_mediums: FxHashMap<i64, MediumSet>,
    pub culture_by_id: FxHashMap<u32, usize>,
    pub hearth_religion_by_settlement: FxHashMap<u32, usize>,
    pub holy_site_religion_by_settlement: FxHashMap<u32, usize>,
    pub median_trade: f64,
    pub polity_map: FxHashMap<u32, usize>,
    pub rail_degree_by_settlement: FxHashMap<i64, f64>,
    pub religion_by_id: FxHashMap<u32, usize>,
    pub route_degree_by_settlement: FxHashMap<i64, f64>,
    pub top_manufacturers: rustc_hash::FxHashSet<u32>,
    pub trade_contexts: JsMap<u32, SettlementTradeContext>,
}

pub fn settlement_ontologies_register_endpoint(state: &WorldState) -> SettlementOntologiesRegisterEndpoint {
    let polity_map: FxHashMap<u32, usize> = state.polities.iter().enumerate().map(|(i, p)| (p.id, i)).collect();
    let culture_by_id: FxHashMap<u32, usize> = state.cultures.iter().enumerate().map(|(i, c)| (c.id, i)).collect();
    let religion_by_id: FxHashMap<u32, usize> = state.religions.iter().enumerate().map(|(i, r)| (r.id, i)).collect();
    let mut hearth_religion_by_settlement: FxHashMap<u32, usize> = FxHashMap::default();
    let mut holy_site_religion_by_settlement: FxHashMap<u32, usize> = FxHashMap::default();
    for (ri, r) in state.religions.iter().enumerate() {
        if r.form != ReligionForm::Mystery {
            hearth_religion_by_settlement.entry(r.center_settlement_id).or_insert(ri);
            for &hs_id in &r.holy_site_settlement_ids {
                holy_site_religion_by_settlement.entry(hs_id).or_insert(ri);
            }
        }
    }
    // Transit mediums per settlement (institutions only); trade flux comes from throughput below
    let mut connected_mediums: FxHashMap<i64, MediumSet> = FxHashMap::default();
    let mut route_degree_by_settlement: FxHashMap<i64, f64> = FxHashMap::default();
    let mut register_endpoint = |sid: i64, medium: RouteMedium| {
        connected_mediums.entry(sid).or_default().add(medium);
        *route_degree_by_settlement.entry(sid).or_insert(0.0) += 1.0;
    };
    let commodity_profiles = compute_settlement_commodity_profiles(state, None);
    let mut rail_degree_by_settlement: FxHashMap<i64, f64> = FxHashMap::default();
    for r in &state.routes {
        register_endpoint(r.from_settlement_id as i64, r.medium);
        register_endpoint(r.to_settlement_id as i64, r.medium);
        if r.medium == RouteMedium::Rail {
            *rail_degree_by_settlement.entry(r.from_settlement_id as i64).or_insert(0.0) += 1.0;
            *rail_degree_by_settlement.entry(r.to_settlement_id as i64).or_insert(0.0) += 1.0;
        }
    }
    // Land, sea and river routes only: nothing below that feeds sectors reads a transit network.
    let trade_contexts = compute_settlement_trade_contexts(state);
    let top_manufacturers = top_manufacturer_ids(state);
    let mut positive_trades: Vec<f64> =
        state.settlements.iter().map(|st| st.economy.trade_throughput).filter(|&v| v > 0.0).collect();
    js::sort::v8_sort_copy(&mut positive_trades, |a, b| a - b);
    let median_trade = if !positive_trades.is_empty() { positive_trades[positive_trades.len() / 2] } else { 0.0 };
    SettlementOntologiesRegisterEndpoint {
        commodity_profiles,
        connected_mediums,
        culture_by_id,
        hearth_religion_by_settlement,
        holy_site_religion_by_settlement,
        median_trade,
        polity_map,
        rail_degree_by_settlement,
        religion_by_id,
        route_degree_by_settlement,
        top_manufacturers,
        trade_contexts,
    }
}
