//! Port of packages/generator/src/rail/drawn-far-round.ts.
//!
//! Stations near each other and far round by the drawn track, and line ends that stop short.

use super::drawn_readings::{
    coordinate_meters, keep_settlements_by_id, settlement_of, settlements_by_id, tangent_at, tangent_of_coords, CoordsKey,
    CoordsRef, DrawnReadings, FarRoundLimits, IdSet, Track,
};
use crate::core::{AdministrativeTier, Route, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::det_math::det_cos;
use crate::gen::min_heap::MinHeap;
use fmg_js::collections::{js_map, js_set, JsSet};
use fmg_js::JsMap;
use rustc_hash::FxHashMap;
use std::f64::consts::PI;

/// Pairs of stations a train links without reversing on the drawn track that are further apart by
/// rail than the near (under neighbourKm, neighbourDetour times) or far (under farKm, farDetour times)
/// limits, the shortest run changing at central stations or turning at end stations (owner ruling
/// 2026-11-19), keyed `a~b` with a < b. The reading the rail tests make (rail-geometry.ts
/// throughRunningDetours), so the planner can check its drawn network the same way.
pub fn drawn_far_round_pairs(
    state: &WorldState,
    rail: &[&Route],
    ports: &impl IdSet,
    limits: &FarRoundLimits,
    kept: Option<&mut DrawnReadings>,
) -> JsSet<String> {
    far_round_pairs(state, rail, ports, limits, kept, None).expect("no bound given")
}

/// [`drawn_far_round_pairs`] for a caller that only wants the pairs when every one of them is in
/// `within`: None as soon as a pair outside it is found (the readings kept so far stay kept; they
/// are a pure cache).
pub fn drawn_far_round_pairs_within(
    state: &WorldState,
    rail: &[&Route],
    ports: &impl IdSet,
    limits: &FarRoundLimits,
    kept: Option<&mut DrawnReadings>,
    within: &JsSet<String>,
) -> Option<JsSet<String>> {
    far_round_pairs(state, rail, ports, limits, kept, Some(within))
}

fn far_round_pairs(
    state: &WorldState,
    rail: &[&Route],
    ports: &impl IdSet,
    limits: &FarRoundLimits,
    mut kept: Option<&mut DrawnReadings>,
    within: Option<&JsSet<String>>,
) -> Option<JsSet<String>> {
    let r_m = state.meta.planet_radius_meters;
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let mut tracks: JsMap<i32, Vec<usize>> = js_map();
    let mut all: Vec<Track> = Vec::with_capacity(rail.len() * 2);
    let tangent_of = |kept: &mut Option<&mut DrawnReadings>, route: &Route, id: i32| -> [f64; 2] {
        // (At a route from a station back to itself the tangent read is the from end's, as `tangentAt` reads it.)
        let Some(k) = kept.as_deref_mut() else { return tangent_at(route, id) };
        let c: &[f32] = &route.coordinates;
        let both = match k.tangents.get(&CoordsRef(c)) {
            Some(b) => *b,
            None => {
                // Read as from each end, whatever the route's stations: the from end's, then the to end's.
                let as_from = tangent_of_coords(c, true);
                let as_to = tangent_of_coords(c, false);
                let both = [as_from, as_to];
                k.tangents.insert(CoordsKey::of(c), both);
                both
            }
        };
        if route.from_settlement_id == id {
            both[0]
        } else {
            both[1]
        }
    };
    // Length as drawn (a route's lengthMeters is set once the network is built).
    let route_km = |kept: &mut Option<&mut DrawnReadings>, r: &Route| -> f64 {
        if let Some(lm) = r.length_meters {
            return lm / 1000.0;
        }
        let c: &[f32] = &r.coordinates;
        if let Some(k) = kept.as_deref() {
            if let Some(&v) = k.km_by_piece.get(&CoordsRef(c)) {
                return v;
            }
        }
        let mut v = 0.0;
        let mut i = 2;
        while i < c.len() {
            v += haversine_meters(c[i - 2] as f64, c[i - 1] as f64, c[i] as f64, c[i + 1] as f64, r_m) / 1000.0;
            i += 2;
        }
        if let Some(k) = kept.as_deref_mut() {
            k.km_by_piece.insert(CoordsKey::of(c), v);
        }
        v
    };
    for (ri, route) in rail.iter().enumerate() {
        let route: &Route = route;
        let km = route_km(&mut kept, route);
        let from_id = route.from_settlement_id;
        let to_id = route.to_settlement_id;
        let t_from = tangent_of(&mut kept, route, from_id);
        let t_to = if from_id == to_id { t_from } else { tangent_of(&mut kept, route, to_id) };
        let fwd = Track { route: ri, tangent: t_from, to: to_id, km, slot: ri * 2, next: usize::MAX, in_tangent: t_to };
        let rev = Track {
            route: ri,
            tangent: t_to,
            to: from_id,
            km,
            slot: if from_id == to_id { ri * 2 } else { ri * 2 + 1 },
            next: usize::MAX,
            in_tangent: t_from,
        };
        all.push(fwd);
        tracks.entry(from_id).or_default().push(all.len() - 1);
        all.push(rev);
        tracks.entry(to_id).or_default().push(all.len() - 1);
    }
    // Straight on within throughDeg: the tangents out of the station are within that of opposite.
    let carry_cos = det_cos((limits.through_deg * PI) / 180.0);
    let carries = |a: [f64; 2], b: [f64; 2]| -> bool { -(a[0] * b[0] + a[1] * b[1]) >= carry_cos };
    // `turnsAt`, by the station's index in `tracks`.
    let mut turns_at: Vec<bool> = vec![false; tracks.len()];
    for mi in 0..tracks.len() {
        let (&id, list) = tracks.get_index(mi).unwrap();
        for &ti in list {
            all[ti].next = tracks.get_index_of(&all[ti].to).unwrap();
        }
        let s = settlement_of(state, &by_id, id as i64);
        let central = s.administrative_tier == AdministrativeTier::Capital
            || (s.population >= limits.major_population
                && (s.administrative_tier == AdministrativeTier::Provincial || ports.has(id as i64)));
        let mut through = false;
        let mut i = 0;
        while i < list.len() && !through {
            for j in i + 1..list.len() {
                if carries(all[list[i]].tangent, all[list[j]].tangent) {
                    through = true;
                }
            }
            i += 1;
        }
        if central || (list.len() >= 2 && !through) {
            turns_at[mi] = true;
        }
    }
    let mut seen = vec![0.0f64; rail.len() * 2];
    let mut state_km: Vec<f64> = Vec::new();
    let mut state_track: Vec<usize> = Vec::new();
    let mut heap = MinHeap::new();
    let no_tracks: Vec<usize> = Vec::new();
    // `run(from, turns)`'s map from station to km, by the station's index in `tracks`: `order` holds
    // the stations in the map's insertion order, `km[i]` the value, `stamp[i] == gen` membership.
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
            if self.stamp[i] == self.gen {
                Some(self.km[i])
            } else {
                None
            }
        }
    }
    let mut run = |from: i32, turns: bool, best: &mut Reached| {
        best.gen += 1;
        best.order.clear();
        seen.fill(f64::INFINITY);
        state_km.clear();
        state_track.clear();
        heap.clear();
        for &ti in tracks.get(&from).unwrap_or(&no_tracks) {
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
            let in_tangent = arrived.in_tangent;
            let turn = turns && turns_at[at_i];
            let list = &tracks[arrived.next];
            for &ti in list {
                let t = &all[ti];
                if std::ptr::eq(rail[t.route], via) || (!turn && !carries(in_tangent, t.tangent)) {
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
    };
    let straight_between = |kept: &mut Option<&mut DrawnReadings>, from: i32, to: i32, a: (f64, f64), b: (f64, f64)| -> f64 {
        if let Some(k) = kept.as_deref_mut() {
            if from >= 0 && to < 0x4000000 {
                let key = from as i64 * 0x4000000 + to as i64;
                if let Some(&straight) = k.straight_km.get(&key) {
                    return straight;
                }
                let straight = haversine_meters(a.0, a.1, b.0, b.1, r_m) / 1000.0;
                k.straight_km.insert(key, straight);
                return straight;
            }
        }
        haversine_meters(a.0, a.1, b.0, b.1, r_m) / 1000.0
    };
    let over_limit = |straight: f64, by_rail: f64| -> bool {
        (straight < limits.neighbour_km && by_rail / straight > limits.neighbour_detour)
            || (straight < limits.far_km && by_rail / straight > limits.far_detour)
    };
    let mut out: JsSet<String> = js_set();
    let mut froms: Vec<i32> = tracks.keys().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut froms, |a, b| a as f64 - b as f64);
    let mut linked = Reached::new(tracks.len());
    let mut shortest = Reached::new(tracks.len());
    for from in froms {
        run(from, false, &mut linked);
        let a = settlement_of(state, &by_id, from as i64);
        // `run(from, true)` never exceeds `linked`: run it only if some station in `linked` exceeds a limit.
        let mut best_ran = false;
        for oi in 0..linked.order.len() {
            let to_i = linked.order[oi];
            let linked_km = linked.km[to_i];
            let to = *tracks.get_index(to_i).unwrap().0;
            if to <= from {
                continue;
            }
            let b = settlement_of(state, &by_id, to as i64);
            let straight = straight_between(&mut kept, from, to, (a.lon, a.lat), (b.lon, b.lat));
            if !over_limit(straight, linked_km) {
                continue;
            }
            if !best_ran {
                run(from, true, &mut shortest);
                best_ran = true;
            }
            let by_rail = shortest.get(to_i).unwrap_or(f64::NAN);
            if over_limit(straight, by_rail) {
                let key = format!("{from}~{to}");
                if within.is_some_and(|w| !w.contains(&key)) {
                    keep_settlements_by_id(kept, by_id);
                    return None;
                }
                out.insert(key);
            }
        }
    }
    keep_settlements_by_id(kept, by_id);
    Some(out)
}

/// Ends of lines on the drawn track pointed (within `coneDeg` of the track carried on past the end) at
/// a station under `maxKm` ahead that is more than `detour` times that far by rail, keyed `end>station`.
/// The reading the rail tests make (rail-geometry.ts linesStoppingShort).
pub fn drawn_stop_short_ends(
    state: &WorldState,
    rail: &[&Route],
    max_km: f64,
    detour: f64,
    cone_deg: f64,
    mut kept: Option<&mut DrawnReadings>,
) -> JsSet<String> {
    let r_k = state.meta.planet_radius_meters / 1000.0;
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let mut count: JsMap<i32, Vec<usize>> = js_map();
    let mut links: FxHashMap<i32, Vec<(i32, f64)>> = FxHashMap::default();
    for (ri, r) in rail.iter().enumerate() {
        let km = match r.length_meters {
            Some(lm) => lm / 1000.0,
            None => coordinate_meters(r, state.meta.planet_radius_meters, kept.as_deref_mut()) / 1000.0,
        };
        for (a, b) in [(r.from_settlement_id, r.to_settlement_id), (r.to_settlement_id, r.from_settlement_id)] {
            links.entry(a).or_default().push((b, km));
            count.entry(a).or_default().push(ri);
        }
    }
    let cone_cos = det_cos((cone_deg * PI) / 180.0);
    let mut out: JsSet<String> = js_set();
    let mut entries: Vec<(i32, &Vec<usize>)> = count.iter().map(|(&k, v)| (k, v)).collect();
    fmg_js::sort::sort_by(&mut entries, |p, q| p.0 as f64 - q.0 as f64);
    let no_links: Vec<(i32, f64)> = Vec::new();
    for (id, list) in entries {
        if list.len() != 1 {
            continue;
        }
        let me = settlement_of(state, &by_id, id as i64);
        let t = tangent_at(rail[list[0]], id);
        // Carried on past the end, north up: the tangent is in Mercator (y grows southward) and `v` below
        // is east/north km, so y changes sign (Zelia's line, heading north-north-west, read as heading
        // south-south-west at Yarrosamelv).
        let ahead = [-t[0], t[1]];
        let mut best: JsMap<i32, f64> = js_map();
        best.insert(id, 0.0);
        let mut heap = MinHeap::new();
        heap.push(id as u32, 0.0);
        while heap.size() > 0 {
            let (u, _) = heap.pop().unwrap();
            let u = u as i32;
            let d = best[&u];
            for &(v, km) in links.get(&u).unwrap_or(&no_links) {
                if best.get(&v).copied().unwrap_or(f64::INFINITY) > d + km {
                    best.insert(v, d + km);
                    heap.push(v as u32, d + km);
                }
            }
        }
        let cos = det_cos((me.lat * PI) / 180.0);
        for (&o, &by_rail) in best.iter() {
            if o == id {
                continue;
            }
            let s = settlement_of(state, &by_id, o as i64);
            let v = [(((s.lon - me.lon) * PI) / 180.0) * r_k * cos, (((s.lat - me.lat) * PI) / 180.0) * r_k];
            let straight = (v[0] * v[0] + v[1] * v[1]).sqrt();
            if straight >= max_km || by_rail <= detour * straight {
                continue;
            }
            if (ahead[0] * v[0] + ahead[1] * v[1]) / straight >= cone_cos {
                out.insert(format!("{id}>{o}"));
            }
        }
    }
    keep_settlements_by_id(kept, by_id);
    out
}

/// `railLinksOf(rail, kmOf)`: for each station, the stations a route joins it to and the route's km.
pub fn rail_links_of(rail: &[&Route], mut km_of: impl FnMut(&Route) -> f64) -> FxHashMap<i32, Vec<(i32, f64)>> {
    let mut links: FxHashMap<i32, Vec<(i32, f64)>> = FxHashMap::default();
    for r in rail {
        let km = km_of(r);
        links.entry(r.from_settlement_id).or_default().push((r.to_settlement_id, km));
        links.entry(r.to_settlement_id).or_default().push((r.from_settlement_id, km));
    }
    links
}
