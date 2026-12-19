//! Upgrade arithmetic and paving budgets split out of `build_demand.rs`.

use super::compute_production_and_demand::TrafficByClass;
use std::collections::BTreeMap;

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
    pub build_cost_by_polity: BTreeMap<u32, f64>,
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
    pub paid_by_polity: Option<BTreeMap<u32, f64>>,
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
    v.sort_by(|a, b| b.r.total_cmp(&a.r).then(a.link_id.cmp(&b.link_id)).then(a.i.cmp(&b.i)));
    v.into_iter().map(|e| e.i).collect()
}
