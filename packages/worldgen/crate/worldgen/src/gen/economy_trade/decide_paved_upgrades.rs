//! Decide paved upgrades helpers (`decide_paved_upgrades`, `paving_budgets`) for economy trade.

use super::build_demand::{
    benefit_of, paved_funding_order, total_build_cost, UpgradeCandidate, UpgradeDecision, UpgradeReason,
    PAVING_BUDGET_PER_CAPITA,
};
use super::DEFAULT_PROSPERITY;
use super::compute_production_and_demand::EconSettlement;
use rustc_hash::FxHashMap;
use std::collections::BTreeMap;

/// Paved: must pay; then funded in descending benefit / cost, each polity paying its own share
/// (see the TS). Budgets are decremented in place. Decisions are returned in input order.
pub fn decide_paved_upgrades(cands: &[UpgradeCandidate], budget: &mut BTreeMap<u32, f64>) -> Vec<UpgradeDecision> {
    let mut decisions: Vec<UpgradeDecision> = cands
        .iter()
        .map(|c| UpgradeDecision {
            candidate: c.clone(),
            built: false,
            reason: UpgradeReason::DoesNotPay,
            paid_by_polity: None,
        })
        .collect();
    for i in paved_funding_order(cands) {
        let c = &cands[i];
        let d = &mut decisions[i];
        if benefit_of(c) < total_build_cost(c) {
            continue;
        }
        if c.build_cost_by_polity.get(&0).copied().unwrap_or(0.0) > 0.0 {
            d.reason = UpgradeReason::UnclaimedLand;
            continue;
        }
        let mut shares: Vec<(u32, f64)> = c.build_cost_by_polity.iter().map(|(&k, &v)| (k, v)).collect();
        shares.sort_by_key(|a| a.0);
        let mut paid: BTreeMap<u32, f64> = BTreeMap::new();
        let mut shortfall = 0.0;
        for &(id, v) in &shares {
            let p = f64::min(v, f64::max(0.0, budget.get(&id).copied().unwrap_or(0.0)));
            paid.insert(id, p);
            shortfall += v - p;
        }
        for &id in c.end_polity_ids.as_deref().unwrap_or(&[]) {
            if shortfall <= 0.0 || shortfall.is_nan() {
                break;
            }
            let spare = f64::max(0.0, budget.get(&id).copied().unwrap_or(0.0)) - paid.get(&id).copied().unwrap_or(0.0);
            let take = f64::min(spare, shortfall);
            if take <= 0.0 {
                continue;
            }
            let prev = paid.get(&id).copied().unwrap_or(0.0);
            paid.insert(id, prev + take);
            shortfall -= take;
        }
        if shortfall > 1e-9 * f64::max(1.0, total_build_cost(c)) {
            d.reason = UpgradeReason::NoBudget;
            continue;
        }
        for (&id, &v) in &paid {
            let prev = budget.get(&id).copied().unwrap_or(0.0);
            budget.insert(id, prev - v);
        }
        d.built = true;
        d.reason = UpgradeReason::Pays;
        d.paid_by_polity = Some(paid);
    }
    decisions
}

/// Paving budget per polity: PAVING_BUDGET_PER_CAPITA x sum(population x prosperity).
pub fn paving_budgets(settlements: &[EconSettlement<'_>], prosperity: &FxHashMap<u32, f64>) -> BTreeMap<u32, f64> {
    let mut sums: BTreeMap<u32, f64> = BTreeMap::new();
    for s in settlements {
        if s.polity_id == 0 {
            continue;
        }
        let prev = sums.get(&s.polity_id).copied().unwrap_or(0.0);
        sums.insert(s.polity_id, prev + s.population * prosperity.get(&s.id).copied().unwrap_or(DEFAULT_PROSPERITY));
    }
    let mut out: BTreeMap<u32, f64> = BTreeMap::new();
    for (&id, &sum) in &sums {
        out.insert(id, PAVING_BUDGET_PER_CAPITA * sum);
    }
    out
}
