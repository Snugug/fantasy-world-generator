//! Port of packages/generator/src/economy-trade/build-demand.ts.

use super::compute_hinterland_scores::GoodTonnes;
use super::compute_production_and_demand::{
    is_water, reach_cost, state_tier_mult, DemandPair, EconSettlement, TrafficByClass, TrafficClass, TransportGraph,
    BORDER_CAPITAL_TONNES_PER_CAPITA, MARKET_TONNES_PER_CAPITA, MIN_SHIPMENT_TONNES, MODE_CHANGE_THROUGHPUT_WEIGHT,
    NEIGHBOUR_TONNES_PER_CAPITA, PASS_THROUGH_THROUGHPUT_SHARE, STATE_TONNES_PER_CAPITA,
};
use super::settlement_cost_matrices::{market_distance_factor, route_for, TransportPaths};
use crate::core::{AdministrativeTier, TRADE_GOODS, TRADE_GOOD_SPECS};
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::FxHashMap;

/// Demand pairs for one pass. `cost` is the goods-class cost; `market_cost` how market-class
/// traffic travels.
pub fn build_demand(
    settlements: &[EconSettlement<'_>],
    cost: &dyn Fn(u32, u32) -> f64,
    bordering_capital_pairs: &[[u32; 2]],
    neighbour_pairs: &[[u32; 2]],
    market_cost: &dyn Fn(u32, u32) -> f64,
) -> Vec<DemandPair> {
    let mut sorted: Vec<&EconSettlement<'_>> = settlements.iter().collect();
    fmg_js::sort::sort_by(&mut sorted, |a, b| a.id as f64 - b.id as f64);
    let mut pairs: Vec<DemandPair> = Vec::new();
    let unordered_key = |a: u32, b: u32| -> (u32, u32) { if a < b { (a, b) } else { (b, a) } };

    let nearest = |from: &EconSettlement<'_>, eligible: &dyn Fn(&EconSettlement<'_>) -> bool| -> Option<usize> {
        let mut best: Option<usize> = None;
        let mut best_cost = f64::INFINITY;
        for (oi, o) in sorted.iter().enumerate() {
            if o.id == from.id || !eligible(o) {
                continue;
            }
            let c = market_cost(from.id, o.id);
            if c.is_finite() && c < best_cost {
                best = Some(oi);
                best_cost = c;
            }
        }
        best
    };
    let mut market_pairs: JsMap<(u32, u32), DemandPair> = js_map();
    for s in &sorted {
        let partner = match s.tier {
            AdministrativeTier::None => nearest(s, &|o| o.tier != AdministrativeTier::None),
            AdministrativeTier::Municipal => {
                nearest(s, &|o| o.tier == AdministrativeTier::Provincial || o.tier == AdministrativeTier::Capital)
            }
            _ => None,
        };
        let Some(pi) = partner else { continue };
        let partner = sorted[pi];
        let tonnes = MARKET_TONNES_PER_CAPITA
            * fmg_js::min(s.population, partner.population)
            * market_distance_factor(market_cost(s.id, partner.id));
        if tonnes > MIN_SHIPMENT_TONNES {
            market_pairs.insert(
                unordered_key(s.id, partner.id),
                DemandPair { from_id: s.id, to_id: partner.id, tonnes, cls: TrafficClass::Market, good: None },
            );
        }
    }

    let mut neighbour_keys: JsMap<(u32, u32), [u32; 2]> = js_map();
    for &[a, b] in neighbour_pairs {
        if a == b {
            continue;
        }
        let pair = if a < b { [a, b] } else { [b, a] };
        neighbour_keys.insert(unordered_key(a, b), pair);
    }
    let by_settlement_id: FxHashMap<u32, &EconSettlement<'_>> = sorted.iter().map(|s| (s.id, *s)).collect();
    let mut neighbour_only: Vec<DemandPair> = Vec::new();
    let mut nkeys: Vec<[u32; 2]> = neighbour_keys.values().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut nkeys, |x, y| {
        let d = x[0] as f64 - y[0] as f64;
        if d != 0.0 {
            d
        } else {
            x[1] as f64 - y[1] as f64
        }
    });
    for [a, b] in nkeys {
        let sa = by_settlement_id.get(&a);
        let sb = by_settlement_id.get(&b);
        let c = market_cost(a, b);
        let (Some(sa), Some(sb)) = (sa, sb) else { continue };
        if !c.is_finite() {
            continue;
        }
        let tonnes = NEIGHBOUR_TONNES_PER_CAPITA * fmg_js::min(sa.population, sb.population) * market_distance_factor(c);
        if let Some(existing) = market_pairs.get_mut(&unordered_key(a, b)) {
            existing.tonnes = fmg_js::max(existing.tonnes, tonnes);
        } else if tonnes > MIN_SHIPMENT_TONNES {
            neighbour_only.push(DemandPair { from_id: a, to_id: b, tonnes, cls: TrafficClass::Market, good: None });
        }
    }
    pairs.extend(market_pairs.into_values());
    pairs.extend(neighbour_only);

    // State.
    let mut capital_of_polity: JsMap<u32, &EconSettlement<'_>> = js_map();
    for s in &sorted {
        if s.tier == AdministrativeTier::Capital && !capital_of_polity.contains_key(&s.polity_id) {
            capital_of_polity.insert(s.polity_id, s);
        }
    }
    for s in &sorted {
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
        let (Some(sa), Some(sb)) = (by_settlement_id.get(&a), by_settlement_id.get(&b)) else { continue };
        let tonnes = BORDER_CAPITAL_TONNES_PER_CAPITA * (sa.population * sb.population).sqrt();
        if tonnes > MIN_SHIPMENT_TONNES {
            pairs.push(DemandPair { from_id: a, to_id: b, tonnes, cls: TrafficClass::State, good: None });
        }
    }

    // Goods: cheapest delivered cost first, within the good's reach. `remaining` is a Map keyed by
    // settlement id; only lookups are made, so a dense array by sorted position serves.
    let n = sorted.len();
    for &good in TRADE_GOODS {
        let reach = reach_cost(TRADE_GOOD_SPECS[good as usize].value_to_weight);
        let mut remaining: Vec<Option<f64>> = vec![None; n];
        for (i, s) in sorted.iter().enumerate() {
            let v = s.goods.surplus_deficit.get_or0(good);
            if v.abs() > MIN_SHIPMENT_TONNES {
                remaining[i] = Some(v);
            }
        }
        struct Cand {
            from: u32,
            to: u32,
            fi: usize,
            ti: usize,
            cost: f64,
        }
        let mut candidates: Vec<Cand> = Vec::new();
        for (fi, f) in sorted.iter().enumerate() {
            if remaining[fi].unwrap_or(0.0) <= 0.0 {
                continue;
            }
            for (ti, t) in sorted.iter().enumerate() {
                if remaining[ti].unwrap_or(0.0) >= 0.0 {
                    continue;
                }
                let c = cost(f.id, t.id);
                if c.is_finite() && c <= reach {
                    candidates.push(Cand { from: f.id, to: t.id, fi, ti, cost: c });
                }
            }
        }
        fmg_js::sort::sort_by(&mut candidates, |x, y| {
            let d = x.cost - y.cost;
            if fmg_js::truthy(d) {
                return d;
            }
            let d2 = x.from as f64 - y.from as f64;
            if d2 != 0.0 {
                d2
            } else {
                x.to as f64 - y.to as f64
            }
        });
        for c in &candidates {
            let tonnes = fmg_js::min(remaining[c.fi].unwrap(), -remaining[c.ti].unwrap());
            if tonnes <= MIN_SHIPMENT_TONNES {
                continue;
            }
            remaining[c.fi] = Some(remaining[c.fi].unwrap() - tonnes);
            remaining[c.ti] = Some(remaining[c.ti].unwrap() + tonnes);
            pairs.push(DemandPair { from_id: c.from, to_id: c.to, tonnes, cls: TrafficClass::Goods, good: Some(good) });
        }
    }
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
    fmg_js::sort::v8_sort_copy(&mut ids, |a, b| a as f64 - b as f64);
    let mut settlement_at_node: FxHashMap<usize, u32> = FxHashMap::default();
    for id in ids {
        let node = graph.node_of_settlement[&id];
        settlement_at_node.entry(node).or_insert(id);
    }
    assert!(std::ptr::eq(paths.graph, graph), "assignTraffic: paths were searched on another graph");

    let mut edges_back: Vec<usize> = Vec::new();
    for pair in pairs {
        if pair.from_id == pair.to_id || !(pair.tonnes > 0.0) {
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

// ---- Upgrade arithmetic and paving budgets ----

pub const STATE_TRAFFIC_PREMIUM: f64 = 8.0;

pub const PAVING_BUDGET_PER_CAPITA: f64 = 9.3;

/// `UpgradeCandidate['tier']`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpgradeTier {
    UnpavedRoad,
    PavedRoad,
}

#[derive(Clone, Debug)]
pub struct UpgradeCandidate {
    pub link_id: u32,
    pub tier: UpgradeTier,
    pub status_quo_cost: f64,
    pub new_travel_cost: f64,
    /// JS Map polityId -> cost, insertion-ordered.
    pub build_cost_by_polity: JsMap<u32, f64>,
    pub built_edges: Option<Vec<[u32; 2]>>,
    pub end_polity_ids: Option<Vec<u32>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UpgradeReason {
    Pays,
    DoesNotPay,
    NoBudget,
    UnclaimedLand,
}

#[derive(Clone, Debug)]
pub struct UpgradeDecision {
    pub candidate: UpgradeCandidate,
    pub built: bool,
    pub reason: UpgradeReason,
    pub paid_by_polity: Option<JsMap<u32, f64>>,
}

pub fn weighted_traffic(t: &TrafficByClass, tier: UpgradeTier) -> f64 {
    t.market + t.goods + t.state * if tier == UpgradeTier::PavedRoad { STATE_TRAFFIC_PREMIUM } else { 1.0 }
}

pub fn total_build_cost(c: &UpgradeCandidate) -> f64 {
    let mut sum = 0.0;
    for v in c.build_cost_by_polity.values() {
        sum += v;
    }
    sum
}

pub fn benefit_of(c: &UpgradeCandidate) -> f64 {
    c.status_quo_cost - c.new_travel_cost
}

/// Cart roads: built iff statusQuoCost - newTravelCost >= total build cost.
pub fn decide_cart_upgrades(cands: &[UpgradeCandidate]) -> Vec<UpgradeDecision> {
    cands
        .iter()
        .map(|c| {
            let built = benefit_of(c) >= total_build_cost(c);
            UpgradeDecision {
                candidate: c.clone(),
                built,
                reason: if built { UpgradeReason::Pays } else { UpgradeReason::DoesNotPay },
                paid_by_polity: None,
            }
        })
        .collect()
}

/// Indices of `cands` in the order paving funds them.
pub fn paved_funding_order(cands: &[UpgradeCandidate]) -> Vec<usize> {
    let ratio = |c: &UpgradeCandidate| -> f64 {
        let cost = total_build_cost(c);
        let benefit = benefit_of(c);
        if cost > 0.0 {
            benefit / cost
        } else if benefit > 0.0 {
            f64::INFINITY
        } else {
            0.0
        }
    };
    struct E {
        i: usize,
        link_id: u32,
        r: f64,
    }
    let mut v: Vec<E> = cands.iter().enumerate().map(|(i, c)| E { i, link_id: c.link_id, r: ratio(c) }).collect();
    fmg_js::sort::sort_by(&mut v, |a, b| {
        if a.r == b.r {
            let d = a.link_id as f64 - b.link_id as f64;
            if d != 0.0 {
                d
            } else {
                a.i as f64 - b.i as f64
            }
        } else if b.r > a.r {
            1.0
        } else {
            -1.0
        }
    });
    v.into_iter().map(|e| e.i).collect()
}
