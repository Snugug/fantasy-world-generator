//! Port of packages/generator/src/rail/triangle-detours.ts.
//!
//! Journeys a junction without its chord would send far round.

use std::f64::consts::PI;

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::{Route, Settlement, WorldState};
use crate::gen::det_math::{det_asin, det_cos, det_sin};
use crate::gen::rail::triangle_chords::DetourLimits;
use fmg_js::math::{hypot2, pow};
use fmg_js::min;

struct DLeg {
    /// Index of the route in `routes` (the TS compares route objects).
    r: usize,
    to: u32,
    t: [f64; 2],
}

/// `detourBreaches`: pairs of stations a train links without reversing that lie further apart by
/// rail than the detour rules allow. The TS `Set<string>` of `${from}:${to}` is a set of
/// `(from, to)` (it is only probed with `has`).
pub fn detour_breaches(state: &WorldState, routes: &[&Route], is_interchange: &dyn Fn(u32) -> bool, l: &DetourLimits) -> FxHashSet<(u32, u32)> {
    let by_id: FxHashMap<u32, &Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
    let r_km = state.meta.planet_radius_meters / 1000.0;
    let mut len_km: Vec<f64> = vec![0.0; routes.len()];
    let tangent = |r: &Route, st: u32| -> [f64; 2] {
        let s = by_id[&st];
        let c = &r.coordinates;
        let cf = |i: usize| c[i] as f64;
        let n = c.len() / 2;
        let fwd = pow(cf(0) - s.lon, 2.0) + pow(cf(1) - s.lat, 2.0) <= pow(cf(2 * n - 2) - s.lon, 2.0) + pow(cf(2 * n - 1) - s.lat, 2.0);
        let cos = det_cos((s.lat * PI) / 180.0);
        let i0 = if fwd { 0 } else { n - 1 };
        for k in 1..n {
            let i = if fwd { k } else { n - 1 - k };
            let dx = (cf(2 * i) - cf(2 * i0)) * cos;
            let dy = cf(2 * i + 1) - cf(2 * i0 + 1);
            let len = hypot2(dx, dy);
            if len > 1e-9 {
                return [dx / len, dy / len];
            }
        }
        [0.0, 0.0]
    };
    let mut legs: FxHashMap<u32, Vec<DLeg>> = FxHashMap::default();
    for (ri, r) in routes.iter().enumerate() {
        if r.from_settlement_id == r.to_settlement_id {
            continue;
        }
        let c = &r.coordinates;
        let mut m = 0.0;
        let mut k = 0;
        while k + 3 < c.len() {
            let cos = det_cos((c[k + 1] as f64 * PI) / 180.0);
            m += hypot2((c[k + 2] as f64 - c[k] as f64) * cos, c[k + 3] as f64 - c[k + 1] as f64) * (PI / 180.0) * r_km;
            k += 2;
        }
        len_km[ri] = m;
        let (from, to) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        for (st, to) in [(from, to), (to, from)] {
            let t = tangent(r, st);
            legs.entry(st).or_default().push(DLeg { r: ri, to, t });
        }
    }
    let cos_limit = det_cos(((180.0 - l.through_deg) * PI) / 180.0);
    let through = |a: [f64; 2], b: [f64; 2]| -> bool { a[0] * b[0] + a[1] * b[1] <= cos_limit };
    let mut turns_at: FxHashSet<u32> = FxHashSet::default();
    for (&id, list) in &legs {
        let mut any = false;
        let mut i = 0;
        while i < list.len() && !any {
            for j in (i + 1)..list.len() {
                if through(list[i].t, list[j].t) {
                    any = true;
                }
            }
            i += 1;
        }
        if is_interchange(id) || (list.len() >= 2 && !any) {
            turns_at.insert(id);
        }
    }
    let run = |from: u32, turns: bool| -> FxHashMap<u32, f64> {
        let mut best: FxHashMap<u32, f64> = FxHashMap::default();
        // `seen`: per route, per station, the least km it was pushed at.
        let mut seen: FxHashMap<(usize, u32), f64> = FxHashMap::default();
        let mut heap: Vec<(f64, u32, usize)> = Vec::new();
        let push = |seen: &mut FxHashMap<(usize, u32), f64>, heap: &mut Vec<(f64, u32, usize)>, km: f64, at: u32, via: usize| {
            if *seen.get(&(via, at)).unwrap_or(&f64::INFINITY) <= km {
                return;
            }
            seen.insert((via, at), km);
            heap.push((km, at, via));
        };
        if let Some(list) = legs.get(&from) {
            for lg in list {
                push(&mut seen, &mut heap, len_km[lg.r], lg.to, lg.r);
            }
        }
        while !heap.is_empty() {
            let mut k = 0;
            for i in 1..heap.len() {
                if heap[i].0 < heap[k].0 {
                    k = i;
                }
            }
            let (km, at, via) = heap.remove(k);
            if *seen.get(&(via, at)).unwrap_or(&f64::INFINITY) < km {
                continue;
            }
            if km < *best.get(&at).unwrap_or(&f64::INFINITY) {
                best.insert(at, km);
            }
            if km > l.far_km * l.far_detour * 4.0 {
                continue;
            }
            let Some(list) = legs.get(&at) else { continue };
            let in_t = list.iter().find(|lg| lg.r == via).expect("arrived by a route of the station").t;
            let free = turns && turns_at.contains(&at);
            for lg in list {
                if lg.r != via && (free || through(in_t, lg.t)) {
                    push(&mut seen, &mut heap, km + len_km[lg.r], lg.to, lg.r);
                }
            }
        }
        best
    };
    let mut out: FxHashSet<(u32, u32)> = FxHashSet::default();
    let mut ids: Vec<u32> = legs.keys().copied().collect();
    fmg_js::sort::v8_sort_copy(&mut ids, |x, y| x as f64 - y as f64);
    for &from in &ids {
        let a = by_id[&from];
        let near: Vec<u32> = ids.iter().copied().filter(|&to| to > from && haversine_km(a, by_id[&to], r_km) < l.far_km).collect();
        if near.is_empty() {
            continue;
        }
        let linked = run(from, false);
        let best = run(from, true);
        for &to in &near {
            let Some(&lk) = linked.get(&to) else { continue };
            let d = haversine_km(a, by_id[&to], r_km);
            let m = min(*best.get(&to).unwrap_or(&f64::INFINITY), lk);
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
    let h = pow(det_sin(d_lat / 2.0), 2.0) + det_cos(a.lat * to_rad) * det_cos(b.lat * to_rad) * pow(det_sin(d_lon / 2.0), 2.0);
    2.0 * r * det_asin(min(1.0, h.sqrt()))
}
