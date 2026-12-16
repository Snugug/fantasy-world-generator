//! Which polity, province and municipality an area landmark belongs to, from the cells it covers.

use super::types::NaturalLandmark;
use crate::core::WorldCells;

/// Adds one to the count of `v` in `counts` (by value, in the order first met) and returns it.
fn count(counts: &mut Vec<(u32, usize)>, v: u32) -> usize {
    match counts.iter_mut().find(|(k, _)| *k == v) {
        Some(e) => {
            e.1 += 1;
            e.1
        }
        None => {
            counts.push((v, 1));
            1
        }
    }
}

/// The count of each value of `vals`, in the order first met.
fn counts_of(vals: impl Iterator<Item = u32>) -> Vec<(u32, usize)> {
    let mut counts = Vec::new();
    for v in vals {
        count(&mut counts, v);
    }
    counts
}

/// The positive value that first reaches the highest count in `vals` (0 when none is positive).
fn majority_positive(vals: impl Iterator<Item = u32>) -> u32 {
    let mut counts = Vec::new();
    let (mut best, mut best_count) = (0, 0);
    for v in vals.filter(|&v| v > 0) {
        let n = count(&mut counts, v);
        if n > best_count {
            best_count = n;
            best = v;
        }
    }
    best
}

/// The most frequent value of `vals`; among equally frequent values the smallest positive one,
/// and 0 only when 0 alone is the most frequent (or `vals` is empty).
fn majority_owner(vals: &[u32]) -> u32 {
    let counts = counts_of(vals.iter().copied());
    let Some(top) = counts.iter().map(|&(_, n)| n).max() else {
        return 0;
    };
    counts.iter().filter(|&&(id, n)| n == top && id > 0).map(|&(id, _)| id).min().unwrap_or(0)
}

/// The positive values holding at least 15% of `vals`, most frequent first (ties by id).
fn overlapping_polities(vals: &[u32]) -> Vec<u32> {
    let counts = counts_of(vals.iter().copied().filter(|&v| v > 0));
    let min_cells = f64::max(1.0, (vals.len() as f64 * 0.15).ceil()) as usize;
    let kept: Vec<(u32, usize)> = counts.into_iter().filter(|&(_, n)| n >= min_cells).collect();
    let kept = crate::stable_sorted(kept, &|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    kept.into_iter().map(|(id, _)| id).collect()
}

/// Sets the owning polity (with every overlapping one), province and municipality of `lm` from
/// the cells `sample` it covers.
pub(super) fn assign_ownership(lm: &mut NaturalLandmark, cells: &WorldCells, sample: &[u32]) {
    let polities: Vec<u32> = sample.iter().map(|&c| cells.polity_id[c as usize] as u32).collect();
    let pid = majority_owner(&polities);
    lm.polity_id = pid;
    lm.polity_ids = overlapping_polities(&polities);
    if pid == 0 {
        return;
    }
    let owned = || sample.iter().map(|&c| c as usize).filter(|&c| cells.polity_id[c] as u32 == pid);
    lm.province_id = majority_positive(owned().map(|c| cells.province_id[c] as u32));
    lm.municipality_id = majority_positive(owned().map(|c| cells.municipality_id[c] as u32));
}
