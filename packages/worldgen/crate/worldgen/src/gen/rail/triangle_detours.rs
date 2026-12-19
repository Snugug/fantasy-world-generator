//! Journeys a junction without its chord would send far round.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::{Route, Settlement, WorldState};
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

/// A route out of a station: its index, the station at its far end, and its tangent leaving.
struct DLeg {
    r: usize,
    to: u32,
    t: [f64; 2],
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

/// The stations and routes a train may run over.
struct Network<'n> {
    limits: &'n DetourLimits,
    legs: FxHashMap<u32, Vec<DLeg>>,
    len_km: Vec<f64>,
    /// Stations a train may turn back at (interchanges, and stations no train runs through).
    turns_at: FxHashSet<u32>,
    cos_limit: f64,
}

impl Network<'_> {
    /// Whether a train runs straight on from a track leaving along `a` to one leaving along `b`.
    fn through(&self, a: [f64; 2], b: [f64; 2]) -> bool {
        dot(a, b) <= self.cos_limit
    }

    /// The least km by rail from station `from` to each station a train reaches without reversing
    /// (with `turns`, also reversing where it may turn back).
    fn run(&self, from: u32, turns: bool) -> FxHashMap<u32, f64> {
        let mut best: FxHashMap<u32, f64> = FxHashMap::default();
        // Per route, per station, the least km it was pushed at.
        let mut seen: FxHashMap<(usize, u32), f64> = FxHashMap::default();
        let mut heap: Vec<(f64, u32, usize)> = Vec::new();
        let push = |seen: &mut FxHashMap<(usize, u32), f64>, heap: &mut Vec<(f64, u32, usize)>, km: f64, at: u32, via: usize| {
            if !(*seen.get(&(via, at)).unwrap_or(&f64::INFINITY) <= km) {
                seen.insert((via, at), km);
                heap.push((km, at, via));
            }
        };
        for lg in self.legs.get(&from).into_iter().flatten() {
            push(&mut seen, &mut heap, self.len_km[lg.r], lg.to, lg.r);
        }
        while !heap.is_empty() {
            let k = (1..heap.len()).fold(0, |k, i| if heap[i].0 < heap[k].0 { i } else { k });
            let (km, at, via) = heap.remove(k);
            if *seen.get(&(via, at)).unwrap_or(&f64::INFINITY) < km {
                continue;
            }
            if km < *best.get(&at).unwrap_or(&f64::INFINITY) {
                best.insert(at, km);
            }
            if km > self.limits.far_km * self.limits.far_detour * 4.0 {
                continue;
            }
            let Some(list) = self.legs.get(&at) else { continue };
            let in_t = list.iter().find(|lg| lg.r == via).expect("arrived by a route of the station").t;
            let free = turns && self.turns_at.contains(&at);
            for lg in list {
                if lg.r != via && (free || self.through(in_t, lg.t)) {
                    push(&mut seen, &mut heap, km + self.len_km[lg.r], lg.to, lg.r);
                }
            }
        }
        best
    }
}

/// The network of `routes`, with the stations a train may turn back at.
fn network<'n>(by_id: &FxHashMap<u32, &Settlement>, r_km: f64, routes: &[&Route], is_interchange: impl Fn(u32) -> bool, limits: &'n DetourLimits) -> Network<'n> {
    let mut len_km: Vec<f64> = vec![0.0; routes.len()];
    let mut legs: FxHashMap<u32, Vec<DLeg>> = FxHashMap::default();
    for (ri, r) in routes.iter().enumerate() {
        if r.from_settlement_id == r.to_settlement_id {
            continue;
        }
        len_km[ri] = route_km(r, r_km);
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        for (st, to) in [(from, to), (to, from)] {
            legs.entry(st).or_default().push(DLeg { r: ri, to, t: tangent(r, by_id[&st]) });
        }
    }
    let cos_limit = f64::cos(((180.0 - limits.through_deg) * PI) / 180.0);
    let mut net = Network { limits, legs, len_km, turns_at: FxHashSet::default(), cos_limit };
    let through_any = |list: &[DLeg]| (0..list.len()).any(|i| (i + 1..list.len()).any(|j| net.through(list[i].t, list[j].t)));
    let turns_at: FxHashSet<u32> = net.legs.iter().filter(|(&id, list)| is_interchange(id) || (list.len() >= 2 && !through_any(list))).map(|(&id, _)| id).collect();
    net.turns_at = turns_at;
    net
}

/// Pairs of stations (lower id first) a train links without reversing that lie further apart by
/// rail than the detour rules allow.
pub fn detour_breaches(state: &WorldState, routes: &[&Route], is_interchange: impl Fn(u32) -> bool, l: &DetourLimits) -> FxHashSet<(u32, u32)> {
    let by_id: FxHashMap<u32, &Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
    let r_km = state.meta.planet_radius_meters / 1000.0;
    let net = network(&by_id, r_km, routes, is_interchange, l);
    let mut out: FxHashSet<(u32, u32)> = FxHashSet::default();
    let mut ids: Vec<u32> = net.legs.keys().copied().collect();
    ids.sort_unstable();
    for &from in &ids {
        let a = by_id[&from];
        let near: Vec<u32> = ids.iter().copied().filter(|&to| to > from && haversine_km(a, by_id[&to], r_km) < l.far_km).collect();
        if near.is_empty() {
            continue;
        }
        let linked = net.run(from, false);
        let best = net.run(from, true);
        for &to in &near {
            let Some(&lk) = linked.get(&to) else { continue };
            let d = haversine_km(a, by_id[&to], r_km);
            let m = f64::min(*best.get(&to).unwrap_or(&f64::INFINITY), lk);
            if (d < l.neighbour_km && m > l.neighbour_detour * d) || m > l.far_detour * d {
                out.insert((from, to));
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
