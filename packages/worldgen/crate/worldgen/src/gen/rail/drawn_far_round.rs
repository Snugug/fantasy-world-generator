//! Stations near each other and far round by the drawn track, and line ends that stop short.

use super::drawn_far_round_search::FarRoundSearch;
use super::drawn_readings::{
    drawn_route_km, has, keep_settlements_by_id, rail_km_from, rail_links_of, settlement_of, settlements_by_id, tangent_at,
    tangent_of_coords, DrawnFault, DrawnFaults, DrawnReadings, FarRoundLimits, Track,
};
use crate::core::geo::{flat_line_km, haversine_lat_lower_bound_meters, haversine_meters};
use crate::core::{AdministrativeTier, Route, WorldState};
use crate::math::dot;
use rustc_hash::{FxHashMap, FxHashSet};
use std::f64::consts::PI;

/// Pairs of stations a train links without reversing on the drawn track that are further apart by
/// rail than the near (under neighbourKm, neighbourDetour times) or far (under farKm, farDetour times)
/// limits, the shortest run changing at central stations or turning at end stations (owner ruling
/// 2026-11-19), as `FarRound(a, b)` with a < b. The reading the rail tests make, so the planner can check its
/// drawn network the same way.
enum FarQuery<'q> {
    All,
    Within(&'q DrawnFaults),
    Remaining(&'q DrawnFaults),
}

pub fn drawn_far_round_pairs(
    state: &WorldState,
    rail: &[&Route],
    ports: &FxHashSet<u32>,
    limits: &FarRoundLimits,
    kept: Option<&mut DrawnReadings>,
) -> DrawnFaults {
    far_round_pairs(state, rail, ports, limits, kept, FarQuery::All).expect("no bound given")
}

/// [`drawn_far_round_pairs`] for a caller that only wants the pairs when every one of them is in
/// `within`: None as soon as a pair outside it is found (the readings kept so far stay kept; they
/// are a pure cache).
pub fn drawn_far_round_pairs_within(
    state: &WorldState,
    rail: &[&Route],
    ports: &FxHashSet<u32>,
    limits: &FarRoundLimits,
    kept: Option<&mut DrawnReadings>,
    within: &DrawnFaults,
) -> Option<DrawnFaults> {
    far_round_pairs(state, rail, ports, limits, kept, FarQuery::Within(within))
}

/// Subset of `only` that are still far-round faults in `rail` (checks only stations in `only`).
pub fn drawn_far_round_remaining(
    state: &WorldState,
    rail: &[&Route],
    ports: &FxHashSet<u32>,
    limits: &FarRoundLimits,
    kept: Option<&mut DrawnReadings>,
    only: &DrawnFaults,
) -> DrawnFaults {
    far_round_pairs(state, rail, ports, limits, kept, FarQuery::Remaining(only)).expect("remaining always returns Some")
}

fn far_round_pairs(
    state: &WorldState,
    rail: &[&Route],
    ports: &FxHashSet<u32>,
    limits: &FarRoundLimits,
    mut kept: Option<&mut DrawnReadings>,
    query: FarQuery<'_>,
) -> Option<DrawnFaults> {
    let r_m = state.meta.planet_radius_meters;
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let (stations, track_offsets, track_flat, all) = station_tracks(rail, r_m, &mut kept);
    // Straight on within throughDeg: the tangents out of the station are within that of opposite.
    let carry_cos = f64::cos((limits.through_deg * PI) / 180.0);
    let turns_at: Vec<bool> = (0..stations.len())
        .map(|si| {
            let id = stations[si];
            let list = &track_flat[track_offsets[si] as usize..track_offsets[si + 1] as usize];
            let s = settlement_of(state, &by_id, id as i64);
            let central = s.administrative_tier == AdministrativeTier::Capital
                || (s.population >= limits.major_population
                    && (s.administrative_tier == AdministrativeTier::Provincial || has(ports, id)));
            let through = list
                .iter()
                .enumerate()
                .any(|(i, &x)| list[i + 1..].iter().any(|&y| -dot(all[x].tangent, all[y].tangent) >= carry_cos));
            central || (list.len() >= 2 && !through)
        })
        .collect();
    let station_lon: Vec<f64> = stations.iter().map(|&id| settlement_of(state, &by_id, id as i64).lon).collect();
    let station_lat: Vec<f64> = stations.iter().map(|&id| settlement_of(state, &by_id, id as i64).lat).collect();
    let max_straight_m = limits.neighbour_km.max(limits.far_km) * 1000.0;
    let has_near_after: Vec<bool> = match query {
        FarQuery::Remaining(_) => vec![true; stations.len()],
        _ => (0..stations.len())
            .map(|i| {
                let (lon_i, lat_i) = (station_lon[i], station_lat[i]);
                (i + 1..stations.len()).any(|j| {
                    haversine_lat_lower_bound_meters(lon_i, lat_i, station_lon[j], station_lat[j], r_m) < max_straight_m
                        && haversine_meters(lon_i, lat_i, station_lon[j], station_lat[j], r_m) < max_straight_m
                })
            })
            .collect(),
    };
    let search = FarRoundSearch {
        stations: &stations,
        station_lon: &station_lon,
        station_lat: &station_lat,
        has_near_after: &has_near_after,
        track_offsets: &track_offsets,
        track_flat: &track_flat,
        all: &all,
        rail,
        turns_at: &turns_at,
        limits,
        carry_cos,
        r_m,
    };
    let out = match query {
        FarQuery::All => Some(search.all_pairs()),
        FarQuery::Within(w) => search.pairs_within(w),
        FarQuery::Remaining(only) => Some(search.remaining_of(only)),
    };
    keep_settlements_by_id(kept, by_id);
    out
}

/// The stations of `rail` (ascending ids), CSR track lists out of each, and each route as two directed tracks.
fn station_tracks(rail: &[&Route], r_m: f64, kept: &mut Option<&mut DrawnReadings>) -> (Vec<i32>, Vec<u32>, Vec<usize>, Vec<Track>) {
    let mut stations: Vec<i32> = rail.iter().flat_map(|r| [r.from_settlement_id, r.to_settlement_id]).collect();
    stations.sort_unstable();
    stations.dedup();
    let index = |id: i32| stations.binary_search(&id).expect("a route's station");
    let mut counts: Vec<u32> = vec![0; stations.len()];
    for &route in rail {
        counts[index(route.from_settlement_id)] += 1;
        counts[index(route.to_settlement_id)] += 1;
    }
    let mut offsets: Vec<u32> = Vec::with_capacity(stations.len() + 1);
    let mut acc = 0u32;
    offsets.push(0);
    for &c in &counts {
        acc += c;
        offsets.push(acc);
    }
    let mut cursor = offsets[..stations.len()].to_vec();
    let mut flat: Vec<usize> = vec![0; acc as usize];
    let mut all: Vec<Track> = Vec::with_capacity(rail.len() * 2);
    for (ri, &route) in rail.iter().enumerate() {
        let km = far_round_km(kept, route, r_m);
        let (from_id, to_id) = (route.from_settlement_id, route.to_settlement_id);
        let t_from = kept_tangent(kept, route, from_id);
        let t_to = if from_id == to_id { t_from } else { kept_tangent(kept, route, to_id) };
        let back_slot = if from_id == to_id { ri * 2 } else { ri * 2 + 1 };
        for (at, to, tangent, in_tangent, slot) in [(from_id, to_id, t_from, t_to, ri * 2), (to_id, from_id, t_to, t_from, back_slot)] {
            let ti = all.len();
            all.push(Track { route: ri, tangent, to, km, slot, next: index(to), in_tangent });
            let si = index(at);
            flat[cursor[si] as usize] = ti;
            cursor[si] += 1;
        }
    }
    (stations, offsets, flat, all)
}

/// The tangent of `route` at station `id` (at a route from a station back to itself, the from end's).
fn kept_tangent(kept: &mut Option<&mut DrawnReadings>, route: &Route, id: i32) -> [f64; 2] {
    let Some(k) = kept.as_deref_mut() else { return tangent_at(route, id) };
    let c: &[f32] = &route.coordinates;
    // Read as from each end, whatever the route's stations: the from end's, then the to end's.
    let both = *k.of(c).tangents.get_or_insert_with(|| [tangent_of_coords(c, true), tangent_of_coords(c, false)]);
    if route.from_settlement_id == id { both[0] } else { both[1] }
}

/// Length as drawn (a route's lengthMeters is set once the network is built), summed in km.
fn far_round_km(kept: &mut Option<&mut DrawnReadings>, r: &Route, r_m: f64) -> f64 {
    if let Some(lm) = r.length_meters {
        return lm / 1000.0;
    }
    let c: &[f32] = &r.coordinates;
    match kept.as_deref_mut() {
        None => flat_line_km(c, r_m),
        Some(k) => *k.of(c).km_by_piece.get_or_insert_with(|| flat_line_km(c, r_m)),
    }
}

/// Ends of lines on the drawn track pointed (within `coneDeg` of the track carried on past the end) at
/// a station under `maxKm` ahead that is more than `detour` times that far by rail, as `StopShort(end, station)`.
/// The reading the rail tests make.
pub fn drawn_stop_short_ends(
    state: &WorldState,
    rail: &[&Route],
    max_km: f64,
    detour: f64,
    cone_deg: f64,
    kept: Option<&mut DrawnReadings>,
) -> DrawnFaults {
    stop_short_ends(state, rail, max_km, detour, cone_deg, kept, None)
}

/// Subset of `only` that are still stop-short ends in `rail` (checks only end stations in `only`).
pub fn drawn_stop_short_remaining(
    state: &WorldState,
    rail: &[&Route],
    max_km: f64,
    detour: f64,
    cone_deg: f64,
    kept: Option<&mut DrawnReadings>,
    only: &DrawnFaults,
) -> DrawnFaults {
    stop_short_ends(state, rail, max_km, detour, cone_deg, kept, Some(only))
}

fn stop_short_ends(
    state: &WorldState,
    rail: &[&Route],
    max_km: f64,
    detour: f64,
    cone_deg: f64,
    mut kept: Option<&mut DrawnReadings>,
    only: Option<&DrawnFaults>,
) -> DrawnFaults {
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let r_m = state.meta.planet_radius_meters;
    let links = rail_links_of(rail, |r| drawn_route_km(r, r_m, kept.as_deref_mut()));
    // Each station's route, while it has only one.
    let mut only_route: FxHashMap<i32, Option<usize>> = FxHashMap::default();
    for (ri, r) in rail.iter().enumerate() {
        for a in [r.from_settlement_id, r.to_settlement_id] {
            only_route.entry(a).and_modify(|v| *v = None).or_insert(Some(ri));
        }
    }
    let short = StopShort { max_km, detour, cone_cos: f64::cos((cone_deg * PI) / 180.0), r_k: r_m / 1000.0 };
    let mut out = DrawnFaults::new();
    for (&id, &ri) in only_route.iter().filter_map(|(id, ri)| ri.as_ref().map(|ri| (id, ri))) {
        if let Some(filter) = only {
            let has_id = filter.iter().any(|&f| matches!(f, DrawnFault::StopShort(e, _) if e == id as u32));
            if !has_id {
                continue;
            }
        }
        let me = settlement_of(state, &by_id, id as i64);
        let t = tangent_at(rail[ri], id);
        for (o, by_rail) in rail_km_from(&links, id) {
            let s = settlement_of(state, &by_id, o as i64);
            if o != id && short.stops_short(t, [s.lon - me.lon, s.lat - me.lat], me.lat, by_rail) {
                let f = DrawnFault::StopShort(id as u32, o as u32);
                if only.is_none_or(|flt| flt.contains(&f)) {
                    out.insert(f);
                }
            }
        }
    }
    keep_settlements_by_id(kept, by_id);
    out
}

/// The limits of [`drawn_stop_short_ends`].
struct StopShort {
    max_km: f64,
    detour: f64,
    cone_cos: f64,
    r_k: f64,
}

impl StopShort {
    /// Whether a line end at latitude `lat` with tangent `t` points at a station `(dlon, dlat)` away
    /// that is under the limit ahead and more than `detour` times as far by rail.
    fn stops_short(&self, t: [f64; 2], [dlon, dlat]: [f64; 2], lat: f64, by_rail: f64) -> bool {
        // Carried on past the end, north up: the tangent is in Mercator (y grows southward) and `v`
        // is east/north km, so y changes sign.
        let ahead = [-t[0], t[1]];
        let cos = f64::cos((lat * PI) / 180.0);
        let v = [((dlon * PI) / 180.0) * self.r_k * cos, ((dlat * PI) / 180.0) * self.r_k];
        let straight = (v[0] * v[0] + v[1] * v[1]).sqrt();
        if straight >= self.max_km || by_rail <= self.detour * straight {
            return false;
        }
        (ahead[0] * v[0] + ahead[1] * v[1]) / straight >= self.cone_cos
    }
}

