//! Stations near each other and far round by the drawn track, and line ends that stop short.

use super::drawn_far_round_search::FarRoundSearch;
use super::drawn_readings::{
    drawn_route_km, has, keep_settlements_by_id, rail_km_from, rail_links_of, settlement_of, settlements_by_id, tangent_at,
    tangent_of_coords, CoordsKey, CoordsRef, DrawnReadings, FarRoundLimits, Track,
};
use crate::core::geo::flat_line_km;
use crate::core::{AdministrativeTier, Route, WorldState};
use crate::math::dot;
use fmg_js::collections::{js_map, js_set, JsSet};
use fmg_js::JsMap;
use std::f64::consts::PI;

/// Pairs of stations a train links without reversing on the drawn track that are further apart by
/// rail than the near (under neighbourKm, neighbourDetour times) or far (under farKm, farDetour times)
/// limits, the shortest run changing at central stations or turning at end stations (owner ruling
/// 2026-11-19), keyed `a~b` with a < b. The reading the rail tests make, so the planner can check its
/// drawn network the same way.
pub fn drawn_far_round_pairs(
    state: &WorldState,
    rail: &[&Route],
    ports: &JsSet<u32>,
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
    ports: &JsSet<u32>,
    limits: &FarRoundLimits,
    kept: Option<&mut DrawnReadings>,
    within: &JsSet<String>,
) -> Option<JsSet<String>> {
    far_round_pairs(state, rail, ports, limits, kept, Some(within))
}

fn far_round_pairs(
    state: &WorldState,
    rail: &[&Route],
    ports: &JsSet<u32>,
    limits: &FarRoundLimits,
    mut kept: Option<&mut DrawnReadings>,
    within: Option<&JsSet<String>>,
) -> Option<JsSet<String>> {
    let r_m = state.meta.planet_radius_meters;
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let (tracks, mut all) = station_tracks(rail, r_m, &mut kept);
    // Straight on within throughDeg: the tangents out of the station are within that of opposite.
    let carry_cos = f64::cos((limits.through_deg * PI) / 180.0);
    let mut turns_at: Vec<bool> = vec![false; tracks.len()];
    for (mi, (&id, list)) in tracks.iter().enumerate() {
        for &ti in list {
            all[ti].next = tracks.get_index_of(&all[ti].to).unwrap();
        }
        let s = settlement_of(state, &by_id, id as i64);
        let central = s.administrative_tier == AdministrativeTier::Capital
            || (s.population >= limits.major_population
                && (s.administrative_tier == AdministrativeTier::Provincial || has(ports, id)));
        let through = list
            .iter()
            .enumerate()
            .any(|(i, &x)| list[i + 1..].iter().any(|&y| -dot(all[x].tangent, all[y].tangent) >= carry_cos));
        turns_at[mi] = central || (list.len() >= 2 && !through);
    }
    let mut froms: Vec<i32> = tracks.keys().copied().collect();
    froms.sort_unstable();
    let search = FarRoundSearch { state, by_id: &by_id, tracks: &tracks, all: &all, rail, turns_at: &turns_at, limits, carry_cos, r_m };
    let out = match within {
        None => Some(search.all_pairs(&froms)),
        Some(w) => search.pairs_within(&froms, w),
    };
    keep_settlements_by_id(kept, by_id);
    out
}

/// Each route as a track out of each of its stations (its `next` left unset), and the tracks by station.
fn station_tracks(rail: &[&Route], r_m: f64, kept: &mut Option<&mut DrawnReadings>) -> (JsMap<i32, Vec<usize>>, Vec<Track>) {
    let mut tracks: JsMap<i32, Vec<usize>> = js_map();
    let mut all: Vec<Track> = Vec::with_capacity(rail.len() * 2);
    for (ri, &route) in rail.iter().enumerate() {
        let km = far_round_km(kept, route, r_m);
        let (from_id, to_id) = (route.from_settlement_id, route.to_settlement_id);
        let t_from = kept_tangent(kept, route, from_id);
        let t_to = if from_id == to_id { t_from } else { kept_tangent(kept, route, to_id) };
        let back_slot = if from_id == to_id { ri * 2 } else { ri * 2 + 1 };
        for (at, to, tangent, in_tangent, slot) in [(from_id, to_id, t_from, t_to, ri * 2), (to_id, from_id, t_to, t_from, back_slot)] {
            all.push(Track { route: ri, tangent, to, km, slot, next: usize::MAX, in_tangent });
            tracks.entry(at).or_default().push(all.len() - 1);
        }
    }
    (tracks, all)
}

/// The tangent of `route` at station `id` (at a route from a station back to itself, the from end's).
fn kept_tangent(kept: &mut Option<&mut DrawnReadings>, route: &Route, id: i32) -> [f64; 2] {
    let Some(k) = kept.as_deref_mut() else { return tangent_at(route, id) };
    let c: &[f32] = &route.coordinates;
    let both = match k.tangents.get(&CoordsRef(c)) {
        Some(b) => *b,
        None => {
            // Read as from each end, whatever the route's stations: the from end's, then the to end's.
            let both = [tangent_of_coords(c, true), tangent_of_coords(c, false)];
            k.tangents.insert(CoordsKey::of(c), both);
            both
        }
    };
    if route.from_settlement_id == id { both[0] } else { both[1] }
}

/// Length as drawn (a route's lengthMeters is set once the network is built), summed in km.
fn far_round_km(kept: &mut Option<&mut DrawnReadings>, r: &Route, r_m: f64) -> f64 {
    if let Some(lm) = r.length_meters {
        return lm / 1000.0;
    }
    let c: &[f32] = &r.coordinates;
    if let Some(&v) = kept.as_deref().and_then(|k| k.km_by_piece.get(&CoordsRef(c))) {
        return v;
    }
    let v = flat_line_km(c, r_m);
    if let Some(k) = kept.as_deref_mut() {
        k.km_by_piece.insert(CoordsKey::of(c), v);
    }
    v
}

/// Ends of lines on the drawn track pointed (within `coneDeg` of the track carried on past the end) at
/// a station under `maxKm` ahead that is more than `detour` times that far by rail, keyed `end>station`.
/// The reading the rail tests make.
pub fn drawn_stop_short_ends(
    state: &WorldState,
    rail: &[&Route],
    max_km: f64,
    detour: f64,
    cone_deg: f64,
    mut kept: Option<&mut DrawnReadings>,
) -> JsSet<String> {
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let r_m = state.meta.planet_radius_meters;
    let links = rail_links_of(rail, |r| drawn_route_km(r, r_m, kept.as_deref_mut()));
    let mut count: JsMap<i32, Vec<usize>> = js_map();
    for (ri, r) in rail.iter().enumerate() {
        for a in [r.from_settlement_id, r.to_settlement_id] {
            count.entry(a).or_default().push(ri);
        }
    }
    let mut ends: Vec<(i32, usize)> = count.iter().filter(|(_, v)| v.len() == 1).map(|(&k, v)| (k, v[0])).collect();
    ends.sort_by_key(|e| e.0);
    let short = StopShort { max_km, detour, cone_cos: f64::cos((cone_deg * PI) / 180.0), r_k: r_m / 1000.0 };
    let mut out: JsSet<String> = js_set();
    for &(id, ri) in &ends {
        let me = settlement_of(state, &by_id, id as i64);
        let t = tangent_at(rail[ri], id);
        for (o, by_rail) in rail_km_from(&links, id) {
            let s = settlement_of(state, &by_id, o as i64);
            if o != id && short.stops_short(t, [s.lon - me.lon, s.lat - me.lat], me.lat, by_rail) {
                out.insert(format!("{id}>{o}"));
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

