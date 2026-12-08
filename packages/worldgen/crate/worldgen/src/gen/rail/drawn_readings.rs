//! Port of packages/generator/src/rail/drawn-readings.ts.
//!
//! What is read once of each drawn route and kept for the checks.
//!
//! The TS keeps its readings in `WeakMap`s keyed by the identity of a route's `coordinates` array.
//! Every reading kept is a pure function of the coordinates' values (and of the planet radius, which
//! does not change), so the port keys them by the coordinates' contents (their bits) instead: a hit
//! gives exactly what recomputing would, as an identity hit does in the TS.

use crate::core::{Route, Settlement, WorldState};
use crate::gen::det_geo::{haversine_meters, lon_lat_to_mercator_normalized};
use fmg_js::collections::JsSet;
use fmg_js::JsMap;
use indexmap::Equivalent;
use rustc_hash::{FxHashMap, FxHashSet};
use std::hash::{Hash, Hasher};

/// `ReadonlySet<number>` of settlement ids, as the drawn readings take them (a Set read only by `has`).
pub trait IdSet {
    fn has(&self, id: i64) -> bool;
}

impl IdSet for JsSet<u32> {
    fn has(&self, id: i64) -> bool {
        id >= 0 && id <= u32::MAX as i64 && self.contains(&(id as u32))
    }
}

impl IdSet for FxHashSet<u32> {
    fn has(&self, id: i64) -> bool {
        id >= 0 && id <= u32::MAX as i64 && self.contains(&(id as u32))
    }
}

impl IdSet for JsSet<i32> {
    fn has(&self, id: i64) -> bool {
        id >= i32::MIN as i64 && id <= i32::MAX as i64 && self.contains(&(id as i32))
    }
}

impl IdSet for FxHashSet<i32> {
    fn has(&self, id: i64) -> bool {
        id >= i32::MIN as i64 && id <= i32::MAX as i64 && self.contains(&(id as i32))
    }
}

/// Unit tangent of `route` at `stationId` as drawn, pointing away from the station (Mercator).
pub fn tangent_at(route: &Route, station_id: i32) -> [f64; 2] {
    tangent_of_coords(&route.coordinates, route.from_settlement_id == station_id)
}

/// `tangentAt` on coordinates `c`, read from the start (`fwd`) or from the end.
pub fn tangent_of_coords(c: &[f32], fwd: bool) -> [f64; 2] {
    let n = c.len() / 2;
    let at = |k: usize| -> [f64; 2] {
        let i = if fwd { k } else { n - 1 - k };
        lon_lat_to_mercator_normalized(c[2 * i] as f64, c[2 * i + 1] as f64)
    };
    let [x0, y0] = at(0);
    for k in 1..n {
        let [x, y] = at(k);
        let len = (fmg_js::math::pow(x - x0, 2.0) + fmg_js::math::pow(y - y0, 2.0)).sqrt();
        if len > 1e-9 {
            return [(x - x0) / len, (y - y0) / len];
        }
    }
    [0.0, 0.0]
}

/// `Track`: a route out of a station (see drawn-far-round). `route` is the index of the route in the
/// list read; `next` is the index (in the station map) of the tracks at `to`.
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

/// `DrawnReadings`: what the readings work out about routes and settlements that does not change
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

/// `createDrawnReadings()`.
pub fn create_drawn_readings() -> DrawnReadings {
    DrawnReadings::default()
}

/// `new Map(state.settlements.map((s) => [s.id, s]))`, as indexes (a later settlement of the same id wins).
fn settlement_index(state: &WorldState) -> FxHashMap<i64, usize> {
    let mut m = FxHashMap::default();
    for (i, s) in state.settlements.iter().enumerate() {
        m.insert(s.id as i64, i);
    }
    m
}

/// `settlementsById(state, kept)`: settlement id -> index into `state.settlements`. With `kept`, the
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

/// `byId.get(id)!`.
#[inline]
pub fn settlement_of<'s>(state: &'s WorldState, by_id: &FxHashMap<i64, usize>, id: i64) -> &'s Settlement {
    &state.settlements[by_id[&id]]
}

/// `coordinateMeters(r, R, kept)`: metres along `r`'s coordinates.
pub fn coordinate_meters(r: &Route, radius: f64, kept: Option<&mut DrawnReadings>) -> f64 {
    let c: &[f32] = &r.coordinates;
    if let Some(k) = kept.as_ref() {
        if let Some(&had) = k.meters.get(&CoordsRef(c)) {
            return had;
        }
    }
    let mut m = 0.0;
    let mut i = 2;
    while i < c.len() {
        m += haversine_meters(c[i - 2] as f64, c[i - 1] as f64, c[i] as f64, c[i + 1] as f64, radius);
        i += 2;
    }
    if let Some(k) = kept {
        k.meters.insert(CoordsKey::of(c), m);
    }
    m
}

/// `FarRoundLimits`.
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
