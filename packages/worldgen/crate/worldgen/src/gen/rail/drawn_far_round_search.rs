//! The search of [`super::drawn_far_round`]: from each station, the runs a train makes without
//! reversing, and the pairs of stations far round by them (per station in parallel when it can).

#[cfg(feature = "parallel")]
use rayon::prelude::*;
use rustc_hash::FxHashMap;

use super::drawn_readings::{settlement_of, FarRoundLimits, Track};
use crate::core::geo::haversine_meters;
use crate::core::{Route, WorldState};
use crate::gen::min_heap::MinHeap;
use crate::math::dot;
use fmg_js::collections::{js_set, JsSet};
use fmg_js::JsMap;

/// The km to each station (by index) one run reached, and the order it reached them in.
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
        (self.stamp[i] == self.gen).then(|| self.km[i])
    }
}

/// The working state of one run: best km per (route, direction) slot, and the states in the heap.
struct Work {
    seen: Vec<f64>,
    state_km: Vec<f64>,
    state_track: Vec<usize>,
    heap: MinHeap,
}

impl Work {
    /// A state: arrived over track `ti` at `k` km, unless already reached as near.
    fn reach(&mut self, all: &[Track], ti: usize, k: f64) {
        let slot = all[ti].slot;
        if self.seen[slot] <= k {
            return;
        }
        self.seen[slot] = k;
        self.state_km.push(k);
        self.state_track.push(ti);
        self.heap.push((self.state_km.len() - 1) as u32, k);
    }
}

/// One worker's buffers: the run linking without turning, and the shortest run turning where trains turn.
pub(super) struct Scratch {
    work: Work,
    linked: Reached,
    shortest: Reached,
}

impl Scratch {
    fn new(rail_len: usize, track_len: usize) -> Self {
        let work = Work { seen: vec![0.0; rail_len * 2], state_km: Vec::new(), state_track: Vec::new(), heap: MinHeap::new() };
        Scratch { work, linked: Reached::new(track_len), shortest: Reached::new(track_len) }
    }
}

/// The drawn network as tracks out of each station, and what the search reads of the world.
pub(super) struct FarRoundSearch<'s> {
    pub state: &'s WorldState,
    pub by_id: &'s FxHashMap<i64, usize>,
    pub tracks: &'s JsMap<i32, Vec<usize>>,
    pub all: &'s [Track],
    pub rail: &'s [&'s Route],
    /// Whether trains may turn at each station (by its index in `tracks`).
    pub turns_at: &'s [bool],
    pub limits: &'s FarRoundLimits,
    pub carry_cos: f64,
    pub r_m: f64,
}

impl FarRoundSearch<'_> {
    /// Km from `from` to each station by rail without reversing, turning (with `turns`) where trains turn.
    fn run_from(&self, from: i32, turns: bool, best: &mut Reached, work: &mut Work) {
        best.gen += 1;
        best.order.clear();
        work.seen.fill(f64::INFINITY);
        work.state_km.clear();
        work.state_track.clear();
        work.heap.clear();
        for &ti in self.tracks.get(&from).into_iter().flatten() {
            work.reach(self.all, ti, self.all[ti].km);
        }
        while let Some((id, _)) = work.heap.pop() {
            let k = work.state_km[id as usize];
            let arrived = &self.all[work.state_track[id as usize]];
            if work.seen[arrived.slot] < k {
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
            let via = self.rail[arrived.route];
            let turn = turns && self.turns_at[at_i];
            for &ti in &self.tracks[at_i] {
                let t = &self.all[ti];
                if !std::ptr::eq(self.rail[t.route], via) && (turn || !(-dot(arrived.in_tangent, t.tangent) < self.carry_cos)) {
                    work.reach(self.all, ti, k + t.km);
                }
            }
        }
    }

    fn over_limit(&self, straight: f64, by_rail: f64) -> bool {
        let l = self.limits;
        (straight < l.neighbour_km && by_rail / straight > l.neighbour_detour) || (straight < l.far_km && by_rail / straight > l.far_detour)
    }

    /// Gives `on_pair` each station after `from` that is far round from it (stopping, false, when it says so).
    fn pairs_from(&self, sc: &mut Scratch, from: i32, mut on_pair: impl FnMut(i32, i32) -> bool) -> bool {
        self.run_from(from, false, &mut sc.linked, &mut sc.work);
        let a = settlement_of(self.state, self.by_id, from as i64);
        let mut best_ran = false;
        for &to_i in &sc.linked.order {
            let to = *self.tracks.get_index(to_i).unwrap().0;
            if to <= from {
                continue;
            }
            let b = settlement_of(self.state, self.by_id, to as i64);
            let straight = haversine_meters(a.lon, a.lat, b.lon, b.lat, self.r_m) / 1000.0;
            if !self.over_limit(straight, sc.linked.km[to_i]) {
                continue;
            }
            if !best_ran {
                self.run_from(from, true, &mut sc.shortest, &mut sc.work);
                best_ran = true;
            }
            if self.over_limit(straight, sc.shortest.get(to_i).unwrap_or(f64::NAN)) && !on_pair(from, to) {
                return false;
            }
        }
        true
    }

    /// The pairs far round from each of `froms`, keyed `a~b`.
    pub fn all_pairs(&self, froms: &[i32]) -> JsSet<String> {
        let new_scratch = || Scratch::new(self.rail.len(), self.tracks.len());
        let station_pairs = |sc: &mut Scratch, from: i32| -> Vec<(i32, i32)> {
            let mut pairs = Vec::new();
            self.pairs_from(sc, from, |a, b| {
                pairs.push((a, b));
                true
            });
            pairs
        };
        #[cfg(feature = "parallel")]
        let per_station: Vec<Vec<(i32, i32)>> = if froms.len() >= 12 {
            froms.par_iter().map_init(new_scratch, |sc, &from| station_pairs(sc, from)).collect()
        } else {
            let mut sc = new_scratch();
            froms.iter().map(|&from| station_pairs(&mut sc, from)).collect()
        };
        #[cfg(not(feature = "parallel"))]
        let per_station: Vec<Vec<(i32, i32)>> = {
            let mut sc = new_scratch();
            froms.iter().map(|&from| station_pairs(&mut sc, from)).collect()
        };
        per_station.into_iter().flatten().map(|(from, to)| format!("{from}~{to}")).collect()
    }

    /// [`Self::all_pairs`] when every pair is in `within`; None as soon as one is not.
    pub fn pairs_within(&self, froms: &[i32], within: &JsSet<String>) -> Option<JsSet<String>> {
        let mut sc = Scratch::new(self.rail.len(), self.tracks.len());
        let mut out: JsSet<String> = js_set();
        for &from in froms {
            let all_within = self.pairs_from(&mut sc, from, |a, b| {
                let key = format!("{a}~{b}");
                if !within.contains(&key) {
                    return false;
                }
                out.insert(key);
                true
            });
            if !all_within {
                return None;
            }
        }
        Some(out)
    }
}
