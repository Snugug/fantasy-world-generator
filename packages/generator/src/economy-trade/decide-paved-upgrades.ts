// `decidePavedUpgrades`, `pavingBudgets`.
import {
  benefitOf,
  pavedFundingOrder,
  PAVING_BUDGET_PER_CAPITA,
  totalBuildCost,
  type UpgradeCandidate,
  type UpgradeDecision,
} from './build-demand.js';
import { DEFAULT_PROSPERITY } from './compute-hinterland-scores.js';
import type { EconSettlement } from './compute-production-and-demand.js';

/**
 * Paved: must pay as above; then funded in descending benefit / cost (ties by linkId), each polity
 * paying its own share. Where a polity's budget cannot cover its share, the link's end polities
 * (`endPolityIds`, ascending) may pay the shortfall from what they have left after their own shares
 * (a cross-border link's other polity pays what its neighbour cannot); built only if the whole cost
 * is covered. Any cost on polity 0 is 'unclaimed-land'. Budgets are decremented in place and each
 * built decision records `paidByPolity`. Decisions are returned in input order.
 */
export function decidePavedUpgrades(
  cands: readonly UpgradeCandidate[],
  budget: Map<number, number>,
): UpgradeDecision[] {
  const decisions: UpgradeDecision[] = cands.map((c) => ({ ...c, built: false, reason: 'does-not-pay' as const }));
  for (const i of pavedFundingOrder(cands)) {
    const c = cands[i]!;
    const d = decisions[i]!;
    if (benefitOf(c) < totalBuildCost(c)) continue;
    if ((c.buildCostByPolity.get(0) ?? 0) > 0) {
      d.reason = 'unclaimed-land';
      continue;
    }
    const shares = [...c.buildCostByPolity.entries()].sort((a, b) => a[0] - b[0]);
    const paid = new Map<number, number>();
    let shortfall = 0;
    for (const [id, v] of shares) {
      const p = Math.min(v, Math.max(0, budget.get(id) ?? 0));
      paid.set(id, p);
      shortfall += v - p;
    }
    for (const id of c.endPolityIds ?? []) {
      if (!(shortfall > 0)) break;
      const spare = Math.max(0, budget.get(id) ?? 0) - (paid.get(id) ?? 0);
      const take = Math.min(spare, shortfall);
      if (take <= 0) continue;
      paid.set(id, (paid.get(id) ?? 0) + take);
      shortfall -= take;
    }
    if (shortfall > 1e-9 * Math.max(1, totalBuildCost(c))) {
      d.reason = 'no-budget';
      continue;
    }
    for (const [id, v] of paid) budget.set(id, (budget.get(id) ?? 0) - v);
    d.built = true;
    d.reason = 'pays';
    d.paidByPolity = paid;
  }
  return decisions;
}

/** Paving budget per polity: PAVING_BUDGET_PER_CAPITA x sum(population x prosperity). Polity 0 gets none. */
export function pavingBudgets(
  settlements: readonly EconSettlement[],
  prosperity: ReadonlyMap<number, number>,
): Map<number, number> {
  const sums = new Map<number, number>();
  for (const s of settlements) {
    if (s.polityId === 0) continue;
    sums.set(s.polityId, (sums.get(s.polityId) ?? 0) + s.population * (prosperity.get(s.id) ?? DEFAULT_PROSPERITY));
  }
  const out = new Map<number, number>();
  for (const [id, sum] of sums) out.set(id, PAVING_BUDGET_PER_CAPITA * sum);
  return out;
}
