//! Build demand (`AssignmentResult`, `build_demand`, `assign_traffic`) for economy trade.

use super::compute_production_and_demand::{
    is_water, state_tier_mult, DemandPair, EconSettlement, TrafficByClass, TrafficClass, TransportGraph,
    BORDER_CAPITAL_TONNES_PER_CAPITA, MARKET_TONNES_PER_CAPITA, MIN_SHIPMENT_TONNES, MODE_CHANGE_THROUGHPUT_WEIGHT,
    NEIGHBOUR_TONNES_PER_CAPITA, PASS_THROUGH_THROUGHPUT_SHARE, STATE_TONNES_PER_CAPITA,
};
use super::settlement_cost_matrices::{market_distance_factor, route_for, TransportPaths};
pub use super::upgrade_decisions::{
    benefit_of, decide_cart_upgrades, paved_funding_order, total_build_cost, weighted_traffic, UpgradeCandidate,
    UpgradeDecision, UpgradeReason, UpgradeTier, PAVING_BUDGET_PER_CAPITA, STATE_TRAFFIC_PREMIUM,
};
use super::goods_demand::append_goods_demand;
use super::GoodTonnes;
use crate::core::AdministrativeTier;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

#[inline]
fn unordered_key(a: u32, b: u32) -> (u32, u32) {
    if a < b { (a, b) } else { (b, a) }
}

/// The position in `sorted` (settlements in id order) of the settlement with `id`.
fn position_of(sorted: &[&EconSettlement<'_>], id: u32) -> Option<usize> {
    sorted.binary_search_by_key(&id, |s| s.id).ok()
}

/// Costs are asked for by position in the settlements sorted by id.
fn nearest_eligible(
    sorted: &[&EconSettlement<'_>],
    fi: usize,
    eligible: impl Fn(&EconSettlement<'_>) -> bool,
    market_cost: impl Fn(usize, usize) -> f64,
) -> Option<usize> {
    let mut best: Option<usize> = None;
    let mut best_cost = f64::INFINITY;
    for (oi, o) in sorted.iter().enumerate() {
        if oi == fi || !eligible(o) {
            continue;
        }
        let c = market_cost(fi, oi);
        if c.is_finite() && c < best_cost {
            best = Some(oi);
            best_cost = c;
        }
    }
    best
}

/// Each settlement's trade with its nearest market, keyed by the unordered pair of ids.
fn nearest_market_pairs(
    sorted: &[&EconSettlement<'_>],
    market_cost: impl Fn(usize, usize) -> f64,
) -> BTreeMap<(u32, u32), DemandPair> {
    let mut market_pairs: BTreeMap<(u32, u32), DemandPair> = BTreeMap::new();
    for (si, s) in sorted.iter().enumerate() {
        let partner = match s.tier {
            AdministrativeTier::None => nearest_eligible(sorted, si, |o| o.tier != AdministrativeTier::None, &market_cost),
            AdministrativeTier::Municipal => nearest_eligible(
                sorted,
                si,
                |o| o.tier == AdministrativeTier::Provincial || o.tier == AdministrativeTier::Capital,
                &market_cost,
            ),
            _ => None,
        };
        let Some(pi) = partner else { continue };
        let partner = sorted[pi];
        let tonnes = MARKET_TONNES_PER_CAPITA
            * f64::min(s.population, partner.population)
            * market_distance_factor(market_cost(si, pi));
        if tonnes > MIN_SHIPMENT_TONNES {
            market_pairs.insert(
                unordered_key(s.id, partner.id),
                DemandPair { from_id: s.id, to_id: partner.id, tonnes, cls: TrafficClass::Market, good: None },
            );
        }
    }
    market_pairs
}

fn append_market_demand(
    sorted: &[&EconSettlement<'_>],
    neighbour_pairs: &[[u32; 2]],
    market_cost: impl Fn(usize, usize) -> f64,
    pairs: &mut Vec<DemandPair>,
) {
    let mut market_pairs = nearest_market_pairs(sorted, &market_cost);
    let mut neighbour_keys: BTreeMap<(u32, u32), [u32; 2]> = BTreeMap::new();
    for &[a, b] in neighbour_pairs {
        if a == b {
            continue;
        }
        let pair = if a < b { [a, b] } else { [b, a] };
        neighbour_keys.insert(unordered_key(a, b), pair);
    }
    let mut neighbour_only: Vec<DemandPair> = Vec::new();
    let mut nkeys: Vec<[u32; 2]> = neighbour_keys.values().copied().collect();
    nkeys.sort_unstable();
    for [a, b] in nkeys {
        let (Some(ai), Some(bi)) = (position_of(sorted, a), position_of(sorted, b)) else { continue };
        let c = market_cost(ai, bi);
        if !c.is_finite() {
            continue;
        }
        let tonnes = NEIGHBOUR_TONNES_PER_CAPITA
            * f64::min(sorted[ai].population, sorted[bi].population)
            * market_distance_factor(c);
        if let Some(existing) = market_pairs.get_mut(&unordered_key(a, b)) {
            existing.tonnes = f64::max(existing.tonnes, tonnes);
        } else if tonnes > MIN_SHIPMENT_TONNES {
            neighbour_only.push(DemandPair { from_id: a, to_id: b, tonnes, cls: TrafficClass::Market, good: None });
        }
    }
    pairs.extend(market_pairs.into_values());
    pairs.extend(neighbour_only);
}

fn append_state_demand(sorted: &[&EconSettlement<'_>], bordering_capital_pairs: &[[u32; 2]], pairs: &mut Vec<DemandPair>) {
    let mut capital_of_polity: BTreeMap<u32, &EconSettlement<'_>> = BTreeMap::new();
    for s in sorted {
        if s.tier == AdministrativeTier::Capital && !capital_of_polity.contains_key(&s.polity_id) {
            capital_of_polity.insert(s.polity_id, s);
        }
    }
    for s in sorted {
        if s.tier == AdministrativeTier::Capital {
            continue;
        }
        let Some(capital) = capital_of_polity.get(&s.polity_id) else { continue };
        let tonnes = STATE_TONNES_PER_CAPITA * state_tier_mult(s.tier) * s.population;
        if tonnes > MIN_SHIPMENT_TONNES {
            pairs.push(DemandPair { from_id: s.id, to_id: capital.id, tonnes, cls: TrafficClass::State, good: None });
        }
    }
    for &[a, b] in bordering_capital_pairs {
        let (Some(ai), Some(bi)) = (position_of(sorted, a), position_of(sorted, b)) else { continue };
        let tonnes = BORDER_CAPITAL_TONNES_PER_CAPITA * (sorted[ai].population * sorted[bi].population).sqrt();
        if tonnes > MIN_SHIPMENT_TONNES {
            pairs.push(DemandPair { from_id: a, to_id: b, tonnes, cls: TrafficClass::State, good: None });
        }
    }
}

/// Demand pairs for one pass. `cost` is the goods-class cost; `market_cost` how market-class
/// traffic travels. Both take settlement ids.
pub fn build_demand(
    settlements: &[EconSettlement<'_>],
    cost: impl Fn(u32, u32) -> f64,
    bordering_capital_pairs: &[[u32; 2]],
    neighbour_pairs: &[[u32; 2]],
    market_cost: impl Fn(u32, u32) -> f64,
) -> Vec<DemandPair> {
    let mut ids: Vec<u32> = settlements.iter().map(|s| s.id).collect();
    ids.sort_unstable();
    build_demand_by_position(
        settlements,
        |a, b| cost(ids[a], ids[b]),
        bordering_capital_pairs,
        neighbour_pairs,
        |a, b| market_cost(ids[a], ids[b]),
    )
}

/// `build_demand` with the costs asked for by position in the settlements sorted by id (the ids
/// must be distinct), which saves the callers that hold cost matrices in that order a lookup by
/// id per pair.
pub fn build_demand_by_position(
    settlements: &[EconSettlement<'_>],
    cost: impl Fn(usize, usize) -> f64,
    bordering_capital_pairs: &[[u32; 2]],
    neighbour_pairs: &[[u32; 2]],
    market_cost: impl Fn(usize, usize) -> f64,
) -> Vec<DemandPair> {
    let mut sorted: Vec<&EconSettlement<'_>> = settlements.iter().collect();
    sorted.sort_by_key(|a| a.id);
    assert!(sorted.windows(2).all(|w| w[0].id < w[1].id), "build_demand: settlement ids must be distinct");
    let mut pairs: Vec<DemandPair> = Vec::new();
    append_market_demand(&sorted, neighbour_pairs, market_cost, &mut pairs);
    append_state_demand(&sorted, bordering_capital_pairs, &mut pairs);
    append_goods_demand(&sorted, cost, &mut pairs);
    pairs
}

/// `AssignmentResult`. `throughput` and `arrivals` are keyed by settlement id (lookups only).
pub struct AssignmentResult {
    pub edge_traffic: Vec<TrafficByClass>,
    pub throughput: FxHashMap<u32, f64>,
    pub arrivals: FxHashMap<u32, GoodTonnes>,
}

/// All-or-nothing assignment of every pair onto its path; no congestion.
pub fn assign_traffic(graph: &TransportGraph, pairs: &[DemandPair], paths: &mut TransportPaths<'_>) -> AssignmentResult {
    let mut edge_traffic: Vec<TrafficByClass> = vec![TrafficByClass::default(); graph.edges.len()];
    let mut throughput: FxHashMap<u32, f64> = FxHashMap::default();
    let mut arrivals: FxHashMap<u32, GoodTonnes> = FxHashMap::default();
    fn add(throughput: &mut FxHashMap<u32, f64>, id: Option<u32>, v: f64) {
        if let Some(id) = id {
            *throughput.entry(id).or_insert(0.0) += v;
        }
    }
    // Lowest settlement id wins when several share a node.
    let mut ids: Vec<u32> = graph.node_of_settlement.keys().copied().collect();
    ids.sort_unstable();
    let mut settlement_at_node: FxHashMap<usize, u32> = FxHashMap::default();
    for id in ids {
        let node = graph.node_of_settlement[&id];
        settlement_at_node.entry(node).or_insert(id);
    }
    assert!(std::ptr::eq(paths.graph, graph), "assignTraffic: paths were searched on another graph");

    let mut edges_back: Vec<usize> = Vec::new();
    for pair in pairs {
        if pair.from_id == pair.to_id || pair.tonnes <= 0.0 || pair.tonnes.is_nan() {
            continue;
        }
        let (Some(&from), Some(&to)) =
            (graph.node_of_settlement.get(&pair.from_id), graph.node_of_settlement.get(&pair.to_id))
        else {
            continue;
        };
        let (sp, end) = route_for(paths, pair.cls, from, to);
        if !end.cost.is_finite() {
            continue;
        }
        let mut state = end.state;
        edges_back.clear();
        while sp.prev_state[state] >= 0 {
            edges_back.push(sp.prev_edge[state] as usize);
            state = sp.prev_state[state] as usize;
        }
        edges_back.reverse();
        for &eid in &edges_back {
            *edge_traffic[eid].get_mut(pair.cls) += pair.tonnes;
        }

        add(&mut throughput, Some(pair.from_id), pair.tonnes);
        add(&mut throughput, Some(pair.to_id), pair.tonnes);
        let mut node = from;
        for i in 0..edges_back.len().saturating_sub(1) {
            let e = &graph.edges[edges_back[i]];
            node = if e.a == node { e.b } else { e.a };
            let changes = is_water(e.mode) != is_water(graph.edges[edges_back[i + 1]].mode);
            add(
                &mut throughput,
                settlement_at_node.get(&node).copied(),
                pair.tonnes * if changes { MODE_CHANGE_THROUGHPUT_WEIGHT } else { PASS_THROUGH_THROUGHPUT_SHARE },
            );
        }
        if let Some(good) = pair.good {
            let got = arrivals.entry(pair.to_id).or_default();
            got.set(good, got.get_or0(good) + pair.tonnes);
        }
    }
    AssignmentResult { edge_traffic, throughput, arrivals }
}
