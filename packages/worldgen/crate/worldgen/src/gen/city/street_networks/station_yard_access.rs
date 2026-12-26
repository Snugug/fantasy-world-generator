//! Connects rail goods-yard cart roads to adjacent streets, rebuilds cut raw lines, and drops orphaned crossings.

use rustc_hash::FxHashSet;

use super::hub_avenues_and_crossings::CarriedStreet;
use super::station_street_cut::CutLineState;
use super::street_line_emitter::raw_line;
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

/// Candidate entrance connecting a goods-yard cart road point `e` to street point `q` at distance `d`.
#[derive(Clone, Copy)]
struct Entrance {
    e: Pt,
    q: Pt,
    d: f64,
}

impl CutLineState<'_, '_> {
    /// Finds the shortest clear street connection from any candidate start point on a yard road.
    fn find_entrance(&self, starts: &[Pt], yr_width_m: f64, max_d: f64, across_main: bool) -> Option<Entrance> {
        let mut best: Option<Entrance> = None;
        for &e in starts {
            for &l in self.targets.iter().chain(self.links.iter()) {
                let line = &self.lines[l];
                if self.dropped.contains(&l) || self.is_yard.contains(&l) || line.tier == CityStreetTier::Bridge {
                    continue;
                }
                for i in 0..line.pts.len().saturating_sub(1) {
                    let a = line.pts[i];
                    let b = line.pts[i + 1];
                    let dx = b[0] - a[0];
                    let dy = b[1] - a[1];
                    let l2 = dx * dx + dy * dy;
                    let t =
                        if l2 > 1e-9 { crate::math::clamp_nan_hi(((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2, 0.0, 1.0) } else { 0.0 };
                    let q: Pt = [a[0] + dx * t, a[1] + dy * t];
                    let d = crate::math::len2(q[0] - e[0], q[1] - e[1]);
                    // A street already meets the cart road.
                    if d < 3.0 {
                        return Some(Entrance { e, q, d: 0.0 });
                    }
                    if d <= max_d && best.is_none_or(|b| d < b.d) && self.yard_way(e, q, yr_width_m / 2.0, across_main) {
                        best = Some(Entrance { e, q, d });
                    }
                }
            }
        }
        best
    }

    /// Whether a point lies within `reach_sq` of a track polyline.
    fn near_track(pts: &[Pt], x: f64, y: f64, reach_sq: f64) -> bool {
        for i in 0..pts.len().saturating_sub(1) {
            if dist_point_to_segment_sq(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) < reach_sq {
                return true;
            }
        }
        false
    }

    /// Candidate start points along cart road `yr`: both ends plus interior samples every 10 m.
    fn yard_road_starts(&self, yr: usize) -> Vec<Pt> {
        let pts = &self.lines[yr].pts;
        let mut starts: Vec<Pt> = vec![pts[0], pts[pts.len() - 1]];
        for i in 0..pts.len().saturating_sub(1) {
            let a = pts[i];
            let b = pts[i + 1];
            let n = f64::max(1.0, (crate::math::len2(b[0] - a[0], b[1] - a[1]) / 10.0).ceil());
            let mut k = 1.0;
            while k < n {
                starts.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
                k += 1.0;
            }
        }
        starts
    }

    /// Distance span `(t0, t1)` along `e -> q` where the connector overlaps station track ground.
    fn track_ground_span(&self, e: Pt, u: Pt, d: f64, reach_sq: f64) -> (f64, f64) {
        let station = self.station;
        let [ux, uy] = u;
        let mut t0 = f64::INFINITY;
        let mut t1 = f64::NEG_INFINITY;
        let mut t = 0.0;
        while t <= d {
            let x = e[0] + ux * t;
            let y = e[1] + uy * t;
            let on_track = station
                .tracks
                .iter()
                .enumerate()
                .any(|(ti, tr)| !self.is_freight_track(ti) && Self::near_track(&tr.pts, x, y, reach_sq));
            if on_track {
                t0 = f64::min(t0, t);
                t1 = f64::max(t1, t);
            }
            t += 0.5;
        }
        (t0, t1)
    }

    /// Whether the connector passes over a running line at a double-track station end.
    fn passes_over_double_track(&self, e: Pt, u: Pt, t0: f64, t1: f64) -> bool {
        let station = self.station;
        let [ux, uy] = u;
        let mut over_double = false;
        let mut t = t0;
        while t <= t1 && !over_double {
            let x = e[0] + ux * t;
            let y = e[1] + uy * t;
            if self.double_track_toward([x, y]) {
                over_double = self.main_tracks.iter().any(|&ti| Self::near_track(&station.tracks[ti].pts, x, y, 4.0));
            }
            t += 0.5;
        }
        over_double
    }

    /// Connects goods-yard cart road `yr` to the nearest street and emits any track crossing needed.
    fn enter_yard_road(&mut self, yr: usize) {
        let station = self.station;
        let block_m = self.block_m;
        let (yr_tier, yr_width_m) = (self.lines[yr].tier, self.lines[yr].width_m);
        let starts = self.yard_road_starts(yr);
        let best = self
            .find_entrance(&starts, yr_width_m, 2.0 * block_m, false)
            .or_else(|| self.find_entrance(&starts, yr_width_m, f64::INFINITY, true));
        let Some(best) = best else { return };
        if best.d == 0.0 {
            return;
        }
        let over: Pt =
            [best.q[0] + ((best.q[0] - best.e[0]) / best.d) * 1.0, best.q[1] + ((best.q[1] - best.e[1]) / best.d) * 1.0];
        let link_id = self.lines.len();
        self.lines.push(raw_line(yr_tier, vec![best.e, if best.d < 4.0 { over } else { best.q }], yr_width_m));
        self.links.push(link_id);
        // Over the tracks it crosses: a bridge where it crosses a running line at a double-track end, else on the level.
        let ux = (best.q[0] - best.e[0]) / best.d;
        let uy = (best.q[1] - best.e[1]) / best.d;
        let rails = self.rails_between(best.e, best.q);
        let on_main = |at: Pt| -> bool {
            self.main_tracks.iter().any(|&ti| Self::near_track(&station.tracks[ti].pts, at[0], at[1], 0.01))
        };
        let bridge = rails.iter().any(|r| on_main(r.at) && self.double_track_toward(r.at));
        // From where the road first comes onto a track's ground to where it leaves the last.
        let reach_sq = f64::powf(2.0 + yr_width_m / 2.0 + 0.5, 2.0);
        let (mut t0, mut t1) = self.track_ground_span(best.e, [ux, uy], best.d, reach_sq);
        if t1 < t0 {
            return;
        }
        t0 = f64::max(0.0, t0 - 0.5);
        t1 = f64::min(best.d, t1 + 0.5);
        // A bridge too where the road passes over a running line at a double-track end without cutting a rail of it.
        let over_double = bridge || self.passes_over_double_track(best.e, [ux, uy], t0, t1);
        self.net.add_crossing(
            self.ctx,
            [best.e[0] + ux * t0, best.e[1] + uy * t0],
            [best.e[0] + ux * t1, best.e[1] + uy * t1],
            CarriedStreet { tier: yr_tier, width_m: yr_width_m },
            over_double,
            &rails,
        );
    }

    /// Rebuilds `net.raw_lines` from kept `out` and `links` entries, excluding dropped stubs.
    fn rebuild_raw_lines(&mut self) {
        let mut raw_lines = Vec::with_capacity(self.out.len() + self.links.len());
        let mut yard_raw: Vec<usize> = Vec::new();
        for &l in self.out.iter().chain(self.links.iter()) {
            if self.dropped.contains(&l) {
                continue;
            }
            if self.is_yard.contains(&l) {
                yard_raw.push(raw_lines.len());
            }
            raw_lines.push(self.lines[l].clone());
        }
        self.net.raw_lines = raw_lines;
        self.net.yard_raw = yard_raw;
        self.net.bridge_of_raw.clear();
    }

    /// Removes station rail crossings whose underlying street was dropped or trimmed away.
    fn drop_orphaned_crossings(&mut self) {
        let sb = self.sb;
        let pad_b = 40.0;
        let mut segs_near: Vec<[f64; 4]> = Vec::new();
        for l in &self.net.raw_lines {
            if l.tier == CityStreetTier::RailSpur {
                continue;
            }
            for i in 0..l.pts.len().saturating_sub(1) {
                let a = l.pts[i];
                let b = l.pts[i + 1];
                if f64::max(a[0], b[0]) < sb[0] - pad_b || f64::min(a[0], b[0]) > sb[2] + pad_b {
                    continue;
                }
                if f64::max(a[1], b[1]) < sb[1] - pad_b || f64::min(a[1], b[1]) > sb[3] + pad_b {
                    continue;
                }
                segs_near.push([a[0], a[1], b[0], b[1]]);
            }
        }
        let on_street = |p: Pt| -> bool { segs_near.iter().any(|g| dist_point_to_segment_sq(p[0], p[1], g[0], g[1], g[2], g[3]) < 1.0) };
        let mut gone: FxHashSet<usize> = FxHashSet::default();
        for c in &self.net.crossing_ends {
            if !on_street([(c.from[0] + c.to[0]) / 2.0, (c.from[1] + c.to[1]) / 2.0]) {
                gone.extend(c.lines.iter().copied());
            }
        }
        if !gone.is_empty() {
            let keep: Vec<_> = std::mem::take(&mut self.net.crossings)
                .into_iter()
                .enumerate()
                .filter(|(i, _)| !gone.contains(i))
                .map(|(_, l)| l)
                .collect();
            self.net.crossings = keep;
        }
    }

    /// Links goods-yard cart roads to adjacent streets, rebuilds `raw_lines`, removes orphaned
    /// crossings, and reconnects any main road components severed by station cutting.
    pub(crate) fn connect_yard_roads_and_rebuild(&mut self) {
        let yard_lines = self.net.yard_road_lines.clone();
        for &yr in &yard_lines {
            self.enter_yard_road(yr);
        }
        self.rebuild_raw_lines();
        self.drop_orphaned_crossings();
        // Reconnect any external-gate or main arterial severed from the primary network by station cutting.
        self.net.ensure_main_road_connectivity(self.ctx);
        self.net.flush_new_bridges();
    }
}
