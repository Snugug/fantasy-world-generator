//! Port of `paveForRail` and `RAIL_SHARE_OF_PAVED` (packages/generator/src/transport-networks/upgrade-station-feeders.ts).

use super::compute_city_metrics::endpoints_of;
use super::upgrade_station_feeders::{set_surface_before_rail, PathKm};
use crate::core::geo::haversine_meters;
use crate::core::{LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::road_graph::compute_dry_land_components;
use rustc_hash::FxHashMap;
use std::collections::BTreeSet;

/// `DEFAULT_TRAVEL_SPEEDS_KMH['paved-road']` (core world-state).
const SPEED_PAVED_ROAD_KMH: f64 = 7.0;
/// `DEFAULT_TRAVEL_SPEEDS_KMH.rail` (core world-state).
const SPEED_RAIL_KMH: f64 = 60.0;

/// Rail a landmass has, as a share of its paved road (owner ruling 2026-11-19: about half).
pub const RAIL_SHARE_OF_PAVED: f64 = 0.5;

/// `isSharedSegment(route, i)` (core ontology/route.ts): whether segment `i` of a route runs on
/// another stretch's track.
fn is_shared_segment(route: &Route, i: f64) -> bool {
    if let Some(spans) = &route.shared_spans {
        for &[a, b] in spans {
            let (a, b) = (a as f64, b as f64);
            if i >= f64::min(a, b) && i < f64::max(a, b) {
                return true;
            }
        }
    }
    false
}

/// Kilometres of the routes `keep` takes, per landmass (`land`: each cell's dry-land component).
fn km_by_land(routes: &[Route], land: &[i32], path: &PathKm<'_>, keep: impl Fn(&Route) -> bool) -> FxHashMap<i32, f64> {
    let mut out: FxHashMap<i32, f64> = FxHashMap::default();
    for r in routes.iter().filter(|r| keep(r)) {
        if r.shared_spans.as_ref().is_some_and(|s| !s.is_empty()) {
            // A chord stretch: only its own track counts (the rest is another stretch's, counted there).
            let mut m = 0.0;
            let c = &r.coordinates;
            let mut i = 0;
            while i + 3 < c.len() {
                if !is_shared_segment(r, (i / 2) as f64) {
                    m += haversine_meters(c[i] as f64, c[i + 1] as f64, c[i + 2] as f64, c[i + 3] as f64, path.r_m);
                }
                i += 2;
            }
            *out.entry(land[r.cell_path[0] as usize]).or_insert(0.0) += m / 1000.0;
            continue;
        }
        let p = &r.cell_path;
        let mut i = 0;
        while i + 1 < p.len() {
            *out.entry(land[p[i] as usize]).or_insert(0.0) += path.step_km(p[i], p[i + 1]);
            i += 1;
        }
    }
    out
}

/// The settlement pair a route joins, lower id first.
fn pair_of(r: &Route) -> (i32, i32) {
    (r.from_settlement_id.min(r.to_settlement_id), r.from_settlement_id.max(r.to_settlement_id))
}

/// The shortest rail stretch between each pair of settlements.
fn rail_pair_km(routes: &[Route], path: &PathKm<'_>) -> FxHashMap<(i32, i32), f64> {
    let mut out: FxHashMap<(i32, i32), f64> = FxHashMap::default();
    for r in routes.iter().filter(|r| r.medium == RouteMedium::Rail) {
        let key = pair_of(r);
        let km = path.route_km(r);
        if km < out.get(&key).copied().unwrap_or(f64::INFINITY) {
            out.insert(key, km);
        }
    }
    out
}

/// The unpinned trails and cart roads between settlements: roads between two stations first,
/// then roads out of a station, then the rest, each busiest first.
fn paving_candidates(routes: &[Route], stations: &BTreeSet<i32>) -> Vec<usize> {
    let rank = |r: &Route| -> f64 {
        (if stations.contains(&r.from_settlement_id) { 1.0 } else { 0.0 }) + (if stations.contains(&r.to_settlement_id) { 1.0 } else { 0.0 })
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
    candidates.sort_by(|&x, &y| {
        let (rx, ry) = (&routes[x], &routes[y]);
        rank(ry).total_cmp(&rank(rx)).then(busy(ry).total_cmp(&busy(rx))).then(rx.id.cmp(&ry.id))
    });
    candidates
}

/// Roads keep up with the railway (owner ruling 2026-11-19): where a landmass has more rail than
/// half its paved road, more of its roads are paved until rail is half the paved road again, rather
/// than less rail laid. Roads between two stations go first, then roads out of a station, then the
/// rest, each busiest first. Every road paved without rail stays paved. A paved road remembers its
/// surface before rail in `surfaceBeforeRail`.
pub fn pave_for_rail(state: &WorldState, routes: &mut [Route]) {
    let path = PathKm { mesh: &state.mesh, r_m: state.meta.planet_radius_meters };
    let land = compute_dry_land_components(state);
    let rail = km_by_land(routes, &land, &path, |r| r.medium == RouteMedium::Rail);
    if rail.is_empty() {
        return;
    }
    let mut paved = km_by_land(routes, &land, &path, |r| r.medium == RouteMedium::Land && r.surface == Some(LandRouteSurface::PavedRoad));
    let stations: BTreeSet<i32> = endpoints_of(routes.iter(), RouteMedium::Rail);
    let rail_pair_km = rail_pair_km(routes, &path);
    for ri in paving_candidates(routes, &stations) {
        let l = land[routes[ri].cell_path[0] as usize];
        let need = rail.get(&l).copied().unwrap_or(0.0) / RAIL_SHARE_OF_PAVED;
        if paved.get(&l).copied().unwrap_or(0.0) >= need {
            continue;
        }
        // Never pave a truncated road segment between two stations if paving it would make that segment's
        // travel time beat a direct rail stretch between the same two settlements.
        let r = &routes[ri];
        let km = path.route_km(r);
        if let Some(direct) = rail_pair_km.get(&pair_of(r)).copied() {
            if km / SPEED_PAVED_ROAD_KMH <= direct / SPEED_RAIL_KMH {
                continue;
            }
        }
        let r = &mut routes[ri];
        if r.surface_before_rail.is_none() {
            set_surface_before_rail(r, r.surface.expect("trail or unpaved-road"));
        }
        r.surface = Some(LandRouteSurface::PavedRoad);
        *paved.entry(l).or_insert(0.0) += km;
    }
}
