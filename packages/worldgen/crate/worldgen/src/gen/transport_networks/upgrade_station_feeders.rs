//! Port of packages/generator/src/transport-networks/upgrade-station-feeders.ts.
//!
//! `upgradeStationFeeders`, `paveForRail`, `restoreStationFeeders`, `sharesRoadComponentWithAnother`, `RAIL_SHARE_OF_PAVED`.

use super::compute_city_metrics::endpoints_of;
use crate::core::{LandRouteSurface, Route, RouteKey, RouteMedium, WorldState};
use crate::gen::det_geo::haversine_meters;
use crate::gen::economy_trade::{decide_cart_upgrades, mode_cost_per_tonne_km, TransportMode, UpgradeCandidate, UpgradeTier};
use crate::gen::land_network::build_cost;
use crate::gen::min_heap::MinHeap;
use crate::gen::rail::plan::RailReports;
use crate::gen::road_graph::{compute_dry_land_components, river_threshold_for};
use fmg_js::collections::js_map;
use fmg_js::sort::{sort_by, v8_sort_copy};
use fmg_js::{JsMap, JsSet};
use rustc_hash::FxHashMap;

/// `DEFAULT_TRAVEL_SPEEDS_KMH['paved-road']` (core world-state).
const SPEED_PAVED_ROAD_KMH: f64 = 7.0;
/// `DEFAULT_TRAVEL_SPEEDS_KMH.rail` (core world-state).
const SPEED_RAIL_KMH: f64 = 60.0;

/// `isSharedSegment(route, i)` (core ontology/route.ts): whether segment `i` of a route runs on
/// another stretch's track.
fn is_shared_segment(route: &Route, i: f64) -> bool {
    if let Some(spans) = &route.shared_spans {
        for &[a, b] in spans {
            let (a, b) = (a as f64, b as f64);
            if i >= fmg_js::min(a, b) && i < fmg_js::max(a, b) {
                return true;
            }
        }
    }
    false
}

#[derive(Clone, Copy)]
struct CartEdge {
    to: u32,
    km: f64,
    route: u32,
}

/// Roads answer the railway (design §10, rail round 5 fix 1): a station adds traffic to the roads
/// to its neighbouring settlements in the road graph (every land route with the station at one end):
/// the goods the neighbour would send or receive by rail through the station
/// (`railFeederTonnesFor`). The road economy's cart rule then decides (`decideCartUpgrades`): a
/// trail becomes a cart road when that traffic's yearly saving, trail against cart haulage over the
/// route, pays the yearly cost of building it. Nothing is paved for a station.
///
/// An upgraded route keeps its id and moves to the end of `routes`, after the rail routes: a land
/// route that comes after a rail, airship or teleportation route is a station feeder, which is how
/// `restoreStationFeeders` finds them again when rail is rebuilt or switched off.
///
/// `reports`: the per-world rail WeakMaps; `railFeederTonnesFor(state)` reads its feeder tonnes.
pub fn upgrade_station_feeders(state: &WorldState, routes: &mut [Route], reports: &mut RailReports) {
    let station_ids = endpoints_of(routes.iter(), RouteMedium::Rail);
    if station_ids.is_empty() {
        return;
    }
    let river_threshold = river_threshold_for(state);
    let mesh = &state.mesh;
    let r_m = state.meta.planet_radius_meters;
    // The cart-or-better road graph, to keep station feeders from making a road redundant or closing
    // a small loop (the road network's own rules, land-network invariants 7 and the loop rule).
    let step_km = |u: u32, v: u32| -> f64 {
        haversine_meters(
            mesh.cell_lon[u as usize] as f64,
            mesh.cell_lat[u as usize] as f64,
            mesh.cell_lon[v as usize] as f64,
            mesh.cell_lat[v as usize] as f64,
            r_m,
        ) / 1000.0
    };
    let mut steps: Vec<f64> = Vec::new();
    for r in routes.iter() {
        if r.medium == RouteMedium::Land && r.to_rural_site_id.is_none() {
            let p = &r.cell_path;
            let mut i = 0;
            while i + 1 < p.len() {
                steps.push(step_km(p[i], p[i + 1]));
                i += 1;
            }
        }
    }
    v8_sort_copy(&mut steps, |x, y| x - y);
    let perimeter = if !steps.is_empty() { 7.0 * 1.15 * steps[steps.len() >> 1] } else { 0.0 };
    let mut cart_adj: FxHashMap<u32, Vec<CartEdge>> = FxHashMap::default();
    let add_to_cart = |cart_adj: &mut FxHashMap<u32, Vec<CartEdge>>, r: &Route| {
        let p = &r.cell_path;
        let mut k = 0;
        while k + 1 < p.len() {
            let u = p[k];
            let v = p[k + 1];
            let km = step_km(u, v);
            cart_adj.entry(u).or_default().push(CartEdge { to: v, km, route: r.id });
            cart_adj.entry(v).or_default().push(CartEdge { to: u, km, route: r.id });
            k += 1;
        }
    };
    for r in routes.iter() {
        if r.medium == RouteMedium::Land && r.to_rural_site_id.is_none() && r.surface != Some(LandRouteSurface::Trail) {
            add_to_cart(&mut cart_adj, r);
        }
    }
    let route_km = |r: &Route| -> f64 {
        let mut km = 0.0;
        let p = &r.cell_path;
        let mut k = 0;
        while k + 1 < p.len() {
            km += step_km(p[k], p[k + 1]);
            k += 1;
        }
        km
    };
    // Shortest cart-or-better way from a to b avoiding route `skip` (and using `extra`), up to `limit` km; with the routes on it.
    let cart_way = |cart_adj: &FxHashMap<u32, Vec<CartEdge>>,
                    a: u32,
                    b: u32,
                    skip: u32,
                    limit: f64,
                    extra: Option<&Route>|
     -> (f64, Vec<u32>) {
        let mut d: FxHashMap<u32, f64> = FxHashMap::default();
        d.insert(a, 0.0);
        let mut via: FxHashMap<u32, (u32, u32)> = FxHashMap::default();
        let mut heap = MinHeap::new();
        heap.push(a, 0.0);
        let mut extra_adj: FxHashMap<u32, Vec<CartEdge>> = FxHashMap::default();
        if let Some(extra) = extra {
            let p = &extra.cell_path;
            let mut k = 0;
            while k + 1 < p.len() {
                let u = p[k];
                let v = p[k + 1];
                let km = step_km(u, v);
                extra_adj.entry(u).or_default().push(CartEdge { to: v, km, route: extra.id });
                extra_adj.entry(v).or_default().push(CartEdge { to: u, km, route: extra.id });
                k += 1;
            }
        }
        const NONE: &[CartEdge] = &[];
        while heap.size() > 0 {
            let (c, key) = heap.pop().unwrap();
            if key > d[&c] || key > limit {
                continue;
            }
            if c == b {
                let mut rs: Vec<u32> = Vec::new();
                let mut x = b;
                while x != a {
                    let (from, route) = via[&x];
                    rs.push(route);
                    x = from;
                }
                // `[...new Set(rs)]`: first occurrences, in order.
                let mut uniq: Vec<u32> = Vec::with_capacity(rs.len());
                for id in rs {
                    if !uniq.contains(&id) {
                        uniq.push(id);
                    }
                }
                return (key, uniq);
            }
            let first = cart_adj.get(&c).map_or(NONE, |v| v.as_slice());
            let second = extra_adj.get(&c).map_or(NONE, |v| v.as_slice());
            for e in first.iter().chain(second.iter()) {
                if e.route == skip {
                    continue;
                }
                let nd = key + e.km;
                if nd < d.get(&e.to).copied().unwrap_or(f64::INFINITY) && nd <= limit {
                    d.insert(e.to, nd);
                    via.insert(e.to, (c, e.route));
                    heap.push(e.to, nd);
                }
            }
        }
        (f64::INFINITY, Vec::new())
    };
    // `new Map(routes.map((r) => [r.id, r]))`: the last route of an id wins.
    let mut by_id: FxHashMap<u32, usize> = FxHashMap::default();
    for (i, r) in routes.iter().enumerate() {
        by_id.insert(r.id, i);
    }
    // Whether making `r` a cart road keeps every cart-or-better road needed and closes no small loop.
    let feeder_fits = |cart_adj: &FxHashMap<u32, Vec<CartEdge>>, routes: &[Route], r: &Route| -> bool {
        let a = r.cell_path[0];
        let b = r.cell_path[r.cell_path.len() - 1];
        let len = route_km(r);
        let way = cart_way(cart_adj, a, b, r.id, fmg_js::max(1.25 * len, perimeter), None);
        if way.0 <= 1.25 * len || way.0 + len < perimeter {
            return false;
        }
        // Nor may it make a road on the way it parallels redundant.
        let wide = cart_way(cart_adj, a, b, r.id, 4.0 * len + perimeter, None);
        for id in wide.1 {
            let e = &routes[by_id[&id]];
            let elen = route_km(e);
            let alt = cart_way(cart_adj, e.cell_path[0], e.cell_path[e.cell_path.len() - 1], e.id, 1.25 * elen, Some(r));
            if alt.0 <= 1.25 * elen {
                return false;
            }
        }
        true
    };
    // Station feeders stay a small part of the cart roads: at most a twelfth more than without rail.
    let mut cart_km = 0.0;
    for r in routes.iter() {
        if r.medium == RouteMedium::Land && r.surface == Some(LandRouteSurface::UnpavedRoad) {
            cart_km += route_km(r);
        }
    }
    let mut feeder_budget = cart_km / 12.0;
    // (route index, tonnes)
    let mut candidates: Vec<(usize, f64)> = Vec::new();
    let trail_cost = mode_cost_per_tonne_km(TransportMode::Trail);
    let cart_cost = mode_cost_per_tonne_km(TransportMode::UnpavedRoad);
    for (ri, r) in routes.iter().enumerate() {
        if r.medium != RouteMedium::Land || r.surface != Some(LandRouteSurface::Trail) || r.pinned {
            continue;
        }
        let mut ends: Vec<(i32, i32)> = Vec::with_capacity(2);
        if station_ids.contains(&r.from_settlement_id) {
            ends.push((r.from_settlement_id, r.to_settlement_id));
        }
        if station_ids.contains(&r.to_settlement_id) {
            ends.push((r.to_settlement_id, r.from_settlement_id));
        }
        if ends.is_empty() {
            continue;
        }
        let mut km = 0.0;
        let mut build = 0.0;
        let p = &r.cell_path;
        let mut i = 0;
        while i + 1 < p.len() {
            let u = p[i];
            let v = p[i + 1];
            km += haversine_meters(
                mesh.cell_lon[u as usize] as f64,
                mesh.cell_lat[u as usize] as f64,
                mesh.cell_lon[v as usize] as f64,
                mesh.cell_lat[v as usize] as f64,
                r_m,
            ) / 1000.0;
            let mut he: i64 = -1;
            for k in mesh.cell_neighbor_offsets[u as usize]..mesh.cell_neighbor_offsets[u as usize + 1] {
                if mesh.cell_neighbor_ids[k as usize] == v {
                    he = k as i64;
                }
            }
            build += if he >= 0 {
                build_cost(state, u as usize, v as usize, he as usize, LandRouteSurface::UnpavedRoad, river_threshold)
            } else {
                f64::INFINITY
            };
            i += 1;
        }
        // The goods pay the trail to the station before they go by rail.
        let mut tonnes = 0.0;
        for &(station, other) in &ends {
            // `railFeederTonnesFor(state)`: `() => 0` when no plan reached planBuilt.
            tonnes += match reports.feeder_tonnes.as_mut() {
                Some(f) => f.call(state, station as u32, other as u32, km * trail_cost),
                None => 0.0,
            };
        }
        if !(tonnes > 0.0) {
            continue;
        }
        let mut build_cost_by_polity: JsMap<u32, f64> = js_map();
        build_cost_by_polity.insert(0, build);
        let decisions = decide_cart_upgrades(&[UpgradeCandidate {
            link_id: r.id,
            tier: UpgradeTier::UnpavedRoad,
            status_quo_cost: tonnes * km * trail_cost,
            new_travel_cost: tonnes * km * cart_cost,
            build_cost_by_polity,
            built_edges: None,
            end_polity_ids: None,
        }]);
        if !decisions[0].built {
            continue;
        }
        candidates.push((ri, tonnes));
    }
    // Busiest first, while they fit the road network's rules and the budget.
    sort_by(&mut candidates, |x, y| {
        let d = y.1 - x.1;
        if fmg_js::truthy(d) {
            d
        } else {
            routes[x.0].id as f64 - routes[y.0].id as f64
        }
    });
    for &(ri, _) in &candidates {
        let km = route_km(&routes[ri]);
        if km > feeder_budget || !feeder_fits(&cart_adj, routes, &routes[ri]) {
            continue;
        }
        feeder_budget -= km;
        let r = &mut routes[ri];
        set_surface_before_rail(r, LandRouteSurface::Trail);
        r.surface = Some(LandRouteSurface::UnpavedRoad);
        add_to_cart(&mut cart_adj, &routes[ri]);
    }
}

/// `r.surfaceBeforeRail = s` (a new key goes last).
fn set_surface_before_rail(r: &mut Route, s: LandRouteSurface) {
    let had = r.surface_before_rail.is_some();
    r.surface_before_rail = Some(s);
    if !had {
        r.note_added(RouteKey::surface_before_rail);
    }
}

/// Rail a landmass has, as a share of its paved road (owner ruling 2026-11-19: about half).
pub const RAIL_SHARE_OF_PAVED: f64 = 0.5;

/// Roads keep up with the railway (owner ruling 2026-11-19): where a landmass has more rail than
/// half its paved road, more of its roads are paved until rail is half the paved road again, rather
/// than less rail laid. Roads between two stations go first, then roads out of a station, then the
/// rest, each busiest first. Every road paved without rail stays paved. A paved road remembers its
/// surface before rail in `surfaceBeforeRail`.
pub fn pave_for_rail(state: &WorldState, routes: &mut [Route]) {
    let mesh = &state.mesh;
    let r_m = state.meta.planet_radius_meters;
    let land = compute_dry_land_components(state);
    let step_km = |u: u32, v: u32| -> f64 {
        haversine_meters(
            mesh.cell_lon[u as usize] as f64,
            mesh.cell_lat[u as usize] as f64,
            mesh.cell_lon[v as usize] as f64,
            mesh.cell_lat[v as usize] as f64,
            r_m,
        ) / 1000.0
    };
    let km_by_land = |routes: &[Route], keep: &dyn Fn(&Route) -> bool| -> FxHashMap<i32, f64> {
        let mut out: FxHashMap<i32, f64> = FxHashMap::default();
        for r in routes {
            if !keep(r) {
                continue;
            }
            if r.shared_spans.as_ref().is_some_and(|s| !s.is_empty()) {
                // A chord stretch: only its own track counts (the rest is another stretch's, counted there).
                let mut m = 0.0;
                let c = &r.coordinates;
                let mut i = 0;
                while i + 3 < c.len() {
                    if !is_shared_segment(r, (i / 2) as f64) {
                        m += haversine_meters(c[i] as f64, c[i + 1] as f64, c[i + 2] as f64, c[i + 3] as f64, r_m);
                    }
                    i += 2;
                }
                let l = land[r.cell_path[0] as usize];
                let e = out.entry(l).or_insert(0.0);
                *e += m / 1000.0;
                continue;
            }
            let p = &r.cell_path;
            let mut i = 0;
            while i + 1 < p.len() {
                let l = land[p[i] as usize];
                let e = out.entry(l).or_insert(0.0);
                *e += step_km(p[i], p[i + 1]);
                i += 1;
            }
        }
        out
    };
    let rail = km_by_land(routes, &|r| r.medium == RouteMedium::Rail);
    if rail.is_empty() {
        return;
    }
    let mut paved =
        km_by_land(routes, &|r| r.medium == RouteMedium::Land && r.surface == Some(LandRouteSurface::PavedRoad));
    let stations: JsSet<i32> = endpoints_of(routes.iter(), RouteMedium::Rail);
    let route_km = |r: &Route| -> f64 {
        let mut km = 0.0;
        let p = &r.cell_path;
        let mut i = 0;
        while i + 1 < p.len() {
            km += step_km(p[i], p[i + 1]);
            i += 1;
        }
        km
    };
    let mut rail_pair_km: FxHashMap<(i32, i32), f64> = FxHashMap::default();
    for r in routes.iter() {
        if r.medium != RouteMedium::Rail {
            continue;
        }
        let key = (r.from_settlement_id.min(r.to_settlement_id), r.from_settlement_id.max(r.to_settlement_id));
        let km = route_km(r);
        if km < rail_pair_km.get(&key).copied().unwrap_or(f64::INFINITY) {
            rail_pair_km.insert(key, km);
        }
    }
    let rank = |r: &Route| -> f64 {
        (if stations.contains(&r.from_settlement_id) { 1.0 } else { 0.0 })
            + (if stations.contains(&r.to_settlement_id) { 1.0 } else { 0.0 })
    };
    let busy = |r: &Route| -> f64 { r.traffic.trade + r.traffic.administrative };
    let mut candidates: Vec<usize> = (0..routes.len())
        .filter(|&i| {
            let r = &routes[i];
            r.medium == RouteMedium::Land
                && r.to_rural_site_id.is_none()
                && !r.pinned
                && (r.surface == Some(LandRouteSurface::Trail) || r.surface == Some(LandRouteSurface::UnpavedRoad))
                && r.cell_path.len() >= 2
        })
        .collect();
    {
        let routes_ro: &[Route] = routes;
        v8_sort_copy(&mut candidates, |x, y| {
            let (rx, ry) = (&routes_ro[x], &routes_ro[y]);
            let d = rank(ry) - rank(rx);
            if fmg_js::truthy(d) {
                return d;
            }
            let d = busy(ry) - busy(rx);
            if fmg_js::truthy(d) {
                return d;
            }
            rx.id as f64 - ry.id as f64
        });
    }
    for ri in candidates {
        let l = land[routes[ri].cell_path[0] as usize];
        let need = rail.get(&l).copied().unwrap_or(0.0) / RAIL_SHARE_OF_PAVED;
        if paved.get(&l).copied().unwrap_or(0.0) >= need {
            continue;
        }
        // Never pave a truncated road segment between two stations if paving it would make that segment's
        // travel time beat a direct rail stretch between the same two settlements.
        let r = &routes[ri];
        let r_key = (r.from_settlement_id.min(r.to_settlement_id), r.from_settlement_id.max(r.to_settlement_id));
        let direct_rail_km = rail_pair_km.get(&r_key).copied();
        let km = route_km(r);
        if let Some(direct) = direct_rail_km {
            if km / SPEED_PAVED_ROAD_KMH <= direct / SPEED_RAIL_KMH {
                continue;
            }
        }
        let r = &mut routes[ri];
        if r.surface_before_rail.is_none() {
            set_surface_before_rail(r, r.surface.expect("trail or unpaved-road"));
        }
        r.surface = Some(LandRouteSurface::PavedRoad);
        let e = paved.entry(l).or_insert(0.0);
        *e += km;
    }
}

/// Undoes `upgradeStationFeeders` and `paveForRail`: every land route the railway upgraded gets back
/// the surface it had without rail. Call before rail is rebuilt.
pub fn restore_station_feeders(routes: &mut [Route]) {
    for r in routes.iter_mut() {
        if r.medium != RouteMedium::Land {
            continue;
        }
        let Some(before) = r.surface_before_rail else { continue };
        r.surface = Some(before);
        r.surface_before_rail = None;
        r.note_deleted(RouteKey::surface_before_rail);
    }
}

/// The rail-off skyport rule (§6.9): a settlement qualifies when it shares a road component (cart or
/// better, `roadComponents`) with at least one other settlement.
pub struct SharesRoadComponentWithAnother<'m> {
    road_component_of: &'m JsMap<u32, u32>,
    size: FxHashMap<u32, u32>,
}

pub fn shares_road_component_with_another(road_component_of: &JsMap<u32, u32>) -> SharesRoadComponentWithAnother<'_> {
    let mut size: FxHashMap<u32, u32> = FxHashMap::default();
    for &comp in road_component_of.values() {
        *size.entry(comp).or_insert(0) += 1;
    }
    SharesRoadComponentWithAnother { road_component_of, size }
}

impl SharesRoadComponentWithAnother<'_> {
    pub fn call(&self, settlement_id: u32) -> bool {
        match self.road_component_of.get(&settlement_id) {
            Some(comp) => self.size.get(comp).copied().unwrap_or(0) >= 2,
            None => false,
        }
    }
}
