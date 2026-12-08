//! Port of packages/generator/src/rail/plan-crowding.ts.
//!
//! Whether a line runs side by side with another or crowds a station.

use rustc_hash::{FxHashMap, FxHashSet};

use crate::gen::det_math::{det_atan2, det_cos};
use crate::gen::rail::plan::Plan;
use crate::gen::rail::plan_economy::{rail_meters_over, RailLinks};
use crate::gen::rail::rules::{RAILWAY_ENGINEERING_RULES, RAIL_PLAN_RULES};
use fmg_js::num::{number_to_string, to_fixed};
use std::f64::consts::PI;

/// `planCrowding`'s part.
#[derive(Default)]
pub struct PlanCrowding {
    /// `end>station` as `(end, station)`: whether a line can reach the station from that end at all.
    pub reachable_ahead: FxHashMap<(u32, u32), bool>,
    /// `ringsAreNoJourney.now`.
    pub rings_are_no_journey: bool,
}

impl<'a> Plan<'a> {
    /// `planCrowding(worldPart, economyPart, callsPart, corridorPart, routeLinePart)`.
    pub fn plan_crowding(&mut self) {
        self.crowding = PlanCrowding::default();
    }

    /// `sideBySideOk(path, links)`: no two stretches out of one station run to places within sideBySideDeg of each other.
    /// `links: None` is the TS default `railLinks(splitAtStations(path))`.
    pub fn side_by_side_ok(&mut self, path: &[u32], links: Option<&RailLinks>) -> bool {
        let own;
        let links = match links {
            Some(l) => l,
            None => {
                own = self.rail_links(&self.world.split_at_stations(path));
                &own
            }
        };
        for me in self.stops_on(path) {
            let cos_lat = det_cos((me.lat * PI) / 180.0);
            let degs: Vec<f64> = links
                .get(&me.id)
                .map(|list| {
                    list.iter()
                        .map(|&(o, _)| {
                            let t = self.world.settlement_by_id[&o];
                            (det_atan2(t.lat - me.lat, (t.lon - me.lon) * cos_lat) * 180.0) / PI
                        })
                        .collect()
                })
                .unwrap_or_default();
            for i in 0..degs.len() {
                for j in i + 1..degs.len() {
                    let mut d = (degs[i] - degs[j]).abs() % 360.0;
                    if d > 180.0 {
                        d = 360.0 - d;
                    }
                    if d < RAILWAY_ENGINEERING_RULES.side_by_side_deg {
                        self.corridor.neighbours_why = format!("two stretches out of {} {}° apart", me.name, to_fixed(d, 0));
                        return false;
                    }
                }
            }
        }
        true
    }

    /// `densityOk(path, links)`: within densityKm of every station on `path`, the track is at most
    /// densityLimit times what the stations there need. `links: None` is the TS default.
    pub fn density_ok(&mut self, path: &[u32], links: Option<&RailLinks>) -> bool {
        let own;
        let links = match links {
            Some(l) => l,
            None => {
                own = self.rail_links(&self.world.split_at_stations(path));
                &own
            }
        };
        let w = &self.world;
        let r = w.r;
        let radius = RAIL_PLAN_RULES.density_km * 1000.0;
        let path_segs = w.split_ranges_at_stations(path);
        let station_ids: Vec<u32> = links.keys().copied().collect();
        // A stretch whose box lies clear of the circle by this much has no track in it.
        let clear = radius * 1.01 + 1.0;
        let node_lon = &w.nodes.lon;
        let node_lat = &w.nodes.lat;
        for c in self.stops_on(path) {
            let cos_lat = det_cos((c.lat * PI) / 180.0);
            let c_lon = c.lon;
            let c_lat = c.lat;
            let x_of = |lon: f64| ((lon - c_lon) * PI) / 180.0 * r * cos_lat;
            let y_of = |lat: f64| ((lat - c_lat) * PI) / 180.0 * r;
            let mut inside: Vec<u32> = station_ids.iter().copied().filter(|id| w.dist(w.settlement_by_id[id], c) <= radius).collect();
            fmg_js::sort::v8_sort_copy(&mut inside, |a, b| a as f64 - b as f64);
            let mut track = 0.0;
            let mut add_track_of = |seg: &[u32]| {
                if seg.len() < 2 {
                    return;
                }
                let mut ax = x_of(node_lon[seg[0] as usize]);
                let mut ay = y_of(node_lat[seg[0] as usize]);
                for i in 0..seg.len() - 1 {
                    let bx = x_of(node_lon[seg[i + 1] as usize]);
                    let by = y_of(node_lat[seg[i + 1] as usize]);
                    let dx = bx - ax;
                    let dy = by - ay;
                    let qa = dx * dx + dy * dy;
                    if qa >= 1e-6 {
                        let qb = 2.0 * (ax * dx + ay * dy);
                        let qc = ax * ax + ay * ay - radius * radius;
                        let disc = qb * qb - 4.0 * qa * qc;
                        if disc > 0.0 {
                            let t0 = fmg_js::max(0.0, (-qb - disc.sqrt()) / (2.0 * qa));
                            let t1 = fmg_js::min(1.0, (-qb + disc.sqrt()) / (2.0 * qa));
                            if t1 > t0 {
                                track += qa.sqrt() * (t1 - t0);
                            }
                        }
                    }
                    ax = bx;
                    ay = by;
                }
            };
            // The stretches as planned, then the path's own.
            for ch in &w.chain_list {
                let bx = match ch.bbox.get() {
                    Some(b) => b,
                    None => {
                        let mut b = [f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY];
                        for &cell in &ch.chain {
                            let lon = node_lon[cell as usize];
                            let lat = node_lat[cell as usize];
                            if lon < b[0] {
                                b[0] = lon;
                            }
                            if lon > b[1] {
                                b[1] = lon;
                            }
                            if lat < b[2] {
                                b[2] = lat;
                            }
                            if lat > b[3] {
                                b[3] = lat;
                            }
                        }
                        ch.bbox.set(Some(b));
                        b
                    }
                };
                if x_of(bx[0]) > clear || x_of(bx[1]) < -clear || y_of(bx[2]) > clear || y_of(bx[3]) < -clear {
                    continue;
                }
                add_track_of(&ch.chain);
            }
            for &(lo, hi) in &path_segs {
                add_track_of(&path[lo..=hi]);
            }
            let mut mst = 0.0;
            let first = inside.first().copied().unwrap_or(c.id);
            let mut in_tree: FxHashSet<u32> = FxHashSet::default();
            in_tree.insert(first);
            let mut best: FxHashMap<u32, f64> = FxHashMap::default();
            let mut last = first;
            while in_tree.len() < inside.len() {
                let from = rail_meters_over(links, last).meters;
                for &id in &inside {
                    if !in_tree.contains(&id) {
                        let b = fmg_js::min(
                            best.get(&id).copied().unwrap_or(f64::INFINITY),
                            from.get(&id).copied().unwrap_or(f64::INFINITY),
                        );
                        best.insert(id, b);
                    }
                }
                let mut next: i64 = -1;
                let mut d = f64::INFINITY;
                for &id in &inside {
                    if !in_tree.contains(&id) && (next < 0 || best[&id] < d) {
                        next = id as i64;
                        d = best[&id];
                    }
                }
                if d.is_finite() {
                    mst += d;
                }
                in_tree.insert(next as u32);
                last = next as u32;
            }
            let tracks = links.get(&c.id).map_or(0, |l| l.len());
            if track > RAIL_PLAN_RULES.density_limit * (mst + radius * fmg_js::max(2.0, tracks as f64)) + 1.0 {
                let why = format!(
                    "{} km of track within {} km of {}",
                    number_to_string(fmg_js::round(track / 1000.0)),
                    number_to_string(RAIL_PLAN_RULES.density_km),
                    c.name
                );
                self.corridor.neighbours_why = why;
                return false;
            }
        }
        true
    }

    /// `sideToward(station, other)`: the side of `station` a stretch to neighbour `other` leaves by (0 when it has no axis).
    pub fn side_toward(&self, station: u32, other: u32) -> i32 {
        let s = self.world.settlement_by_id[&station];
        let Some(chain) = self.world.chain_of(station, other) else { return 0 };
        self.world.rail_graph.side_of(s.cell_id, if station < other { chain[1] } else { chain[chain.len() - 2] })
    }
}
