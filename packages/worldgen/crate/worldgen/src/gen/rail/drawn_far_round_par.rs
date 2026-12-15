//! Parallel per-station Dijkstra search for `drawn_far_round::far_round_pairs`.

#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::FxHashMap;

use super::drawn_readings::{settlement_of, FarRoundLimits, Track};
use crate::core::{Route, Settlement, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::min_heap::MinHeap;
use fmg_js::JsMap;

struct Reached {
    order: Vec<usize>,
    km: Vec<f64>,
    stamp: Vec<u32>,
    gen: u32,
}

impl Reached {
    fn new(n: usize) -> Self {
        Reached { order: Vec::new(), km: vec![0.0; n], stamp: vec![0; n], gen: 0 }
    }

    #[inline]
    fn get(&self, i: usize) -> Option<f64> {
        if self.stamp[i] == self.gen { Some(self.km[i]) } else { None }
    }
}

struct SearchScratch {
    seen: Vec<f64>,
    state_km: Vec<f64>,
    state_track: Vec<usize>,
    heap: MinHeap,
    linked: Reached,
    shortest: Reached,
}

impl SearchScratch {
    fn new(rail_len: usize, track_len: usize) -> Self {
        Self {
            seen: vec![0.0f64; rail_len * 2],
            state_km: Vec::new(),
            state_track: Vec::new(),
            heap: MinHeap::new(),
            linked: Reached::new(track_len),
            shortest: Reached::new(track_len),
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_from(
    from: i32,
    turns: bool,
    best: &mut Reached,
    seen: &mut [f64],
    state_km: &mut Vec<f64>,
    state_track: &mut Vec<usize>,
    heap: &mut MinHeap,
    tracks: &JsMap<i32, Vec<usize>>,
    all: &[Track],
    rail: &[&Route],
    turns_at: &[bool],
    carry_cos: f64,
) {
    best.gen += 1;
    best.order.clear();
    seen.fill(f64::INFINITY);
    state_km.clear();
    state_track.clear();
    heap.clear();
    if let Some(list) = tracks.get(&from) {
        for &ti in list {
            let t = &all[ti];
            let k = t.km;
            if seen[t.slot] <= k {
                continue;
            }
            seen[t.slot] = k;
            state_km.push(k);
            state_track.push(ti);
            heap.push((state_km.len() - 1) as u32, k);
        }
    }
    let mut id = heap.pop_id();
    while id >= 0 {
        let k = state_km[id as usize];
        let arrived = &all[state_track[id as usize]];
        if seen[arrived.slot] < k {
            id = heap.pop_id();
            continue;
        }
        let at_i = arrived.next;
        let had = best.get(at_i);
        if k < had.unwrap_or(f64::INFINITY) {
            if had.is_none() {
                best.stamp[at_i] = best.gen;
                best.order.push(at_i);
            }
            best.km[at_i] = k;
        }
        let via = rail[arrived.route];
        let in_t = arrived.in_tangent;
        let turn = turns && turns_at[at_i];
        let list = &tracks[arrived.next];
        for &ti in list {
            let t = &all[ti];
            if std::ptr::eq(rail[t.route], via)
                || (!turn && -(in_t[0] * t.tangent[0] + in_t[1] * t.tangent[1]) < carry_cos)
            {
                continue;
            }
            let nk = k + t.km;
            if seen[t.slot] <= nk {
                continue;
            }
            seen[t.slot] = nk;
            state_km.push(nk);
            state_track.push(ti);
            heap.push((state_km.len() - 1) as u32, nk);
        }
        id = heap.pop_id();
    }
}

/// Evaluates all stations in `froms` in parallel via Rayon and returns per-station `(from, to)`
/// far-round pairs in deterministic station & reached order.
#[allow(clippy::too_many_arguments)]
pub(super) fn evaluate_far_round_stations(
    state: &WorldState,
    by_id: &FxHashMap<i64, usize>,
    tracks: &JsMap<i32, Vec<usize>>,
    all: &[Track],
    rail: &[&Route],
    turns_at: &[bool],
    froms: &[i32],
    limits: &FarRoundLimits,
    carry_cos: f64,
    r_m: f64,
) -> Vec<Vec<(i32, i32)>> {
    let over_limit = |straight: f64, by_rail: f64| -> bool {
        (straight < limits.neighbour_km && by_rail / straight > limits.neighbour_detour)
            || (straight < limits.far_km && by_rail / straight > limits.far_detour)
    };
    let eval_one = |sc: &mut SearchScratch, from: i32| -> Vec<(i32, i32)> {
        run_from(
            from, false, &mut sc.linked, &mut sc.seen, &mut sc.state_km, &mut sc.state_track, &mut sc.heap,
            tracks, all, rail, turns_at, carry_cos,
        );
        let a: &Settlement = settlement_of(state, by_id, from as i64);
        let mut best_ran = false;
        let mut pairs = Vec::new();
        for &to_i in &sc.linked.order {
            let linked_km = sc.linked.km[to_i];
            let to = *tracks.get_index(to_i).unwrap().0;
            if to <= from {
                continue;
            }
            let b = settlement_of(state, by_id, to as i64);
            let straight = haversine_meters(a.lon, a.lat, b.lon, b.lat, r_m) / 1000.0;
            if !over_limit(straight, linked_km) {
                continue;
            }
            if !best_ran {
                run_from(
                    from, true, &mut sc.shortest, &mut sc.seen, &mut sc.state_km, &mut sc.state_track, &mut sc.heap,
                    tracks, all, rail, turns_at, carry_cos,
                );
                best_ran = true;
            }
            let by_rail = sc.shortest.get(to_i).unwrap_or(f64::NAN);
            if over_limit(straight, by_rail) {
                pairs.push((from, to));
            }
        }
        pairs
    };

    #[cfg(feature = "parallel")]
    if froms.len() >= 12 {
        return froms
            .par_iter()
            .map_init(|| SearchScratch::new(rail.len(), tracks.len()), |sc, &from| eval_one(sc, from))
            .collect();
    }

    let mut sc = SearchScratch::new(rail.len(), tracks.len());
    froms.iter().map(|&from| eval_one(&mut sc, from)).collect()
}

/// Sequential early-exit path for `drawn_far_round_pairs_within` (stops immediately on first mismatch).
#[allow(clippy::too_many_arguments)]
pub(super) fn evaluate_far_round_seq_within(
    state: &WorldState,
    by_id: &FxHashMap<i64, usize>,
    tracks: &JsMap<i32, Vec<usize>>,
    all: &[Track],
    rail: &[&Route],
    turns_at: &[bool],
    froms: &[i32],
    limits: &FarRoundLimits,
    carry_cos: f64,
    r_m: f64,
    within: Option<&fmg_js::JsSet<String>>,
    out: &mut fmg_js::JsSet<String>,
) -> bool {
    let over_limit = |straight: f64, by_rail: f64| -> bool {
        (straight < limits.neighbour_km && by_rail / straight > limits.neighbour_detour)
            || (straight < limits.far_km && by_rail / straight > limits.far_detour)
    };
    let mut sc = SearchScratch::new(rail.len(), tracks.len());
    for &from in froms {
        run_from(
            from, false, &mut sc.linked, &mut sc.seen, &mut sc.state_km, &mut sc.state_track, &mut sc.heap,
            tracks, all, rail, turns_at, carry_cos,
        );
        let a: &Settlement = settlement_of(state, by_id, from as i64);
        let mut best_ran = false;
        for &to_i in &sc.linked.order {
            let linked_km = sc.linked.km[to_i];
            let to = *tracks.get_index(to_i).unwrap().0;
            if to <= from {
                continue;
            }
            let b = settlement_of(state, by_id, to as i64);
            let straight = haversine_meters(a.lon, a.lat, b.lon, b.lat, r_m) / 1000.0;
            if !over_limit(straight, linked_km) {
                continue;
            }
            if !best_ran {
                run_from(
                    from, true, &mut sc.shortest, &mut sc.seen, &mut sc.state_km, &mut sc.state_track, &mut sc.heap,
                    tracks, all, rail, turns_at, carry_cos,
                );
                best_ran = true;
            }
            let by_rail = sc.shortest.get(to_i).unwrap_or(f64::NAN);
            if over_limit(straight, by_rail) {
                let key = format!("{from}~{to}");
                if within.is_some_and(|w| !w.contains(&key)) {
                    return false;
                }
                out.insert(key);
            }
        }
    }
    true
}
