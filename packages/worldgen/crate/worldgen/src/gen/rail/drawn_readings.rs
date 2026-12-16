//! What is read once of each drawn route and kept for the checks, and the helpers the drawn
//! readings share.
//!
//! Readings are kept by the contents (bits) of a route's coordinates: every reading kept is a pure
//! function of them (and of the planet radius, which does not change).

use crate::core::geo::{flat_line_meters, lon_lat_to_mercator_normalized};
use crate::core::{Route, Settlement, WorldState};
use crate::gen::min_heap::MinHeap;
use fmg_js::collections::{js_map, JsSet};
use fmg_js::JsMap;
use indexmap::Equivalent;
use rustc_hash::FxHashMap;
use std::hash::{Hash, Hasher};

/// Whether settlement `id` is in `set`.
#[inline]
pub fn has(set: &JsSet<u32>, id: i32) -> bool {
    u32::try_from(id).is_ok_and(|id| set.contains(&id))
}

/// Unit tangent of `route` at `stationId` as drawn, pointing away from the station (Mercator).
pub fn tangent_at(route: &Route, station_id: i32) -> [f64; 2] {
    tangent_of_coords(&route.coordinates, route.from_settlement_id == station_id)
}

/// [`tangent_at`] on coordinates `c`, read from the start (`fwd`) or from the end.
pub fn tangent_of_coords(c: &[f32], fwd: bool) -> [f64; 2] {
    let n = c.len() / 2;
    let at = |k: usize| -> [f64; 2] {
        let i = if fwd { k } else { n - 1 - k };
        lon_lat_to_mercator_normalized(c[2 * i] as f64, c[2 * i + 1] as f64)
    };
    let [x0, y0] = at(0);
    for k in 1..n {
        let [x, y] = at(k);
        let len = (f64::powf(x - x0, 2.0) + f64::powf(y - y0, 2.0)).sqrt();
        if len > 1e-9 {
            return [(x - x0) / len, (y - y0) / len];
        }
    }
    [0.0, 0.0]
}

/// A route out of a station. `route` is the index of the route in the list read; `next` is the
/// index (in the station map) of the tracks at `to`.
#[derive(Clone, Debug)]
pub struct Track {
    pub route: usize,
    pub tangent: [f64; 2],
    /// The station at the route's other end.
    pub to: i32,
    /// Length of the route as drawn, km.
    pub km: f64,
    /// Index of the state "arrived at `to` over this route" (one per `to` and route id).
    pub slot: usize,
    /// The tracks at `to` (index of `to` in the map of tracks by station).
    pub next: usize,
    /// The tangent this route has at `to`.
    pub in_tangent: [f64; 2],
}

/// A key of a kept reading: the bits of a route's coordinates.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CoordsKey(Box<[u32]>);

impl CoordsKey {
    pub fn of(c: &[f32]) -> Self {
        CoordsKey(c.iter().map(|x| x.to_bits()).collect())
    }
}

impl Hash for CoordsKey {
    fn hash<H: Hasher>(&self, state: &mut H) {
        state.write_usize(self.0.len());
        for &b in self.0.iter() {
            state.write_u32(b);
        }
    }
}

/// A borrowed coordinates array, looked up in the kept readings without copying it.
pub struct CoordsRef<'b>(pub &'b [f32]);

impl Hash for CoordsRef<'_> {
    fn hash<H: Hasher>(&self, state: &mut H) {
        state.write_usize(self.0.len());
        for &x in self.0 {
            state.write_u32(x.to_bits());
        }
    }
}

impl Equivalent<CoordsKey> for CoordsRef<'_> {
    fn equivalent(&self, key: &CoordsKey) -> bool {
        key.0.len() == self.0.len() && key.0.iter().zip(self.0.iter()).all(|(&k, x)| k == x.to_bits())
    }
}

/// What the readings work out about routes and settlements that does not change
/// while both stay as they are, kept from one reading to the next. Whoever makes one must drop it
/// before any settlement's place changes (the planner makes one for the plans of one network).
#[derive(Debug, Default)]
pub struct DrawnReadings {
    /// Metres along a route's coordinates, by the coordinates.
    pub meters: JsMap<CoordsKey, f64>,
    /// Kilometres along a route's coordinates, summed piece by piece in km, by the coordinates.
    pub km_by_piece: JsMap<CoordsKey, f64>,
    /// A route's tangents at its two ends (from end, to end), by the coordinates.
    pub tangents: JsMap<CoordsKey, [[f64; 2]; 2]>,
    /// Straight kilometres between two settlements, by `a * 2^26 + b`.
    pub straight_km: FxHashMap<i64, f64>,
    /// The settlements by id, as indexes into `state.settlements`.
    pub by_id: Option<FxHashMap<i64, usize>>,
}

/// Empty readings.
pub fn create_drawn_readings() -> DrawnReadings {
    DrawnReadings::default()
}

/// Settlement id -> index into `state.settlements` (a later settlement of the same id wins).
fn settlement_index(state: &WorldState) -> FxHashMap<i64, usize> {
    state.settlements.iter().enumerate().map(|(i, s)| (s.id as i64, i)).collect()
}

/// Settlement id -> index into `state.settlements`. With `kept`, the
/// map kept there is taken out (made first if there is none); give it back with
/// [`keep_settlements_by_id`] when done.
pub fn settlements_by_id(state: &WorldState, kept: Option<&mut DrawnReadings>) -> FxHashMap<i64, usize> {
    match kept {
        None => settlement_index(state),
        Some(k) => k.by_id.take().unwrap_or_else(|| settlement_index(state)),
    }
}

/// Puts the map [`settlements_by_id`] took out back into `kept`.
pub fn keep_settlements_by_id(kept: Option<&mut DrawnReadings>, by_id: FxHashMap<i64, usize>) {
    if let Some(k) = kept {
        k.by_id = Some(by_id);
    }
}

#[inline]
pub fn settlement_of<'s>(state: &'s WorldState, by_id: &FxHashMap<i64, usize>, id: i64) -> &'s Settlement {
    &state.settlements[by_id[&id]]
}

/// Metres along `r`'s coordinates.
pub fn coordinate_meters(r: &Route, radius: f64, kept: Option<&mut DrawnReadings>) -> f64 {
    let c: &[f32] = &r.coordinates;
    if let Some(k) = kept.as_ref() {
        if let Some(&had) = k.meters.get(&CoordsRef(c)) {
            return had;
        }
    }
    let m = flat_line_meters(c, radius);
    if let Some(k) = kept {
        k.meters.insert(CoordsKey::of(c), m);
    }
    m
}

/// How far round by rail stations near each other may be.
#[derive(Clone, Copy, Debug)]
pub struct FarRoundLimits {
    pub neighbour_km: f64,
    pub neighbour_detour: f64,
    pub far_km: f64,
    pub far_detour: f64,
    /// A train runs straight on through a station within this, degrees (the drawn-line limit).
    pub through_deg: f64,
    pub major_population: f64,
}

/// Km of route `r`: its set length, else its length as drawn.
pub fn drawn_route_km(r: &Route, radius: f64, kept: Option<&mut DrawnReadings>) -> f64 {
    match r.length_meters {
        Some(lm) => lm / 1000.0,
        None => coordinate_meters(r, radius, kept) / 1000.0,
    }
}

/// For each station, the stations a route joins it to and the route's km.
pub fn rail_links_of(rail: &[&Route], mut km_of: impl FnMut(&Route) -> f64) -> FxHashMap<i32, Vec<(i32, f64)>> {
    let mut links: FxHashMap<i32, Vec<(i32, f64)>> = FxHashMap::default();
    for r in rail {
        let km = km_of(r);
        links.entry(r.from_settlement_id).or_default().push((r.to_settlement_id, km));
        links.entry(r.to_settlement_id).or_default().push((r.from_settlement_id, km));
    }
    links
}

/// Shortest km by rail from station `from` over `links` to each station it reaches, in the order reached.
pub fn rail_km_from(links: &FxHashMap<i32, Vec<(i32, f64)>>, from: i32) -> JsMap<i32, f64> {
    let mut best: JsMap<i32, f64> = js_map();
    best.insert(from, 0.0);
    let mut heap = MinHeap::new();
    heap.push(from as u32, 0.0);
    while let Some((u, _)) = heap.pop() {
        let u = u as i32;
        let d = best[&u];
        for &(v, km) in links.get(&u).into_iter().flatten() {
            if best.get(&v).copied().unwrap_or(f64::INFINITY) > d + km {
                best.insert(v, d + km);
                heap.push(v as u32, d + km);
            }
        }
    }
    best
}
