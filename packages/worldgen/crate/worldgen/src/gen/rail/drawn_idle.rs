//! Port of packages/generator/src/rail/drawn-idle.ts.
//!
//! Stretches of drawn track on no faster journey of two places that trade.

use super::drawn_readings::{coordinate_meters, DrawnReadings};
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::min_heap::MinHeap;
use fmg_js::collections::{js_map, js_set, JsSet};
use fmg_js::JsMap;
use rustc_hash::{FxHashMap, FxHashSet};

/// `DEFAULT_TRAVEL_SPEEDS_KMH[mode]` (core world-state) for the modes a route can have here.
fn default_speed_of_surface(s: LandRouteSurface) -> f64 {
    match s {
        LandRouteSurface::Trail => 4.0,
        LandRouteSurface::UnpavedRoad => 5.0,
        LandRouteSurface::PavedRoad => 7.0,
    }
}

/// For each place, its routes in the order given: the place at the other end and the route's index in `usable`.
struct Adjacency {
    start: Vec<usize>,
    to: Vec<usize>,
    route: Vec<usize>,
}

/// Rail stretches (as `a:b` station ids, a < b) on the fastest journey of none of `pairs` made faster
/// than by road and water alone, over `routes` (land, water and rail) at the default speeds (owner
/// ruling 2026-11-19: rail is judged by travel time with the roads and the water).
///
/// `pairs`: the `{ a, b }` of each pair, in order.
pub fn drawn_idle_rail_stretches(
    state: &WorldState,
    routes: &[&Route],
    pairs: impl IntoIterator<Item = (i64, i64)>,
    mut kept: Option<&mut DrawnReadings>,
) -> JsSet<String> {
    let r_m = state.meta.planet_radius_meters;
    let speed = |r: &Route| -> Option<f64> {
        match r.medium {
            RouteMedium::Land => r.surface.map(default_speed_of_surface),
            RouteMedium::Sea => Some(9.0),
            RouteMedium::River => Some(6.0),
            RouteMedium::Rail => Some(60.0),
            _ => None,
        }
    };
    let mut usable: Vec<&Route> = Vec::new();
    let mut usable_hours: Vec<f64> = Vec::new();
    let mut rail_count = 0usize;
    for &r in routes {
        if r.to_rural_site_id.is_some() {
            continue;
        }
        let v = speed(r);
        let Some(v) = v else { continue };
        if r.from_settlement_id == r.to_settlement_id {
            continue;
        }
        usable_hours.push(coordinate_meters(r, r_m, kept.as_deref_mut()) / 1000.0 / v);
        usable.push(r);
        if r.medium == RouteMedium::Rail {
            rail_count += 1;
        }
    }
    if rail_count == 0 {
        return js_set();
    }
    // The places the routes join, numbered in the order of their ids (so the searches below, which
    // take equal times in id order, take them in the same order by number).
    let mut place_ids: Vec<i32> = Vec::new();
    {
        let mut seen: FxHashSet<i32> = FxHashSet::default();
        for r in &usable {
            for id in [r.from_settlement_id, r.to_settlement_id] {
                if seen.insert(id) {
                    place_ids.push(id);
                }
            }
        }
        fmg_js::sort::v8_sort_copy(&mut place_ids, |x, y| x as f64 - y as f64);
    }
    let n = place_ids.len();
    let mut place_of: FxHashMap<i64, usize> = FxHashMap::default();
    for (i, &id) in place_ids.iter().enumerate() {
        place_of.insert(id as i64, i);
    }
    let from_place: Vec<usize> = usable.iter().map(|r| place_of[&(r.from_settlement_id as i64)]).collect();
    let to_place: Vec<usize> = usable.iter().map(|r| place_of[&(r.to_settlement_id as i64)]).collect();
    let adj_of = |rail: bool| -> Adjacency {
        let mut start = vec![0usize; n + 1];
        for k in 0..usable.len() {
            if !rail && usable[k].medium == RouteMedium::Rail {
                continue;
            }
            start[from_place[k] + 1] += 1;
            start[to_place[k] + 1] += 1;
        }
        for i in 0..n {
            start[i + 1] += start[i];
        }
        let mut fill: Vec<usize> = start[..n].to_vec();
        let mut to = vec![0usize; start[n]];
        let mut route = vec![0usize; start[n]];
        for k in 0..usable.len() {
            if !rail && usable[k].medium == RouteMedium::Rail {
                continue;
            }
            let a = from_place[k];
            let b = to_place[k];
            to[fill[a]] = b;
            route[fill[a]] = k;
            fill[a] += 1;
            to[fill[b]] = a;
            route[fill[b]] = k;
            fill[b] += 1;
        }
        Adjacency { start, to, route }
    };
    let all = adj_of(true);
    let no_rail = adj_of(false);
    let fastest_with = |adj: &Adjacency, from: usize, hours: &mut [f64], via: &mut [i32], done: &mut [u8], heap: &mut MinHeap| {
        hours.fill(f64::INFINITY);
        done.fill(0);
        hours[from] = 0.0;
        heap.clear();
        heap.push(from as u32, 0.0);
        let mut u = heap.pop_id();
        while u >= 0 {
            let uu = u as usize;
            if done[uu] == 1 {
                u = heap.pop_id();
                continue;
            }
            done[uu] = 1;
            let h = hours[uu];
            let end = adj.start[uu + 1];
            for e in adj.start[uu]..end {
                let v = adj.to[e];
                let k = adj.route[e];
                let nh = h + usable_hours[k];
                if nh < hours[v] - 1e-9 {
                    hours[v] = nh;
                    via[v] = k as i32;
                    heap.push(v as u32, nh);
                }
            }
            u = heap.pop_id();
        }
    };
    let mut by_source: JsMap<i64, Vec<i64>> = js_map();
    for (a, b) in pairs {
        by_source.entry(a).or_default().push(b);
    }
    let step_back = |at: usize, k: usize| -> usize {
        if from_place[k] == at { to_place[k] } else { from_place[k] }
    };
    let is_rail: Vec<bool> = usable.iter().map(|r| r.medium == RouteMedium::Rail).collect();
    let sources: Vec<(usize, Vec<usize>)> = by_source
        .iter()
        .filter_map(|(a_id, targets)| {
            let &a = place_of.get(a_id)?;
            let ts: Vec<usize> = targets.iter().filter_map(|b_id| place_of.get(b_id).copied()).collect();
            Some((a, ts))
        })
        .collect();
    let eval_source = |(with_h, with_v, without_h, without_v, done, heap): &mut (Vec<f64>, Vec<i32>, Vec<f64>, Vec<i32>, Vec<u8>, MinHeap),
                       (a, targets): &(usize, Vec<usize>)|
     -> Vec<usize> {
        let a = *a;
        fastest_with(&all, a, with_h, with_v, done, heap);
        let mut ran_no_rail = false;
        let mut local_used: Vec<usize> = Vec::new();
        for &b in targets {
            let h = with_h[b];
            if h == f64::INFINITY {
                continue;
            }
            let mut has_rail = false;
            let mut at = b;
            let mut guard = 0;
            while at != a && guard < 10_000 {
                let k = with_v[at] as usize;
                if is_rail[k] {
                    has_rail = true;
                    break;
                }
                at = step_back(at, k);
                guard += 1;
            }
            if !has_rail {
                continue;
            }
            if !ran_no_rail {
                fastest_with(&no_rail, a, without_h, without_v, done, heap);
                ran_no_rail = true;
            }
            if !(h < without_h[b] - 1e-9) {
                continue;
            }
            let mut at = b;
            let mut guard = 0;
            while at != a && guard < 10_000 {
                let k = with_v[at] as usize;
                if is_rail[k] {
                    local_used.push(k);
                }
                at = step_back(at, k);
                guard += 1;
            }
        }
        local_used
    };
    let make_sc = || (vec![0.0f64; n], vec![0i32; n], vec![0.0f64; n], vec![0i32; n], vec![0u8; n], MinHeap::new());
    let mut sc = make_sc();
    let used_batches: Vec<Vec<usize>> = sources.iter().map(|s| eval_source(&mut sc, s)).collect();
    let mut used_idx = vec![false; usable.len()];
    for batch in used_batches {
        for k in batch {
            used_idx[k] = true;
        }
    }
    let mut idle: JsSet<String> = js_set();
    for (k, r) in usable.iter().enumerate() {
        if is_rail[k] && !used_idx[k] {
            idle.insert(format!(
                "{}:{}",
                r.from_settlement_id.min(r.to_settlement_id),
                r.from_settlement_id.max(r.to_settlement_id)
            ));
        }
    }
    idle
}
