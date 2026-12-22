//! What is read once of each drawn route and kept for the checks, and the helpers the drawn
//! readings share.
//!
//! Readings are kept by the contents (bits) of a route's coordinates: every reading kept is a pure
//! function of them (and of the planet radius, which does not change).

use crate::core::geo::{flat_line_meters, lon_lat_to_mercator_normalized};
use crate::core::{Route, Settlement, WorldState};
use crate::gen::min_heap::MinHeap;
use rustc_hash::{FxHashMap, FxHashSet};

/// A rule the drawn network breaks, as the checks between plans read it (settlement ids).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum DrawnFault {
    /// Stations `.0 < .1` a train links only far round.
    FarRound(u32, u32),
    /// Line end `.0` stops short of station `.1`.
    StopShort(u32, u32),
    /// More track around the station than its stations and tracks need.
    Crowded(u32),
    /// A line ends at a place no line may end at.
    BadEnd(u32),
    /// The capitals `.0` and `.1` of bordering polities are on different pieces of the network.
    Apart(u32, u32),
    /// The stretch between stations `.0 < .1` (idle, winding, or crowding a station).
    Stretch(u32, u32),
    /// Place `.0` (under 5,000) ends a line while seat `.1` of its polity has no rail.
    PassedSeat(u32, u32),
}

/// The faults of a drawn network, in order.
pub type DrawnFaults = std::collections::BTreeSet<DrawnFault>;

/// Whether settlement `id` is in `set`.
#[inline]
pub fn has(set: &FxHashSet<u32>, id: i32) -> bool {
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

/// What is read once of one route's coordinates.
#[derive(Clone, Copy, Debug, Default)]
pub struct RouteReading {
    /// Metres along the coordinates.
    pub meters: Option<f64>,
    /// Kilometres along them, summed piece by piece in km.
    pub km_by_piece: Option<f64>,
    /// The tangents at the two ends (from end, to end).
    pub tangents: Option<[[f64; 2]; 2]>,
    /// Bounding box `[min_lon, max_lon, min_lat, max_lat]` of the coordinates.
    pub track_box: Option<[f64; 4]>,
}

/// What the readings work out about routes and settlements that does not change
/// while both stay as they are, kept from one reading to the next. Whoever makes one must drop it
/// before any settlement's place changes (the planner makes one for the plans of one network).
#[derive(Debug, Default)]
pub struct DrawnReadings {
    /// The readings of each route, by the bits of its coordinates.
    by_coords: FxHashMap<Box<[u32]>, RouteReading>,
    /// The coordinates looked up last, as bits.
    key: Vec<u32>,
    /// The settlements by id, as indexes into `state.settlements`.
    pub by_id: Option<FxHashMap<i64, usize>>,
}

impl DrawnReadings {
    /// The readings kept of coordinates `c` (none yet the first time they are asked for).
    pub fn of(&mut self, c: &[f32]) -> &mut RouteReading {
        self.key.clear();
        self.key.extend(c.iter().map(|x| x.to_bits()));
        if !self.by_coords.contains_key(self.key.as_slice()) {
            self.by_coords.insert(self.key.as_slice().into(), RouteReading::default());
        }
        self.by_coords.get_mut(self.key.as_slice()).expect("inserted above")
    }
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
    match kept {
        None => flat_line_meters(c, radius),
        Some(k) => *k.of(c).meters.get_or_insert_with(|| flat_line_meters(c, radius)),
    }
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

/// For each station, the stations a route joins it to and the route's km, in route order: one
/// list for every station, read through `get`.
pub struct DrawnLinks {
    /// Station id -> where its links start in `flat`, and how many there are.
    at: FxHashMap<i32, (u32, u32)>,
    flat: Vec<(i32, f64)>,
}

impl DrawnLinks {
    /// The stations a route joins station `id` to, and the routes' km.
    pub fn get(&self, id: &i32) -> Option<&[(i32, f64)]> {
        self.at.get(id).map(|&(start, n)| &self.flat[start as usize..(start + n) as usize])
    }
}

/// For each station, the stations a route joins it to and the route's km.
pub fn rail_links_of(rail: &[&Route], mut km_of: impl FnMut(&Route) -> f64) -> DrawnLinks {
    let kms: Vec<f64> = rail.iter().map(|r| km_of(r)).collect();
    let mut at: FxHashMap<i32, (u32, u32)> = FxHashMap::default();
    for r in rail {
        for id in [r.from_settlement_id, r.to_settlement_id] {
            at.entry(id).or_insert((0, 0)).1 += 1;
        }
    }
    // Each station's room; the stations' places in `flat` do not change the order of their links.
    let mut next = 0;
    for v in at.values_mut() {
        let n = v.1;
        *v = (next, 0);
        next += n;
    }
    let mut flat = vec![(0, 0.0); next as usize];
    for (r, &km) in rail.iter().zip(&kms) {
        for (a, b) in [(r.from_settlement_id, r.to_settlement_id), (r.to_settlement_id, r.from_settlement_id)] {
            let e = at.get_mut(&a).expect("counted above");
            flat[(e.0 + e.1) as usize] = (b, km);
            e.1 += 1;
        }
    }
    DrawnLinks { at, flat }
}

/// Shortest km by rail from station `from` over `links` to each station it reaches.
pub fn rail_km_from(links: &DrawnLinks, from: i32) -> FxHashMap<i32, f64> {
    let mut best: FxHashMap<i32, f64> = FxHashMap::default();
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
