//! Port of packages/generator/src/religions/normalize-settlement-shares.ts.

use super::ecological_compatibility::exclusivity_exponent;
use crate::core::{Religion, ReligionForm, WorldState};
use crate::gen::det_math::det_pow;
use fmg_js::{round, JsMap, JsObject};

struct Entry {
    rid: u32,
    val: f64,
    is_capped_mystery: bool,
}

pub fn normalize_settlement_shares(
    state: &mut WorldState,
    religions: &[Religion],
    raw: &[Vec<f64>],
    write_to_settlements: bool,
) -> Vec<JsObject<f64>> {
    // `polityById` (only `stateReligionId` is read).
    let polity_by_id: JsMap<u32, Option<u32>> = state.polities.iter().map(|p| (p.id, p.state_religion_id)).collect();
    let r_count = religions.len();
    let mut result: Vec<JsObject<f64>> = Vec::with_capacity(state.settlements.len());

    for i in 0..state.settlements.len() {
        let s = &mut state.settlements[i];
        if write_to_settlements && s.pinned && !s.religion_shares.is_empty() {
            result.push(s.religion_shares.clone());
            continue;
        }

        let pol_state_rel = polity_by_id.get(&s.polity_id).copied().flatten();
        let not_state = |r: &Religion| pol_state_rel != Some(r.id);
        let mut weights = vec![0f64; r_count];
        let mut total = 0.0;
        let mut max_raw = 0.0;
        for ri in 0..r_count {
            if raw[i][ri] > max_raw {
                max_raw = raw[i][ri];
            }
        }
        let min_raw_threshold = fmg_js::min(0.04, max_raw * 0.15);
        for ri in 0..r_count {
            let v = raw[i][ri];
            if v <= 0.0 || v < min_raw_threshold {
                continue;
            }
            let exp = exclusivity_exponent(religions[ri].exclusivity);
            let w = det_pow(v, exp);
            weights[ri] = w;
            total += w;
        }

        if total <= 1e-12 {
            let fallback_id = pol_state_rel
                .or_else(|| religions.iter().find(|r| r.form != ReligionForm::Mystery).map(|r| r.id))
                .or_else(|| religions.first().map(|r| r.id))
                .unwrap_or(1);
            let mut shares = JsObject::new();
            shares.insert_num(fallback_id as f64, 1.0);
            if write_to_settlements {
                s.religion_shares = shares.clone();
            }
            result.push(shares);
            continue;
        }

        let cap_of = |ineq: f64| fmg_js::min(0.25, fmg_js::max(0.05, 0.08 + ineq * 0.22));
        let mut shares = vec![0f64; r_count];
        let mut capped_total = 0.0;
        let mut uncapped_total = 0.0;
        for ri in 0..r_count {
            let sh = weights[ri] / total;
            let r = &religions[ri];
            if r.form == ReligionForm::Mystery && not_state(r) {
                let cap = cap_of(s.economy.inequality);
                if sh > cap {
                    shares[ri] = cap;
                    capped_total += cap;
                    continue;
                }
            }
            shares[ri] = sh;
            uncapped_total += sh;
        }
        if capped_total > 0.0 && uncapped_total > 1e-9 {
            let scale = (1.0 - capped_total) / uncapped_total;
            for ri in 0..r_count {
                let r = &religions[ri];
                if r.form == ReligionForm::Mystery && not_state(r) && shares[ri] >= 0.05 {
                    let cap = cap_of(s.economy.inequality);
                    if (shares[ri] - cap).abs() < 1e-9 {
                        continue;
                    }
                }
                shares[ri] *= scale;
            }
        }

        let mut best_idx = 0;
        for ri in 1..r_count {
            if shares[ri] > shares[best_idx] {
                best_idx = ri;
            }
        }
        let mut kept_sum = 0.0;
        for ri in 0..r_count {
            if ri != best_idx && shares[ri] < 0.03 {
                shares[ri] = 0.0;
            } else {
                kept_sum += shares[ri];
            }
        }

        let mut out: JsObject<f64> = JsObject::new();
        let mut rounded_sum = 0.0;
        let mut top_rid = religions[best_idx].id;
        let mut top_val = -1.0;
        let mut entries: Vec<Entry> = Vec::new();

        for ri in 0..r_count {
            if shares[ri] <= 0.0 {
                continue;
            }
            let r = &religions[ri];
            let mut val = shares[ri] / kept_sum;
            let is_capped_mystery = r.form == ReligionForm::Mystery && not_state(r);
            if is_capped_mystery && val > 0.25 {
                val = 0.25;
            }
            entries.push(Entry { rid: r.id, val, is_capped_mystery });
        }

        let max_non_myst =
            entries.iter().filter(|e| !e.is_capped_mystery).fold(0.0, |m, e| if e.val > m { e.val } else { m });
        if max_non_myst > 0.0 {
            let mut total_myst = 0.0;
            for e in entries.iter_mut() {
                if e.is_capped_mystery {
                    if e.val > max_non_myst * 0.8 {
                        e.val = fmg_js::min(0.25, max_non_myst * 0.8);
                    }
                    total_myst += e.val;
                }
            }
            if total_myst > 0.25 {
                let m_scale = 0.25 / total_myst;
                for e in entries.iter_mut() {
                    if e.is_capped_mystery {
                        e.val *= m_scale;
                    }
                }
            }
        }

        let entry_sum = entries.iter().fold(0.0, |acc, e| acc + e.val);
        if (entry_sum - 1.0).abs() > 1e-9 {
            let non_myst_sum = entries.iter().filter(|e| !e.is_capped_mystery).fold(0.0, |acc, e| acc + e.val);
            let myst_sum = entry_sum - non_myst_sum;
            if non_myst_sum > 1e-9 {
                let scale = (1.0 - myst_sum) / non_myst_sum;
                for e in entries.iter_mut() {
                    if !e.is_capped_mystery {
                        e.val *= scale;
                    }
                }
            } else {
                for e in entries.iter_mut() {
                    e.val /= entry_sum;
                }
            }
        }

        for e in &entries {
            let rounded = round(e.val * 10_000.0) / 10_000.0;
            out.insert_num(e.rid as f64, rounded);
            rounded_sum += rounded;
            if !e.is_capped_mystery && rounded > top_val {
                top_val = rounded;
                top_rid = e.rid;
            }
        }
        if top_val < 0.0 {
            top_rid = entries[0].rid;
        }
        let residual = round((1.0 - rounded_sum) * 10_000.0) / 10_000.0;
        if residual != 0.0 {
            let cur = out.get_num(top_rid as f64).copied().unwrap_or(f64::NAN);
            out.insert_num(top_rid as f64, round((cur + residual) * 10_000.0) / 10_000.0);
        }

        if write_to_settlements {
            s.religion_shares = out.clone();
        }
        result.push(out);
    }

    result
}
