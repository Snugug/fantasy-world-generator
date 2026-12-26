//! The search of [`super::drawn_far_round`]: from each station, the runs a train makes without
//! reversing, and the pairs of stations far round by them (per station in parallel when it can).

use std::cmp::Ordering;
use rayon::prelude::*;
use super::drawn_readings::{DrawnFault, DrawnFaults, FarRoundLimits, Track};
use crate::core::geo::{haversine_lat_lower_bound_meters, haversine_meters};
use crate::core::Route;
use crate::gen::min_heap::MinHeap;
use crate::math::dot;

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
    /// The stations, ascending ids.
    pub stations: &'s [i32],
    /// Precomputed station coordinates (indexed by station index `0..stations.len()`).
    pub station_lon: &'s [f64],
    pub station_lat: &'s [f64],
    /// Whether station `from` has any station `to_i > from` within straight-line fault range.
    pub has_near_after: &'s [bool],
    /// CSR offsets into `track_flat` for each station index `0..stations.len()`.
    pub track_offsets: &'s [u32],
    pub track_flat: &'s [usize],
    pub all: &'s [Track],
    pub rail: &'s [&'s Route],
    /// Whether trains may turn at each station (by its index in `stations`).
    pub turns_at: &'s [bool],
    pub limits: &'s FarRoundLimits,
    pub carry_cos: f64,
    pub r_m: f64,
}

impl FarRoundSearch<'_> {
    #[inline]
    fn tracks_of(&self, i: usize) -> &[usize] {
        &self.track_flat[self.track_offsets[i] as usize..self.track_offsets[i + 1] as usize]
    }

    /// Km from station `from` (an index) to each station by rail without reversing, turning (with
    /// `turns`) where trains turn. When `max_km` is finite, stops popping once distance exceeds it.
    fn run_from(&self, from: usize, turns: bool, max_km: f64, best: &mut Reached, work: &mut Work) {
        best.gen += 1;
        best.order.clear();
        work.seen.fill(f64::INFINITY);
        work.state_km.clear();
        work.state_track.clear();
        work.heap.clear();
        for &ti in self.tracks_of(from) {
            work.reach(self.all, ti, self.all[ti].km);
        }
        while let Some((id, _)) = work.heap.pop() {
            let k = work.state_km[id as usize];
            if k > max_km {
                break;
            }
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
            for &ti in self.tracks_of(at_i) {
                let t = &self.all[ti];
                if !std::ptr::eq(self.rail[t.route], via) && (turn || (-dot(arrived.in_tangent, t.tangent)).partial_cmp(&self.carry_cos) != Some(Ordering::Less)) {
                    work.reach(self.all, ti, k + t.km);
                }
            }
        }
    }

    fn over_limit(&self, straight: f64, by_rail: f64) -> bool {
        let l = self.limits;
        (straight < l.neighbour_km && by_rail / straight > l.neighbour_detour) || (straight < l.far_km && by_rail / straight > l.far_detour)
    }

    /// Gives `on_pair` each station after `from` (an index) that is far round from it (stopping,
    /// false, when it says so).
    fn pairs_from(&self, sc: &mut Scratch, from: usize, mut on_pair: impl FnMut(DrawnFault) -> bool) -> bool {
        if !self.has_near_after[from] {
            return true;
        }
        self.run_from(from, false, f64::INFINITY, &mut sc.linked, &mut sc.work);
        let (a_lon, a_lat) = (self.station_lon[from], self.station_lat[from]);
        let max_straight_m = self.limits.neighbour_km.max(self.limits.far_km) * 1000.0;
        let max_short_km =
            (self.limits.neighbour_km * self.limits.neighbour_detour).max(self.limits.far_km * self.limits.far_detour);
        let mut best_ran = false;
        for &to_i in &sc.linked.order {
            if to_i <= from {
                continue;
            }
            let (b_lon, b_lat) = (self.station_lon[to_i], self.station_lat[to_i]);
            if haversine_lat_lower_bound_meters(a_lon, a_lat, b_lon, b_lat, self.r_m) >= max_straight_m {
                continue;
            }
            let straight = haversine_meters(a_lon, a_lat, b_lon, b_lat, self.r_m) / 1000.0;
            if !self.over_limit(straight, sc.linked.km[to_i]) {
                continue;
            }
            if !best_ran {
                self.run_from(from, true, max_short_km, &mut sc.shortest, &mut sc.work);
                best_ran = true;
            }
            let pair = DrawnFault::FarRound(self.stations[from] as u32, self.stations[to_i] as u32);
            let short_km = sc.shortest.get(to_i).unwrap_or(f64::INFINITY);
            if self.over_limit(straight, short_km) && !on_pair(pair) {
                return false;
            }
        }
        true
    }

    /// The pairs far round from each station.
    pub fn all_pairs(&self) -> DrawnFaults {
        let n = self.stations.len();
        let new_scratch = || Scratch::new(self.rail.len(), n);
        let station_pairs = |sc: &mut Scratch, from: usize| -> Vec<DrawnFault> {
            let mut pairs = Vec::new();
            self.pairs_from(sc, from, |pair| {
                pairs.push(pair);
                true
            });
            pairs
        };
        let per_station: Vec<Vec<DrawnFault>> = if n >= 12 {
            // A few runs of stations per thread, each with one scratch (not one per split).
            let run = n.div_ceil(rayon::current_num_threads() * 4).max(1);
            (0..n).into_par_iter().with_min_len(run).map_init(new_scratch, station_pairs).collect()
        } else {
            let mut sc = new_scratch();
            (0..n).map(|from| station_pairs(&mut sc, from)).collect()
        };
        per_station.into_iter().flatten().collect()
    }

    /// [`Self::all_pairs`] when every pair is in `within`; None as soon as one is not.
    pub fn pairs_within(&self, within: &DrawnFaults) -> Option<DrawnFaults> {
        let mut sc = Scratch::new(self.rail.len(), self.stations.len());
        let mut out = DrawnFaults::new();
        for from in 0..self.stations.len() {
            let all_within = self.pairs_from(&mut sc, from, |pair| {
                if !within.contains(&pair) {
                    return false;
                }
                out.insert(pair);
                true
            });
            if !all_within {
                return None;
            }
        }
        Some(out)
    }

    /// Subset of `only` that are still far-round faults in this network (runs Dijkstra only from
    /// the distinct `a` stations appearing in `DrawnFault::FarRound(a, _)` of `only`).
    pub fn remaining_of(&self, only: &DrawnFaults) -> DrawnFaults {
        let mut from_ids: Vec<i32> = only
            .iter()
            .filter_map(|&f| match f {
                DrawnFault::FarRound(a, _) => Some(a as i32),
                _ => None,
            })
            .collect();
        from_ids.sort_unstable();
        from_ids.dedup();
        let mut sc = Scratch::new(self.rail.len(), self.stations.len());
        let mut out = DrawnFaults::new();
        for id in from_ids {
            let Ok(from) = self.stations.binary_search(&id) else { continue };
            self.pairs_from(&mut sc, from, |pair| {
                if only.contains(&pair) {
                    out.insert(pair);
                }
                true
            });
        }
        out
    }
}
