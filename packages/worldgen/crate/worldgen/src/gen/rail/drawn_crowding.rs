//! Stations crowded by drawn track, bad line ends, and capitals left apart.

use super::drawn_readings::{
    drawn_route_km, has, keep_settlements_by_id, rail_km_from, rail_links_of, settlement_of, settlements_by_id, DrawnFault, DrawnFaults, DrawnLinks,
    DrawnReadings,
};
use super::emit::track_box;
use crate::core::{AdministrativeTier, Route, Settlement, WorldState};
use rustc_hash::{FxHashMap, FxHashSet};
use std::collections::BTreeSet;
use std::f64::consts::PI;

/// Km east and north of a settlement, on the flat.
struct LocalKm {
    lon: f64,
    lat: f64,
    cos: f64,
    rk: f64,
}

impl LocalKm {
    fn xy(&self, lon: f64, lat: f64) -> [f64; 2] {
        [(((lon - self.lon) * PI) / 180.0) * self.rk * self.cos, (((lat - self.lat) * PI) / 180.0) * self.rk]
    }

    /// Whether box `b` (lon/lat least x, greatest x, least y, greatest y) lies clear of `reach_km`.
    fn clear_of(&self, b: &[f64; 4], reach_km: f64) -> bool {
        let (lo, hi) = (self.xy(b[0], b[2]), self.xy(b[1], b[3]));
        let gap = |lo: f64, hi: f64| if lo > 0.0 { lo } else if hi < 0.0 { -hi } else { 0.0 };
        let (gap_x, gap_y) = (gap(lo[0], hi[0]), gap(lo[1], hi[1]));
        gap_x > reach_km || gap_y > reach_km || gap_x * gap_x + gap_y * gap_y > reach_km * reach_km
    }

    /// Adds to `track` the km of `r`'s own (not shared) track within `radius_km`.
    fn add_track_within(&self, track: &mut f64, r: &Route, radius_km: f64) {
        let shared = |i: usize| r.shared_spans.as_ref().is_some_and(|sp| sp.iter().any(|&[a, b]| i >= a.min(b) as usize && i < a.max(b) as usize));
        let co: &[f32] = &r.coordinates;
        let mut i = 0;
        while i + 3 < co.len() {
            let (a, b) = (self.xy(co[i] as f64, co[i + 1] as f64), self.xy(co[i + 2] as f64, co[i + 3] as f64));
            let skip = shared(i / 2);
            i += 2;
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let qa = dx * dx + dy * dy;
            if skip || qa < 1e-12 {
                continue;
            }
            let qb = 2.0 * (a[0] * dx + a[1] * dy);
            let qc = a[0] * a[0] + a[1] * a[1] - radius_km * radius_km;
            let disc = qb * qb - 4.0 * qa * qc;
            if disc <= 0.0 {
                continue;
            }
            let t0 = f64::max(0.0, (-qb - disc.sqrt()) / (2.0 * qa));
            let t1 = f64::min(1.0, (-qb + disc.sqrt()) / (2.0 * qa));
            if t1 > t0 {
                *track += qa.sqrt() * (t1 - t0);
            }
        }
    }
}

/// The rail network's links (made when first needed) and km from each station searched from.
struct RailTree<'r> {
    rail: &'r [&'r Route],
    radius_m: f64,
    links: Option<DrawnLinks>,
    from: FxHashMap<i32, FxHashMap<i32, f64>>,
}

impl RailTree<'_> {
    /// Km of the rail tree (Prim's, by rail) joining stations `inside`, from `inside[0]`.
    fn km(&mut self, inside: &[i32], kept: &mut Option<&mut DrawnReadings>) -> f64 {
        let mut mst = 0.0;
        let mut in_tree: FxHashSet<i32> = FxHashSet::default();
        in_tree.insert(inside[0]);
        let mut best: FxHashMap<i32, f64> = FxHashMap::default();
        let mut last = inside[0];
        while in_tree.len() < inside.len() {
            let (rail, radius_m) = (self.rail, self.radius_m);
            let links = self.links.get_or_insert_with(|| rail_links_of(rail, |r| drawn_route_km(r, radius_m, kept.as_deref_mut())));
            let from_last = self.from.entry(last).or_insert_with(|| rail_km_from(links, last));
            for &id in inside.iter().filter(|id| !in_tree.contains(id)) {
                let v = f64::min(best.get(&id).copied().unwrap_or(f64::INFINITY), from_last.get(&id).copied().unwrap_or(f64::INFINITY));
                best.insert(id, v);
            }
            let mut next: Option<(i32, f64)> = None;
            for &id in inside.iter().filter(|id| !in_tree.contains(id)) {
                if next.is_none_or(|(_, d)| best[&id] < d) {
                    next = Some((id, best[&id]));
                }
            }
            let (id, d) = next.unwrap();
            if d.is_finite() {
                mst += d;
            }
            in_tree.insert(id);
            last = id;
        }
        mst
    }
}

/// Stations around which there is more track than the stations there and their own tracks need: within
/// `radiusKm`, more than `limit` times the rail tree joining the stations inside plus `radiusKm` per
/// track (at least two), as `Crowded(station)`. Track of routes `skip` leaves out is not counted. The
/// reading the rail tests make (junction track density).
pub fn drawn_crowded(
    state: &WorldState,
    rail: &[&Route],
    radius_km: f64,
    limit: f64,
    skip: impl Fn(&Route) -> bool,
    kept: Option<&mut DrawnReadings>,
) -> DrawnFaults {
    crowded_matching(state, rail, radius_km, limit, skip, kept, None)
}

/// Subset of `only` that are still crowded in `rail` (checks only stations in `only`).
pub fn drawn_crowded_remaining(
    state: &WorldState,
    rail: &[&Route],
    radius_km: f64,
    limit: f64,
    skip: impl Fn(&Route) -> bool,
    kept: Option<&mut DrawnReadings>,
    only: &DrawnFaults,
) -> DrawnFaults {
    crowded_matching(state, rail, radius_km, limit, skip, kept, Some(only))
}

fn crowded_matching(
    state: &WorldState,
    rail: &[&Route],
    radius_km: f64,
    limit: f64,
    skip: impl Fn(&Route) -> bool,
    mut kept: Option<&mut DrawnReadings>,
    only: Option<&DrawnFaults>,
) -> DrawnFaults {
    let rk = state.meta.planet_radius_meters / 1000.0;
    let by_id = settlements_by_id(state, kept.as_deref_mut());
    let mut tracks_at: FxHashMap<i32, f64> = FxHashMap::default();
    for id in rail.iter().flat_map(|r| [r.from_settlement_id, r.to_settlement_id]) {
        *tracks_at.entry(id).or_insert(0.0) += 1.0;
    }
    let mut ids: Vec<i32> = tracks_at.keys().copied().collect();
    ids.sort_unstable();
    // Each counted route's box (cached in DrawnReadings): a route clear of a station's circle has no track in it.
    let counted: Vec<(&Route, [f64; 4])> = rail
        .iter()
        .filter(|r| !skip(r))
        .map(|&r| {
            let b = match kept.as_deref_mut() {
                Some(k) => *k.of(&r.coordinates).track_box.get_or_insert_with(|| track_box(&r.coordinates)),
                None => track_box(&r.coordinates),
            };
            (r, b)
        })
        .collect();
    // Clear by a margin, so no piece left out could have counted.
    let reach_km = radius_km * 1.01 + 1.0;
    let mut tree = RailTree { rail, radius_m: state.meta.planet_radius_meters, links: None, from: FxHashMap::default() };
    let mut out = DrawnFaults::new();
    for &cid in &ids {
        if only.is_some_and(|flt| !flt.contains(&DrawnFault::Crowded(cid as u32))) {
            continue;
        }
        let c = settlement_of(state, &by_id, cid as i64);
        let local = LocalKm { lon: c.lon, lat: c.lat, cos: f64::cos((c.lat * PI) / 180.0), rk };
        let inside: Vec<i32> = ids
            .iter()
            .copied()
            .filter(|&id| {
                let s = settlement_of(state, &by_id, id as i64);
                let p = local.xy(s.lon, s.lat);
                (p[0] * p[0] + p[1] * p[1]).sqrt() <= radius_km
            })
            .collect();
        let mut track = 0.0;
        for (r, _) in counted.iter().filter(|(_, b)| !local.clear_of(b, reach_km)) {
            local.add_track_within(&mut track, r, radius_km);
        }
        let mst = tree.km(&inside, &mut kept);
        if track > limit * (mst + radius_km * f64::max(2.0, tracks_at[&cid])) + 1e-6 {
            out.insert(DrawnFault::Crowded(cid as u32));
        }
    }
    keep_settlements_by_id(kept, by_id);
    out
}

/// Ends of lines at a place a line may not end at, reusing a prebuilt settlement index.
pub fn drawn_bad_ends_with_by_id(
    by_id: &FxHashMap<u32, &Settlement>,
    rail: &[&Route],
    ports: &FxHashSet<u32>,
    exporters: &FxHashSet<u32>,
    bulk_line_stations: &FxHashSet<u32>,
) -> DrawnFaults {
    let mut count: FxHashMap<i32, u32> = FxHashMap::with_capacity_and_hasher(rail.len() + 8, Default::default());
    for id in rail.iter().flat_map(|r| [r.from_settlement_id, r.to_settlement_id]) {
        *count.entry(id).or_insert(0) += 1;
    }
    let mut out = DrawnFaults::new();
    for (&id, _) in count.iter().filter(|(_, &n)| n == 1) {
        let Some(&s) = by_id.get(&(id as u32)) else { continue };
        let tier = s.administrative_tier;
        let ok = tier == AdministrativeTier::Capital
            || tier == AdministrativeTier::Provincial
            || has(exporters, id)
            || (has(ports, id) && (tier != AdministrativeTier::None || has(bulk_line_stations, id)));
        if !ok {
            out.insert(DrawnFault::BadEnd(id as u32));
        }
    }
    out
}

/// Ends of lines at a place a line may not end at (not a capital, provincial seat, bulk exporter or port town), as `BadEnd(station)`.
pub fn drawn_bad_ends(
    state: &WorldState,
    rail: &[&Route],
    ports: &FxHashSet<u32>,
    exporters: &FxHashSet<u32>,
    bulk_line_stations: &FxHashSet<u32>,
) -> DrawnFaults {
    let by_id: FxHashMap<u32, &Settlement> = state.settlements.iter().map(|s| (s.id, s)).collect();
    drawn_bad_ends_with_by_id(&by_id, rail, ports, exporters, bulk_line_stations)
}

/// Capitals of bordering polities (`borders`: `(p, q, land)` with p < q) both with rail and on different pieces of the network, reusing `capital_of`.
pub fn drawn_capitals_apart_with_caps(
    capital_of: &FxHashMap<u32, &Settlement>,
    rail: &[&Route],
    borders: &BTreeSet<(u32, u32, i32)>,
    land_of: &[i32],
) -> DrawnFaults {
    let mut parent: FxHashMap<i64, i64> = FxHashMap::with_capacity_and_hasher(rail.len() + 8, Default::default());
    let find = |parent: &mut FxHashMap<i64, i64>, x: i64| -> i64 {
        let mut r = x;
        while let Some(&p) = parent.get(&r).filter(|&&p| p != r) {
            r = p;
        }
        parent.insert(x, r);
        r
    };
    let mut stations: FxHashSet<i64> = FxHashSet::with_capacity_and_hasher(rail.len() + 8, Default::default());
    for r in rail {
        let (from, to) = (r.from_settlement_id as i64, r.to_settlement_id as i64);
        stations.extend([from, to]);
        let (a, b) = (find(&mut parent, from), find(&mut parent, to));
        if a != b {
            parent.insert(a, b);
        }
    }
    let mut out = DrawnFaults::new();
    for &(p, q, land) in borders {
        let (Some(&a), Some(&b)) = (capital_of.get(&p), capital_of.get(&q)) else { continue };
        let on_land = |s: &Settlement| land_of[s.cell_id as usize] == land && stations.contains(&(s.id as i64));
        if on_land(a) && on_land(b) && find(&mut parent, a.id as i64) != find(&mut parent, b.id as i64) {
            out.insert(DrawnFault::Apart(a.id, b.id));
        }
    }
    out
}

/// Capitals of bordering polities (`borders`: `(p, q, land)` with p < q) both with rail and on different pieces of the network, as `Apart(a, b)`.
pub fn drawn_capitals_apart(state: &WorldState, rail: &[&Route], borders: &BTreeSet<(u32, u32, i32)>, land_of: &[i32]) -> DrawnFaults {
    let capital_of: FxHashMap<u32, &Settlement> =
        state.settlements.iter().filter(|s| s.administrative_tier == AdministrativeTier::Capital).map(|s| (s.polity_id, s)).collect();
    drawn_capitals_apart_with_caps(&capital_of, rail, borders, land_of)
}
