//! Whether a line runs side by side with another or crowds a station.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::core::Settlement;
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_economy::{RailLinks, RailMetersSearch};
use crate::gen::rail::plan_world::Chain;
use crate::gen::rail::rules::{RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use std::f64::consts::PI;

/// The crowding part.
#[derive(Default)]
pub struct PlanCrowding {
    /// By `(end, station)`: whether a line can reach the station from that end at all.
    pub reachable_ahead: FxHashMap<(u32, u32), bool>,
    /// Whether rings count as no journey (while seats and branches are joined).
    pub rings_are_no_journey: bool,
    /// Reusable Dijkstra scratch for `ring_closed_by` and `density_ok`.
    pub(crate) meters_search: RailMetersSearch,
}

/// A circle of `radius` m around a place, on a local flat projection (m east and north of it).
struct Circle {
    lon: f64,
    lat: f64,
    cos_lat: f64,
    r: f64,
    radius: f64,
}

impl Circle {
    fn x_of(&self, lon: f64) -> f64 {
        ((lon - self.lon) * PI) / 180.0 * self.r * self.cos_lat
    }

    fn y_of(&self, lat: f64) -> f64 {
        ((lat - self.lat) * PI) / 180.0 * self.r
    }

    /// Adds to `track` the metres of the polyline through cells `seg` (at `lon`/`lat`) inside the circle.
    fn add_track_of(&self, seg: &[u32], lon: &[f64], lat: &[f64], track: &mut f64) {
        if seg.len() < 2 {
            return;
        }
        let (mut ax, mut ay) = (self.x_of(lon[seg[0] as usize]), self.y_of(lat[seg[0] as usize]));
        for &c in &seg[1..] {
            let (bx, by) = (self.x_of(lon[c as usize]), self.y_of(lat[c as usize]));
            let (dx, dy) = (bx - ax, by - ay);
            let qa = dx * dx + dy * dy;
            if qa >= 1e-6 {
                let qb = 2.0 * (ax * dx + ay * dy);
                let qc = ax * ax + ay * ay - self.radius * self.radius;
                let disc = qb * qb - 4.0 * qa * qc;
                if disc > 0.0 {
                    let t0 = f64::max(0.0, (-qb - disc.sqrt()) / (2.0 * qa));
                    let t1 = f64::min(1.0, (-qb + disc.sqrt()) / (2.0 * qa));
                    if t1 > t0 {
                        *track += qa.sqrt() * (t1 - t0);
                    }
                }
            }
            (ax, ay) = (bx, by);
        }
    }

    /// Whether the box `[min lon, max lon, min lat, max lat]` lies clear of the circle (by a margin).
    fn clear_of(&self, b: [f64; 4]) -> bool {
        let clear = self.radius * 1.01 + 1.0;
        self.x_of(b[0]) > clear || self.x_of(b[1]) < -clear || self.y_of(b[2]) > clear || self.y_of(b[3]) < -clear
    }
}

/// A chain's box: least and greatest lon, least and greatest lat of its cells (kept on the chain).
fn chain_bbox(ch: &Chain, lon: &[f64], lat: &[f64]) -> [f64; 4] {
    if let Some(b) = ch.bbox.get() {
        return b;
    }
    let mut b = [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY];
    for &cell in &ch.chain {
        let (x, y) = (lon[cell as usize], lat[cell as usize]);
        if x < b[0] {
            b[0] = x;
        }
        if x > b[1] {
            b[1] = x;
        }
        if y < b[2] {
            b[2] = y;
        }
        if y > b[3] {
            b[3] = y;
        }
    }
    ch.bbox.set(Some(b));
    b
}

/// The metres by rail of a tree joining the stations `inside` (grown from the first, or from `own` with none).
fn tree_meters(links: &RailLinks, inside: &[u32], own: u32, search: &mut RailMetersSearch) -> f64 {
    let first = inside.first().copied().unwrap_or(own);
    let mut in_tree: FxHashSet<u32> = FxHashSet::default();
    in_tree.insert(first);
    let mut best: FxHashMap<u32, f64> = FxHashMap::default();
    let (mut mst, mut last) = (0.0, first);
    while in_tree.len() < inside.len() {
        search.run(links, last);
        let from = &search.found.meters;
        for &id in inside.iter().filter(|id| !in_tree.contains(id)) {
            let b = f64::min(best.get(&id).copied().unwrap_or(f64::INFINITY), from.get(&id).copied().unwrap_or(f64::INFINITY));
            best.insert(id, b);
        }
        let mut next: Option<u32> = None;
        let mut d = f64::INFINITY;
        for &id in inside.iter().filter(|id| !in_tree.contains(id)) {
            if next.is_none() || best[&id] < d {
                next = Some(id);
                d = best[&id];
            }
        }
        if d.is_finite() {
            mst += d;
        }
        last = next.unwrap();
        in_tree.insert(last);
    }
    mst
}

impl<'a> Plan<'a> {
    /// No two stretches of `links` out of one station on `path` run to places within the
    /// side-by-side angle of each other.
    pub fn side_by_side_ok(&mut self, path: &[u32], links: &RailLinks) -> bool {
        for me in self.stops_on(path) {
            let cos_lat = f64::cos((me.lat * PI) / 180.0);
            let degs: Vec<f64> = links
                .of(me.id)
                .map(|(o, _)| {
                    let t = self.world.settlement_by_id[&o];
                    (f64::atan2(t.lat - me.lat, (t.lon - me.lon) * cos_lat) * 180.0) / PI
                })
                .collect();
            for i in 0..degs.len() {
                for j in i + 1..degs.len() {
                    let mut d = (degs[i] - degs[j]).abs() % 360.0;
                    if d > 180.0 {
                        d = 360.0 - d;
                    }
                    if d < RAILWAY_ENGINEERING_RULES.side_by_side_deg {
                        self.corridor.neighbours_why = format!("two stretches out of {} {d:.0}° apart", me.name);
                        return false;
                    }
                }
            }
        }
        true
    }

    /// Within the density radius of every station on `path`, the track (laid, and `path`'s own)
    /// is at most the density limit times what the stations there need.
    pub fn density_ok(&mut self, path: &[u32], links: &RailLinks) -> bool {
        let radius = RAIL_PLAN_RULES.density_km * 1000.0;
        let station_ids: Vec<u32> = links.stations();
        for c in self.stops_on(path) {
            let w = &self.world;
            // In id order (the links are ordered by station id).
            let inside: Vec<u32> = station_ids.iter().copied().filter(|id| w.dist(w.settlement_by_id[id], c) <= radius).collect();
            let track = self.track_near(c, radius, path);
            let mst = tree_meters(links, &inside, c.id, &mut self.crowding.meters_search);
            let tracks = links.count(c.id);
            if track > RAIL_PLAN_RULES.density_limit * (mst + radius * f64::max(2.0, tracks as f64)) + 1.0 {
                let km = (track / 1000.0).round() as i64;
                self.corridor.neighbours_why = format!("{km} km of track within {} km of {}", RAIL_PLAN_RULES.density_km, c.name);
                return false;
            }
        }
        true
    }

    /// Metres of track within `radius` of `c`: the stretches as planned, then `path`'s own.
    fn track_near(&self, c: &Settlement, radius: f64, path: &[u32]) -> f64 {
        let w = &self.world;
        let circle = Circle { lon: c.lon, lat: c.lat, cos_lat: f64::cos((c.lat * PI) / 180.0), r: w.r, radius };
        let (lon, lat) = (&w.nodes.lon, &w.nodes.lat);
        let mut track = 0.0;
        for ch in &w.chain_list {
            if !circle.clear_of(chain_bbox(ch, lon, lat)) {
                circle.add_track_of(&ch.chain, lon, lat, &mut track);
            }
        }
        for (lo, hi) in w.split_ranges_at_stations(path) {
            circle.add_track_of(&path[lo..=hi], lon, lat, &mut track);
        }
        track
    }

    /// The side of `station` a stretch to neighbour `other` leaves by (0 when it has no axis).
    pub fn side_toward(&self, station: u32, other: u32) -> i32 {
        let s = self.world.settlement_by_id[&station];
        let Some(chain) = self.world.chain_of(station, other) else { return 0 };
        self.world.rail_graph.side_of(s.cell_id, if station < other { chain[1] } else { chain[chain.len() - 2] })
    }
}
