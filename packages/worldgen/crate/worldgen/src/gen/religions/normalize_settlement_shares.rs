//! Implements `normalize_settlement_shares` for religions.

use super::religion_lookups::exclusivity_exponent;
use crate::core::{Religion, ReligionForm, WorldState};
use std::collections::BTreeMap;

struct Entry {
    rid: u32,
    val: f64,
    is_capped_mystery: bool,
}

/// Whether `r` is a mystery cult that is not the polity's state religion (its share is capped).
fn is_capped_mystery(r: &Religion, pol_state_rel: Option<u32>) -> bool {
    r.form == ReligionForm::Mystery && pol_state_rel != Some(r.id)
}

/// `cap_of(ineq)`: the largest share a capped mystery cult may hold.
fn cap_of(ineq: f64) -> f64 {
    crate::math::clamp_nan_lo(0.08 + ineq * 0.22, 0.05, 0.25)
}

pub fn normalize_settlement_shares(
    state: &mut WorldState,
    religions: &[Religion],
    raw: &[Vec<f64>],
    write_to_settlements: bool,
) -> Vec<BTreeMap<u32, f64>> {
    // `polityById` (only `stateReligionId` is read).
    let polity_by_id: BTreeMap<u32, Option<u32>> = state.polities.iter().map(|p| (p.id, p.state_religion_id)).collect();
    let mut result: Vec<BTreeMap<u32, f64>> = Vec::with_capacity(state.settlements.len());

    for i in 0..state.settlements.len() {
        let s = &mut state.settlements[i];
        if write_to_settlements && s.pinned && !s.religion_shares.is_empty() {
            result.push(s.religion_shares.clone());
            continue;
        }

        let pol_state_rel = polity_by_id.get(&s.polity_id).copied().flatten();
        let out = settlement_shares(religions, &raw[i], pol_state_rel, s.economy.inequality);
        if write_to_settlements {
            s.religion_shares = out.clone();
        }
        result.push(out);
    }

    result
}

/// One settlement's religion shares from its row of raw influences: all of the fallback religion
/// when no influence reaches it.
fn settlement_shares(religions: &[Religion], raw_row: &[f64], pol_state_rel: Option<u32>, inequality: f64) -> BTreeMap<u32, f64> {
    let (weights, total) = exclusivity_weights(religions, raw_row);
    if total <= 1e-12 {
        let fallback_id = pol_state_rel
            .or_else(|| religions.iter().find(|r| r.form != ReligionForm::Mystery).map(|r| r.id))
            .or_else(|| religions.first().map(|r| r.id))
            .unwrap_or(1);
        let mut shares = BTreeMap::new();
        shares.insert(fallback_id, 1.0);
        return shares;
    }

    let mut shares = capped_shares(religions, &weights, total, pol_state_rel, inequality);
    let (best_idx, kept_sum) = drop_minor_shares(&mut shares);
    let mut entries = kept_entries(religions, &shares, kept_sum, pol_state_rel);
    hold_mysteries_below_leader(&mut entries);
    renormalize_entries(&mut entries);
    rounded_shares(&entries, religions[best_idx].id)
}

/// Each religion's raw influence raised to its exclusivity exponent (0 below the noise
/// threshold), and their total.
fn exclusivity_weights(religions: &[Religion], raw_row: &[f64]) -> (Vec<f64>, f64) {
    let r_count = religions.len();
let mut weights = vec![0f64; r_count];
let mut total = 0.0;
let mut max_raw = 0.0;
for &v in raw_row.iter().take(r_count) {
    if v > max_raw {
        max_raw = v;
    }
}
let min_raw_threshold = f64::min(0.04, max_raw * 0.15);
for ri in 0..r_count {
    let v = raw_row[ri];
    if v <= 0.0 || v < min_raw_threshold {
        continue;
    }
    let exp = exclusivity_exponent(religions[ri].exclusivity);
    let w = f64::powf(v, exp);
    weights[ri] = w;
    total += w;
}
    (weights, total)
}

/// The weights as shares of `total`, with capped mysteries held at their cap and the rest
/// rescaled to fill what the capped ones leave.
fn capped_shares(religions: &[Religion], weights: &[f64], total: f64, pol_state_rel: Option<u32>, inequality: f64) -> Vec<f64> {
    let r_count = religions.len();
let mut shares = vec![0f64; r_count];
let mut capped_total = 0.0;
let mut uncapped_total = 0.0;
for ri in 0..r_count {
    let sh = weights[ri] / total;
    let r = &religions[ri];
    if is_capped_mystery(r, pol_state_rel) {
        let cap = cap_of(inequality);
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
        if is_capped_mystery(r, pol_state_rel) && shares[ri] >= 0.05 {
            let cap = cap_of(inequality);
            if (shares[ri] - cap).abs() < 1e-9 {
                continue;
            }
        }
        shares[ri] *= scale;
    }
}
    shares
}

/// Zeroes every share under 3% but the largest. Returns the largest's index and the kept sum.
fn drop_minor_shares(shares: &mut [f64]) -> (usize, f64) {
    let r_count = shares.len();
let mut best_idx = 0;
for ri in 1..r_count {
    if shares[ri] > shares[best_idx] {
        best_idx = ri;
    }
}
let mut kept_sum = 0.0;
for (ri, share) in shares.iter_mut().enumerate() {
    if ri != best_idx && *share < 0.03 {
        *share = 0.0;
    } else {
        kept_sum += *share;
    }
}
    (best_idx, kept_sum)
}

/// The kept shares renormalized to `kept_sum`, a capped mystery's held to a quarter.
fn kept_entries(religions: &[Religion], shares: &[f64], kept_sum: f64, pol_state_rel: Option<u32>) -> Vec<Entry> {
    let r_count = religions.len();
    let mut entries: Vec<Entry> = Vec::new();

for ri in 0..r_count {
    if shares[ri] <= 0.0 {
        continue;
    }
    let r = &religions[ri];
    let mut val = shares[ri] / kept_sum;
    let is_capped_mystery = is_capped_mystery(r, pol_state_rel);
    if is_capped_mystery && val > 0.25 {
        val = 0.25;
    }
    entries.push(Entry { rid: r.id, val, is_capped_mystery });
}
    entries
}

/// Holds each capped mystery under 80% of the leading open religion, and all of them together
/// under a quarter.
fn hold_mysteries_below_leader(entries: &mut [Entry]) {
let max_non_myst =
    entries.iter().filter(|e| !e.is_capped_mystery).fold(0.0, |m, e| if e.val > m { e.val } else { m });
if max_non_myst > 0.0 {
    let mut total_myst = 0.0;
    for e in entries.iter_mut() {
        if e.is_capped_mystery {
            if e.val > max_non_myst * 0.8 {
                e.val = f64::min(0.25, max_non_myst * 0.8);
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
}

/// Rescales the open religions (or, without any, every entry) so the entries sum to 1.
fn renormalize_entries(entries: &mut [Entry]) {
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
}

/// The entries rounded to four decimals, the rounding residual given to the leading open
/// religion (`default_top_rid` names it when the entries hold none).
fn rounded_shares(entries: &[Entry], default_top_rid: u32) -> BTreeMap<u32, f64> {
    let mut out: BTreeMap<u32, f64> = BTreeMap::new();
    let mut rounded_sum = 0.0;
    let mut top_rid = default_top_rid;
    let mut top_val = -1.0;
    for e in entries {
        let rounded = (e.val * 10_000.0).round() / 10_000.0;
        out.insert(e.rid, rounded);
        rounded_sum += rounded;
        if !e.is_capped_mystery && rounded > top_val {
            top_val = rounded;
            top_rid = e.rid;
        }
    }
    if top_val < 0.0 {
        top_rid = entries[0].rid;
    }
    let residual = ((1.0 - rounded_sum) * 10_000.0).round() / 10_000.0;
    if residual != 0.0 {
        let cur = out.get(&top_rid).copied().unwrap_or(f64::NAN);
        out.insert(top_rid, ((cur + residual) * 10_000.0).round() / 10_000.0);
    }
    out
}
