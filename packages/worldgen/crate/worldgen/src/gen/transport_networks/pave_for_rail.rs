//! Implements `pave_for_rail` for transport networks using graph-connected corridor growth.

use super::compute_city_metrics::endpoints_of;
use super::paved_network::{pair_of, PavedNetwork};
use super::upgrade_station_feeders::{set_surface_before_rail, PathKm};
use crate::core::geo::haversine_meters;
use crate::core::{AdministrativeTier, LandRouteSurface, Route, RouteMedium, WorldState};
use crate::gen::road_graph::compute_dry_land_components;
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeSet;

/// `DEFAULT_TRAVEL_SPEEDS_KMH['paved-road']` (core world-state).
const SPEED_PAVED_ROAD_KMH: f64 = 7.0;
/// `DEFAULT_TRAVEL_SPEEDS_KMH.rail` (core world-state).
const SPEED_RAIL_KMH: f64 = 60.0;
/// Detour ratio above which a 1-hop gap between two paved settlements is a missing corridor link.
const CORRIDOR_GAP_DETOUR_RATIO: f64 = 2.2;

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

/// Priority score for contiguous corridor paving (higher wins; tie-break by lower `route_id`).
#[derive(Clone, Copy, PartialEq)]
struct CandidateKey {
    tier: u8,
    station_rank: u8,
    is_unpaved: u8,
    busy: f64,
    route_id: u32,
}

impl CandidateKey {
    fn beats(&self, other: &Self) -> bool {
        (self.tier, self.station_rank, self.is_unpaved) > (other.tier, other.station_rank, other.is_unpaved)
            || ((self.tier, self.station_rank, self.is_unpaved) == (other.tier, other.station_rank, other.is_unpaved)
                && (self.busy > other.busy || (self.busy == other.busy && self.route_id < other.route_id)))
    }
}

/// Static lookup tables used while selecting corridors to pave.
struct PavingContext<'a> {
    land: &'a [i32],
    rail: &'a FxHashMap<i32, f64>,
    stations: &'a BTreeSet<i32>,
    seats: &'a FxHashSet<i32>,
    rail_pair_km: &'a FxHashMap<(i32, i32), f64>,
}

impl PavingContext<'_> {
    fn beats_direct_rail(&self, r: &Route, km: f64) -> bool {
        self.rail_pair_km
            .get(&pair_of(r))
            .is_some_and(|&direct| km / SPEED_PAVED_ROAD_KMH <= direct / SPEED_RAIL_KMH)
    }

    fn score(&self, r: &Route, km: f64, net: &mut PavedNetwork, best_tier: u8) -> Option<CandidateKey> {
        if net.is_parallel_duplicate(r) {
            return None;
        }
        let (u, v) = (r.from_settlement_id, r.to_settlement_id);
        let u_paved = net.is_paved_settlement(u);
        let v_paved = net.is_paved_settlement(v);
        if self.beats_direct_rail(r, km) && !(u_paved && v_paved && net.spans_both_settlements(r)) {
            return None;
        }
        let tier = if net.completes_partial_pair(r) {
            5
        } else if u_paved && v_paved {
            if !net.same_component(u, v) || (best_tier <= 4 && !net.has_short_paved_path(u, v, CORRIDOR_GAP_DETOUR_RATIO * km)) {
                4
            } else {
                2
            }
        } else if u_paved ^ v_paved {
            3
        } else if self.stations.contains(&u) || self.stations.contains(&v) || self.seats.contains(&u) || self.seats.contains(&v) {
            1
        } else {
            0
        };
        let station_rank = u8::from(self.stations.contains(&u)) + u8::from(self.stations.contains(&v));
        let is_unpaved = u8::from(r.surface == Some(LandRouteSurface::UnpavedRoad));
        let busy = r.traffic.trade + r.traffic.administrative;
        Some(CandidateKey { tier, station_rank, is_unpaved, busy, route_id: r.id })
    }
}

fn eligible_paving_candidates(routes: &[Route], path: &PathKm<'_>) -> Vec<(usize, f64)> {
    (0..routes.len())
        .filter(|&i| {
            let r = &routes[i];
            r.medium == RouteMedium::Land
                && r.to_rural_site_id.is_none()
                && !r.pinned
                && (r.surface == Some(LandRouteSurface::Trail) || r.surface == Some(LandRouteSurface::UnpavedRoad))
                && r.cell_path.len() >= 2
        })
        .map(|i| (i, path.route_km(&routes[i])))
        .collect()
}

fn promote_route(r: &mut Route, target: LandRouteSurface) {
    if r.surface_before_rail.is_none() {
        set_surface_before_rail(r, r.surface.expect("trail or unpaved-road"));
    }
    r.surface = Some(target);
}

/// Closes any single-hop `Trail` gaps sandwiched between two paved-road settlements:
/// bridges real corridor gaps (disconnected or long paved detour) on rail landmasses with
/// `PavedRoad` (when safe), and otherwise smooths `PavedRoad -> Trail -> PavedRoad` jumps
/// to `UnpavedRoad`.
fn smooth_sandwiched_trails(
    routes: &mut [Route],
    ctx: &PavingContext<'_>,
    path: &PathKm<'_>,
    net: &mut PavedNetwork,
) {
    let mut trail_indices: Vec<usize> = (0..routes.len())
        .filter(|&i| {
            let r = &routes[i];
            r.medium == RouteMedium::Land
                && r.to_rural_site_id.is_none()
                && !r.pinned
                && r.surface == Some(LandRouteSurface::Trail)
                && r.cell_path.len() >= 2
        })
        .collect();
    trail_indices.sort_by_key(|&i| routes[i].id);

    for ri in trail_indices {
        let (u, v) = (routes[ri].from_settlement_id, routes[ri].to_settlement_id);
        if !net.is_paved_settlement(u) || !net.is_paved_settlement(v) {
            continue;
        }
        let l = ctx.land[routes[ri].cell_path[0] as usize];
        let km = path.route_km(&routes[ri]);
        let is_corridor_gap = !net.has_short_paved_path(u, v, CORRIDOR_GAP_DETOUR_RATIO * km);
        let can_bridge_paved = ctx.rail.contains_key(&l)
            && is_corridor_gap
            && !net.is_parallel_duplicate(&routes[ri])
            && (!ctx.beats_direct_rail(&routes[ri], km) || net.spans_both_settlements(&routes[ri]));
        if can_bridge_paved {
            promote_route(&mut routes[ri], LandRouteSurface::PavedRoad);
            net.record_paved(&routes[ri], km);
        } else {
            promote_route(&mut routes[ri], LandRouteSurface::UnpavedRoad);
        }
    }
}

/// Roads keep up with the railway (owner ruling 2026-11-19): where a landmass has more rail than
/// half its paved road, paved corridors grow contiguously from existing paved roads, capitals, and
/// stations until rail is half the paved road again. Every road paved without rail stays paved,
/// parallel duplicates are never paved, and sandwiched trail holes are bridged or smoothed.
pub fn pave_for_rail(state: &WorldState, routes: &mut [Route]) {
    let land = compute_dry_land_components(state);
    pave_for_rail_with_land(state, routes, &land);
}

/// [`pave_for_rail`] reusing precomputed dry-land components `land`.
pub fn pave_for_rail_with_land(state: &WorldState, routes: &mut [Route], land: &[i32]) {
    let path = PathKm::new(state);
    let rail = km_by_land(routes, land, &path, |r| r.medium == RouteMedium::Rail);
    if rail.is_empty() {
        return;
    }
    let mut paved = km_by_land(routes, land, &path, |r| {
        r.medium == RouteMedium::Land && r.surface == Some(LandRouteSurface::PavedRoad)
    });
    let stations: BTreeSet<i32> = endpoints_of(routes.iter(), RouteMedium::Rail);
    let seats: FxHashSet<i32> = state
        .settlements
        .iter()
        .filter(|s| s.administrative_tier == AdministrativeTier::Capital || s.administrative_tier == AdministrativeTier::Provincial)
        .map(|s| s.id as i32)
        .collect();
    let rail_pair = rail_pair_km(routes, &path);
    let ctx = PavingContext { land, rail: &rail, stations: &stations, seats: &seats, rail_pair_km: &rail_pair };
    let mut net = PavedNetwork::new(state, routes, |r| path.route_km(r));
    // A landmass with paved road enough for its rail takes no more, and paving only adds to it:
    // its candidates leave the list for good.
    let filled = |paved: &FxHashMap<i32, f64>, l: i32| {
        paved.get(&l).copied().unwrap_or(0.0) >= rail.get(&l).copied().unwrap_or(0.0) / RAIL_SHARE_OF_PAVED
    };
    let land_of = |r: &Route| land[r.cell_path[0] as usize];
    let mut remaining = eligible_paving_candidates(routes, &path);
    remaining.retain(|&(ri, _)| !filled(&paved, land_of(&routes[ri])));

    while !remaining.is_empty() {
        let mut best: Option<(usize, CandidateKey)> = None;
        for (pos, &(ri, km)) in remaining.iter().enumerate() {
            let best_tier = best.map_or(0, |(_, b)| b.tier);
            if let Some(score) = ctx.score(&routes[ri], km, &mut net, best_tier) {
                if best.is_none_or(|(_, b)| score.beats(&b)) {
                    best = Some((pos, score));
                }
            }
        }
        let Some((pos, _)) = best else { break };
        let (ri, km) = remaining.swap_remove(pos);
        let l = land_of(&routes[ri]);
        promote_route(&mut routes[ri], LandRouteSurface::PavedRoad);
        net.record_paved(&routes[ri], km);
        *paved.entry(l).or_insert(0.0) += km;
        if filled(&paved, l) {
            remaining.retain(|&(ri, _)| land_of(&routes[ri]) != l);
        }
    }

    smooth_sandwiched_trails(routes, &ctx, &path, &mut net);
}
