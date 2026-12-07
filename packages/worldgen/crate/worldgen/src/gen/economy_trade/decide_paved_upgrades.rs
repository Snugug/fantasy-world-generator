//! Port of packages/generator/src/economy-trade/decide-paved-upgrades.ts.

use super::build_demand::{
    benefit_of, paved_funding_order, total_build_cost, UpgradeCandidate, UpgradeDecision, UpgradeReason,
    PAVING_BUDGET_PER_CAPITA,
};
use super::compute_hinterland_scores::DEFAULT_PROSPERITY;
use super::compute_production_and_demand::EconSettlement;
use fmg_js::collections::js_map;
use fmg_js::JsMap;
use rustc_hash::FxHashMap;

/// Paved: must pay; then funded in descending benefit / cost, each polity paying its own share
/// (see the TS). Budgets are decremented in place. Decisions are returned in input order.
pub fn decide_paved_upgrades(cands: &[UpgradeCandidate], budget: &mut JsMap<u32, f64>) -> Vec<UpgradeDecision> {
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
        fmg_js::sort::sort_by(&mut shares, |a, b| a.0 as f64 - b.0 as f64);
        let mut paid: JsMap<u32, f64> = js_map();
        let mut shortfall = 0.0;
        for &(id, v) in &shares {
            let p = fmg_js::min(v, fmg_js::max(0.0, budget.get(&id).copied().unwrap_or(0.0)));
            paid.insert(id, p);
            shortfall += v - p;
        }
        for &id in c.end_polity_ids.as_deref().unwrap_or(&[]) {
            if !(shortfall > 0.0) {
                break;
            }
            let spare = fmg_js::max(0.0, budget.get(&id).copied().unwrap_or(0.0)) - paid.get(&id).copied().unwrap_or(0.0);
            let take = fmg_js::min(spare, shortfall);
            if take <= 0.0 {
                continue;
            }
            let prev = paid.get(&id).copied().unwrap_or(0.0);
            paid.insert(id, prev + take);
            shortfall -= take;
        }
        if shortfall > 1e-9 * fmg_js::max(1.0, total_build_cost(c)) {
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
pub fn paving_budgets(settlements: &[EconSettlement<'_>], prosperity: &FxHashMap<u32, f64>) -> JsMap<u32, f64> {
    let mut sums: JsMap<u32, f64> = js_map();
    for s in settlements {
        if s.polity_id == 0 {
            continue;
        }
        let prev = sums.get(&s.polity_id).copied().unwrap_or(0.0);
        sums.insert(s.polity_id, prev + s.population * prosperity.get(&s.id).copied().unwrap_or(DEFAULT_PROSPERITY));
    }
    let mut out: JsMap<u32, f64> = js_map();
    for (&id, &sum) in &sums {
        out.insert(id, PAVING_BUDGET_PER_CAPITA * sum);
    }
    out
}
