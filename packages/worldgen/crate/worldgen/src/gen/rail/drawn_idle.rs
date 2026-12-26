//! Stretches of drawn track on no faster journey of two places that trade.

use super::drawn_readings::{coordinate_meters, DrawnFault, DrawnFaults, DrawnReadings};
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::min_heap::MinHeap;
use rustc_hash::FxHashMap;

/// Default travel speed of a route, km/h (None for a route that carries no travellers here).
/// When `min_unpaved` is true, land routes below paved-road (including trails) travel at unpaved-road speed.
fn speed_kmh(r: &Route, min_unpaved: bool) -> Option<f64> {
    match r.medium {
        RouteMedium::Land => {
            if min_unpaved {
                Some(if r.surface == Some(LandRouteSurface::PavedRoad) { 7.0 } else { 5.0 })
            } else {
                r.surface.map(|s| match s {
                    LandRouteSurface::Trail => 4.0,
                    LandRouteSurface::UnpavedRoad => 5.0,
                    LandRouteSurface::PavedRoad => 7.0,
                })
            }
        }
        RouteMedium::Sea => Some(9.0),
        RouteMedium::River => Some(6.0),
        RouteMedium::Rail => Some(60.0),
        _ => None,
    }
}

/// For each place, its routes in the order given: the place at the other end and the route's index.
struct Adjacency {
    start: Vec<usize>,
    to: Vec<usize>,
    route: Vec<usize>,
}

/// The routes journeys can take, between places numbered in the order of their ids (so the
/// searches, which take equal times in id order, take them in the same order by number).
struct Journeys<'r> {
    usable: Vec<&'r Route>,
    hours: Vec<f64>,
    is_rail: Vec<bool>,
    ends: Vec<[usize; 2]>,
    place_of: FxHashMap<i64, usize>,
}

/// The places a search is to reach: the `left` places whose mark in `mark_of` is `mark`.
struct Targets<'t> {
    mark_of: &'t [u32],
    mark: u32,
    left: usize,
}

/// The fastest hours to each place from one place, and the route each was reached over.
struct Fastest {
    hours: Vec<f64>,
    via: Vec<i32>,
}

impl<'r> Journeys<'r> {
    fn new(routes: &[&'r Route], r_m: f64, min_unpaved: bool, kept: &mut Option<&mut DrawnReadings>) -> Self {
        let mut usable: Vec<&Route> = Vec::new();
        let mut hours: Vec<f64> = Vec::new();
        for &r in routes.iter().filter(|r| r.to_rural_site_id.is_none()) {
            let Some(v) = speed_kmh(r, min_unpaved).filter(|_| r.from_settlement_id != r.to_settlement_id) else { continue };
            hours.push(coordinate_meters(r, r_m, kept.as_deref_mut()) / 1000.0 / v);
            usable.push(r);
        }
        let mut place_ids: Vec<i32> = usable.iter().flat_map(|r| [r.from_settlement_id, r.to_settlement_id]).collect();
        place_ids.sort_unstable();
        place_ids.dedup();
        let place_of: FxHashMap<i64, usize> = place_ids.iter().enumerate().map(|(i, &id)| (id as i64, i)).collect();
        let ends = usable.iter().map(|r| [place_of[&(r.from_settlement_id as i64)], place_of[&(r.to_settlement_id as i64)]]).collect();
        let is_rail = usable.iter().map(|r| r.medium == RouteMedium::Rail).collect();
        Journeys { usable, hours, is_rail, ends, place_of }
    }

    fn places(&self) -> usize {
        self.place_of.len()
    }

    /// The routes at each place (rail routes only `with_rail`).
    fn adjacency(&self, with_rail: bool) -> Adjacency {
        let n = self.places();
        let kept: Vec<usize> = (0..self.usable.len()).filter(|&k| with_rail || !self.is_rail[k]).collect();
        let mut start = vec![0usize; n + 1];
        for &k in &kept {
            start[self.ends[k][0] + 1] += 1;
            start[self.ends[k][1] + 1] += 1;
        }
        for i in 0..n {
            start[i + 1] += start[i];
        }
        let mut fill: Vec<usize> = start[..n].to_vec();
        let (mut to, mut route) = (vec![0usize; start[n]], vec![0usize; start[n]]);
        for &k in &kept {
            let [a, b] = self.ends[k];
            for (x, y) in [(a, b), (b, a)] {
                to[fill[x]] = y;
                route[fill[x]] = k;
                fill[x] += 1;
            }
        }
        Adjacency { start, to, route }
    }

    /// Fastest hours over `adj` from place `from` into `out`, stopping once all of `targets` are settled.
    fn fastest(&self, adj: &Adjacency, from: usize, out: &mut Fastest, done: &mut [bool], heap: &mut MinHeap, targets: Targets<'_>) {
        let Targets { mark_of: target_mark, mark, left: mut targets_left } = targets;
        out.hours.fill(f64::INFINITY);
        done.fill(false);
        out.hours[from] = 0.0;
        heap.clear();
        heap.push(from as u32, 0.0);
        while let Some((u, _)) = heap.pop() {
            let u = u as usize;
            if std::mem::replace(&mut done[u], true) {
                continue;
            }
            if target_mark[u] == mark {
                targets_left -= 1;
                if targets_left == 0 {
                    break;
                }
            }
            let h = out.hours[u];
            for e in adj.start[u]..adj.start[u + 1] {
                let (v, k) = (adj.to[e], adj.route[e]);
                let nh = h + self.hours[k];
                if nh < out.hours[v] - 1e-9 {
                    out.hours[v] = nh;
                    out.via[v] = k as i32;
                    heap.push(v as u32, nh);
                }
            }
        }
    }

    /// Connected components of `adj` and count of rail routes per component.
    fn rail_components(&self, adj: &Adjacency) -> (Vec<usize>, Vec<usize>, Vec<bool>) {
        let n = self.places();
        let mut comp = vec![usize::MAX; n];
        let mut stack = Vec::new();
        let mut c = 0usize;
        for i in 0..n {
            if comp[i] != usize::MAX {
                continue;
            }
            comp[i] = c;
            stack.push(i);
            while let Some(u) = stack.pop() {
                for &v in &adj.to[adj.start[u]..adj.start[u + 1]] {
                    if comp[v] == usize::MAX {
                        comp[v] = c;
                        stack.push(v);
                    }
                }
            }
            c += 1;
        }
        let mut comp_unused = vec![0usize; c];
        let mut is_station = vec![false; n];
        for (k, &rail) in self.is_rail.iter().enumerate() {
            if rail {
                let [a, b] = self.ends[k];
                comp_unused[comp[a]] += 1;
                is_station[a] = true;
                is_station[b] = true;
            }
        }
        (comp, comp_unused, is_station)
    }

    /// The routes of the fastest journey from `a` back from `b`, in that order.
    fn path_back<'f>(&'f self, fastest: &'f Fastest, a: usize, b: usize) -> impl Iterator<Item = usize> + 'f {
        let via = &fastest.via;
        let mut at = b;
        std::iter::from_fn(move || {
            (at != a).then(|| {
                let k = via[at] as usize;
                at = if self.ends[k][0] == at { self.ends[k][1] } else { self.ends[k][0] };
                k
            })
        })
        .take(10_000)
    }
}

/// Rail stretches (as `Stretch(a, b)`, a < b) on the fastest journey of none of `pairs` made faster
/// than by road and water alone, over `routes` (land, water and rail) at the default speeds (owner
/// ruling 2026-11-19: rail is judged by travel time with the roads and the water).
pub fn drawn_idle_rail_stretches(
    state: &WorldState,
    routes: &[&Route],
    pairs: impl IntoIterator<Item = (i64, i64)>,
    kept: Option<&mut DrawnReadings>,
) -> DrawnFaults {
    drawn_idle_rail_stretches_with_floor(state, routes, pairs, false, kept)
}

/// [`drawn_idle_rail_stretches`] treating every non-paved land route as unpaved road without cloning routes.
pub fn drawn_idle_rail_stretches_min_unpaved(
    state: &WorldState,
    routes: &[&Route],
    pairs: impl IntoIterator<Item = (i64, i64)>,
    kept: Option<&mut DrawnReadings>,
) -> DrawnFaults {
    drawn_idle_rail_stretches_with_floor(state, routes, pairs, true, kept)
}

fn ordered_sources(
    net: &Journeys<'_>,
    pairs: impl IntoIterator<Item = (i64, i64)>,
    comp: &[usize],
    comp_unused: &[usize],
    is_station: &[bool],
) -> (Vec<Vec<usize>>, Vec<usize>) {
    let n = net.places();
    let mut by_source: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (a_id, b_id) in pairs {
        if let (Some(&a), Some(&b)) = (net.place_of.get(&a_id), net.place_of.get(&b_id)) {
            if comp[a] == comp[b] && comp_unused[comp[a]] > 0 {
                by_source[a].push(b);
            }
        }
    }
    let mut order: Vec<usize> = (0..n).filter(|&a| !by_source[a].is_empty()).collect();
    order.sort_unstable_by(|&a, &b| is_station[b].cmp(&is_station[a]).then_with(|| by_source[b].len().cmp(&by_source[a].len())));
    (by_source, order)
}

fn drawn_idle_rail_stretches_with_floor(
    state: &WorldState,
    routes: &[&Route],
    pairs: impl IntoIterator<Item = (i64, i64)>,
    min_unpaved: bool,
    mut kept: Option<&mut DrawnReadings>,
) -> DrawnFaults {
    let net = Journeys::new(routes, state.meta.planet_radius_meters, min_unpaved, &mut kept);
    let mut unused_rail = net.is_rail.iter().filter(|&&r| r).count();
    if unused_rail == 0 {
        return DrawnFaults::new();
    }
    let n = net.places();
    let (all, no_rail) = (net.adjacency(true), net.adjacency(false));
    let (comp, mut comp_unused, is_station) = net.rail_components(&all);
    // Each source's searches mark the rail its pairs use: the marks do not depend on the order.
    let (by_source, order) = ordered_sources(&net, pairs, &comp, &comp_unused, &is_station);
    let (mut with, mut without) = (Fastest { hours: vec![0.0; n], via: vec![0; n] }, Fastest { hours: vec![0.0; n], via: vec![0; n] });
    let (mut done, mut heap) = (vec![false; n], MinHeap::new());
    let (mut used, mut tmark, mut mark) = (vec![false; net.usable.len()], vec![0u32; n], 0u32);
    let mut need_no_rail: Vec<usize> = Vec::new();
    for a in order {
        if unused_rail == 0 {
            break;
        }
        let ca = comp[a];
        if comp_unused[ca] == 0 {
            continue;
        }
        mark += 1;
        let mut tcount = 0usize;
        for &b in &by_source[a] {
            if tmark[b] != mark {
                tmark[b] = mark;
                tcount += 1;
            }
        }
        net.fastest(&all, a, &mut with, &mut done, &mut heap, Targets { mark_of: &tmark, mark, left: tcount });
        need_no_rail.clear();
        mark += 1;
        for &b in &by_source[a] {
            if with.hours[b] < f64::INFINITY && tmark[b] != mark && net.path_back(&with, a, b).any(|k| net.is_rail[k] && !used[k]) {
                tmark[b] = mark;
                need_no_rail.push(b);
            }
        }
        if need_no_rail.is_empty() {
            continue;
        }
        net.fastest(&no_rail, a, &mut without, &mut done, &mut heap, Targets { mark_of: &tmark, mark, left: need_no_rail.len() });
        for &b in &need_no_rail {
            if with.hours[b] < without.hours[b] - 1e-9 {
                for k in net.path_back(&with, a, b) {
                    if net.is_rail[k] && !used[k] {
                        used[k] = true;
                        unused_rail -= 1;
                        comp_unused[ca] -= 1;
                    }
                }
            }
        }
    }
    let idle = net.usable.iter().enumerate().filter(|&(k, _)| net.is_rail[k] && !used[k]);
    idle.map(|(_, r)| {
        let (a, b) = (r.from_settlement_id as u32, r.to_settlement_id as u32);
        DrawnFault::Stretch(a.min(b), a.max(b))
    })
    .collect()
}
