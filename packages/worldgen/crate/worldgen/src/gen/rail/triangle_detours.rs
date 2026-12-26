//! Journeys a junction without its chord would send far round.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use super::by_coords::ByCoords;
use crate::core::{Route, Settlement, WorldState};
use crate::gen::min_heap::MinHeap;
use crate::math::dot;

/// How far round a journey between two stations may go by rail.
#[derive(Clone, Copy, Debug)]
pub struct DetourLimits {
    pub neighbour_km: f64,
    pub neighbour_detour: f64,
    pub far_km: f64,
    pub far_detour: f64,
    /// A train runs straight on through a station when the drawn tracks turn at most this far.
    pub through_deg: f64,
}

/// A route out of a station: its index, compact destination index, arrival slot (`2*r + dir`),
/// tangent leaving, and tangent arriving at `to`.
struct DLeg {
    r: usize,
    to: usize,
    slot: usize,
    t: [f64; 2],
    in_t: [f64; 2],
}

/// The unit tangent of route `r` where it leaves station `s` (by its first point apart from the
/// station's end), or [0, 0].
fn tangent(r: &Route, s: &Settlement) -> [f64; 2] {
    let c = &r.coordinates;
    let cf = |i: usize| c[i] as f64;
    let n = c.len() / 2;
    let fwd = f64::powf(cf(0) - s.lon, 2.0) + f64::powf(cf(1) - s.lat, 2.0) <= f64::powf(cf(2 * n - 2) - s.lon, 2.0) + f64::powf(cf(2 * n - 1) - s.lat, 2.0);
    let cos = f64::cos((s.lat * PI) / 180.0);
    let i0 = if fwd { 0 } else { n - 1 };
    for k in 1..n {
        let i = if fwd { k } else { n - 1 - k };
        let dx = (cf(2 * i) - cf(2 * i0)) * cos;
        let dy = cf(2 * i + 1) - cf(2 * i0 + 1);
        let len = crate::math::len2(dx, dy);
        if len > 1e-9 {
            return [dx / len, dy / len];
        }
    }
    [0.0, 0.0]
}

/// What the detour check works out of stations and drawn routes that no plan of a world changes.
#[derive(Debug, Default)]
pub struct DetourKept {
    /// Km between stations `.0 < .1` as the crow flies.
    pair_km: FxHashMap<(u32, u32), f64>,
    /// Each route's drawn km, by its coordinates.
    route_km: ByCoords<Option<f64>>,
}

/// The drawn length of a route, km.
fn route_km(r: &Route, r_km: f64) -> f64 {
    let c = &r.coordinates;
    let mut m = 0.0;
    for k in (0..c.len().saturating_sub(3)).step_by(2) {
        let cos = f64::cos((c[k + 1] as f64 * PI) / 180.0);
        m += crate::math::len2((c[k + 2] as f64 - c[k] as f64) * cos, c[k + 3] as f64 - c[k + 1] as f64) * (PI / 180.0) * r_km;
    }
    m
}

/// Reusable scratch buffers for zero-allocation shortest-path runs over `Network`.
struct DetourScratch {
    seen: Vec<f64>,
    seen_stamp: Vec<u32>,
    seen_gen: u32,
    state_km: Vec<f64>,
    state_at: Vec<usize>,
    state_via: Vec<usize>,
    state_slot: Vec<usize>,
    state_in_t: Vec<[f64; 2]>,
    heap: MinHeap,
}

impl DetourScratch {
    fn new(slots: usize) -> Self {
        Self {
            seen: vec![0.0; slots],
            seen_stamp: vec![0; slots],
            seen_gen: 0,
            state_km: Vec::new(),
            state_at: Vec::new(),
            state_via: Vec::new(),
            state_slot: Vec::new(),
            state_in_t: Vec::new(),
            heap: MinHeap::new(),
        }
    }

    fn reset(&mut self) {
        self.seen_gen = self.seen_gen.wrapping_add(1);
        if self.seen_gen == 0 {
            self.seen_stamp.fill(0);
            self.seen_gen = 1;
        }
        self.state_km.clear();
        self.state_at.clear();
        self.state_via.clear();
        self.state_slot.clear();
        self.state_in_t.clear();
        self.heap.clear();
    }

    fn push(&mut self, km: f64, at: usize, via: usize, slot: usize, in_t: [f64; 2]) {
        if self.seen_stamp[slot] == self.seen_gen && self.seen[slot] <= km {
            return;
        }
        self.seen_stamp[slot] = self.seen_gen;
        self.seen[slot] = km;
        let idx = self.state_km.len() as u32;
        self.state_km.push(km);
        self.state_at.push(at);
        self.state_via.push(via);
        self.state_slot.push(slot);
        self.state_in_t.push(in_t);
        self.heap.push(idx, km);
    }
}

/// The stations and routes a train may run over (stations indexed `0..ids.len()`).
struct Network<'n> {
    limits: &'n DetourLimits,
    ids: Vec<u32>,
    legs: Vec<Vec<DLeg>>,
    len_km: Vec<f64>,
    /// Stations a train may turn back at (interchanges, and stations no train runs through).
    turns_at: Vec<bool>,
    cos_limit: f64,
}

impl Network<'_> {
    /// Whether a train runs straight on from a track leaving along `a` to one leaving along `b`.
    #[inline]
    fn through(&self, a: [f64; 2], b: [f64; 2]) -> bool {
        dot(a, b) <= self.cos_limit
    }

    /// The least km by rail from station `from` (compact index) to each station a train reaches
    /// without reversing (with `turns`, also reversing where it may turn back), written into `best`.
    fn run(&self, from: usize, turns: bool, sc: &mut DetourScratch, best: &mut [f64]) {
        best.fill(f64::INFINITY);
        sc.reset();
        for lg in &self.legs[from] {
            sc.push(self.len_km[lg.r], lg.to, lg.r, lg.slot, lg.in_t);
        }
        let max_km = self.limits.far_km * self.limits.far_detour * 4.0;
        while let Some((id, _)) = sc.heap.pop() {
            let idx = id as usize;
            let km = sc.state_km[idx];
            let slot = sc.state_slot[idx];
            if sc.seen[slot] < km {
                continue;
            }
            let at = sc.state_at[idx];
            if km < best[at] {
                best[at] = km;
            }
            if km > max_km {
                continue;
            }
            let via = sc.state_via[idx];
            let in_t = sc.state_in_t[idx];
            let free = turns && self.turns_at[at];
            for lg in &self.legs[at] {
                if lg.r != via && (free || self.through(in_t, lg.t)) {
                    sc.push(km + self.len_km[lg.r], lg.to, lg.r, lg.slot, lg.in_t);
                }
            }
        }
    }
}

/// The network of `routes`, with the stations a train may turn back at.
fn network<'n>(
    by_id: &FxHashMap<u32, &Settlement>,
    r_km: f64,
    routes: &[&Route],
    is_interchange: impl Fn(u32) -> bool,
    limits: &'n DetourLimits,
    route_km_kept: &mut ByCoords<Option<f64>>,
) -> Network<'n> {
    let mut ids: Vec<u32> = routes
        .iter()
        .filter(|r| r.from_settlement_id != r.to_settlement_id)
        .flat_map(|r| [r.from_settlement_id as u32, r.to_settlement_id as u32])
        .collect();
    ids.sort_unstable();
    ids.dedup();
    let idx_of = |id: u32| ids.binary_search(&id).expect("station id present");
    let mut len_km: Vec<f64> = vec![0.0; routes.len()];
    let mut legs: Vec<Vec<DLeg>> = (0..ids.len()).map(|_| Vec::new()).collect();
    for (ri, r) in routes.iter().enumerate() {
        if r.from_settlement_id == r.to_settlement_id {
            continue;
        }
        len_km[ri] = *route_km_kept.of(&r.coordinates).get_or_insert_with(|| route_km(r, r_km));
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        let (fi, ti) = (idx_of(from), idx_of(to));
        let t_from = tangent(r, by_id[&from]);
        let t_to = tangent(r, by_id[&to]);
        legs[fi].push(DLeg { r: ri, to: ti, slot: ri * 2, t: t_from, in_t: t_to });
        legs[ti].push(DLeg { r: ri, to: fi, slot: ri * 2 + 1, t: t_to, in_t: t_from });
    }
    let cos_limit = f64::cos(((180.0 - limits.through_deg) * PI) / 180.0);
    let through_any = |list: &[DLeg]| (0..list.len()).any(|i| (i + 1..list.len()).any(|j| dot(list[i].t, list[j].t) <= cos_limit));
    let turns_at: Vec<bool> = ids
        .iter()
        .enumerate()
        .map(|(i, &id)| is_interchange(id) || (legs[i].len() >= 2 && !through_any(&legs[i])))
        .collect();
    Network { limits, ids, legs, len_km, turns_at, cos_limit }
}

/// Pairs of stations (lower id first) a train links without reversing that lie further apart by
/// rail than the detour rules allow.
pub fn detour_breaches(
    state: &WorldState,
    by_id: &FxHashMap<u32, &Settlement>,
    routes: &[&Route],
    is_interchange: impl Fn(u32) -> bool,
    l: &DetourLimits,
    kept: &mut DetourKept,
) -> FxHashSet<(u32, u32)> {
    let r_km = state.meta.planet_radius_meters / 1000.0;
    let net = network(by_id, r_km, routes, is_interchange, l, &mut kept.route_km);
    let n = net.ids.len();
    let mut out: FxHashSet<(u32, u32)> = FxHashSet::default();
    let mut sc = DetourScratch::new(routes.len() * 2);
    let mut linked = vec![f64::INFINITY; n];
    let mut best = vec![f64::INFINITY; n];
    let mut near: Vec<(usize, f64)> = Vec::new();
    for from_i in 0..n {
        let from = net.ids[from_i];
        let a = by_id[&from];
        near.clear();
        for (to_i, &to) in net.ids.iter().enumerate().skip(from_i + 1) {
            let d = *kept.pair_km.entry((from, to)).or_insert_with(|| haversine_km(a, by_id[&to], r_km));
            if d < l.far_km {
                near.push((to_i, d));
            }
        }
        if near.is_empty() {
            continue;
        }
        net.run(from_i, false, &mut sc, &mut linked);
        let mut ran_best = false;
        for &(to_i, d) in &near {
            let lk = linked[to_i];
            if !lk.is_finite() {
                continue;
            }
            if !((d < l.neighbour_km && lk > l.neighbour_detour * d) || lk > l.far_detour * d) {
                continue;
            }
            if !ran_best {
                net.run(from_i, true, &mut sc, &mut best);
                ran_best = true;
            }
            let m = f64::min(best[to_i], lk);
            if (d < l.neighbour_km && m > l.neighbour_detour * d) || m > l.far_detour * d {
                out.insert((from, net.ids[to_i]));
            }
        }
    }
    out
}

fn haversine_km(a: &Settlement, b: &Settlement, r: f64) -> f64 {
    let to_rad = PI / 180.0;
    let d_lat = (b.lat - a.lat) * to_rad;
    let d_lon = (b.lon - a.lon) * to_rad;
    let h = f64::powf(f64::sin(d_lat / 2.0), 2.0) + f64::cos(a.lat * to_rad) * f64::cos(b.lat * to_rad) * f64::powf(f64::sin(d_lon / 2.0), 2.0);
    2.0 * r * f64::asin(f64::min(1.0, h.sqrt()))
}
