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
    let mut done = vec![0u8; n];
    let mut heap = MinHeap::new();
    // Fills `hours` (Infinity: not reached) and `via` (the route taken into each place, by index) from place `from`.
    let mut fastest = |adj: &Adjacency, from: usize, hours: &mut [f64], via: &mut [i32]| {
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
    // `Set<Route>`: by the route objects' identity.
    let mut used: FxHashSet<*const Route> = FxHashSet::default();
    let mut by_source: JsMap<i64, Vec<i64>> = js_map();
    for (a, b) in pairs {
        by_source.entry(a).or_default().push(b);
    }
    let mut with_hours = vec![0.0f64; n];
    let mut with_via = vec![0i32; n];
    let mut without_hours = vec![0.0f64; n];
    let mut without_via = vec![0i32; n];
    // The route a step back from `at` came in by, and the place before it.
    let step_back = |at: usize, k: usize| -> usize {
        if from_place[k] == at {
            to_place[k]
        } else {
            from_place[k]
        }
    };
    for (a_id, targets) in by_source.iter() {
        if used.len() == rail_count {
            break;
        }
        // A place no route joins reaches nothing.
        let Some(&a) = place_of.get(a_id) else { continue };
        fastest(&all, a, &mut with_hours, &mut with_via);
        let mut ran_no_rail = false;
        for b_id in targets {
            let Some(&b) = place_of.get(b_id) else { continue };
            let h = with_hours[b];
            if h == f64::INFINITY {
                continue;
            }
            let mut has_new_rail = false;
            let mut at = b;
            let mut guard = 0;
            while at != a && guard < 10_000 {
                let k = with_via[at] as usize;
                if usable[k].medium == RouteMedium::Rail && !used.contains(&(usable[k] as *const Route)) {
                    has_new_rail = true;
                    break;
                }
                at = step_back(at, k);
                guard += 1;
            }
            if !has_new_rail {
                continue;
            }
            if !ran_no_rail {
                fastest(&no_rail, a, &mut without_hours, &mut without_via);
                ran_no_rail = true;
            }
            if !(h < without_hours[b] - 1e-9) {
                continue;
            }
            let mut at = b;
            let mut guard = 0;
            while at != a && guard < 10_000 {
                let k = with_via[at] as usize;
                if usable[k].medium == RouteMedium::Rail {
                    used.insert(usable[k] as *const Route);
                }
                at = step_back(at, k);
                guard += 1;
            }
        }
    }
    let mut idle: JsSet<String> = js_set();
    for r in &usable {
        if r.medium == RouteMedium::Rail && !used.contains(&(*r as *const Route)) {
            idle.insert(format!(
                "{}:{}",
                r.from_settlement_id.min(r.to_settlement_id),
                r.from_settlement_id.max(r.to_settlement_id)
            ));
        }
    }
    idle
}
