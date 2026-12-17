//! The engine-turntable search of `addSeg`'s part, rule 14 (port of
//! packages/generator/src/city/station-layout/add-seg.ts): where a turntable fits by the station.

use super::add_seg::{SegPart, SegStreet};
use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::{
    diverge_length, diverge_pts, StationEnd, StationPlatformArea, StationPlatformKind, StationTrackRole, StationTurntable,
    STATION_BANK_CLEARANCE_M, TRACK_HALF_WIDTH_M,
};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// The engine-turntable search of `addSeg`'s part (rule 14).
    pub(super) fn lay_turntable(&mut self, turn_ends: &[StationEnd], yard_road_grid: &SegmentClearanceGrid, n_turn: f64) {
        let input = self.input;
        let params = self.params;
        let r = params.turntable_diameter_m / 2.0;
        let hub = self.hub;
        let (u, l) = (self.u, self.l);
        let local = |p: Pt| -> [f64; 2] {
            let dx = p[0] - hub[0];
            let dy = p[1] - hub[1];
            [dx * u[0] + dy * u[1], dx * l[0] + dy * l[1]]
        };
        // The station's own tracks (not its goods branch, depot or exchange roads), in station coordinates.
        struct Main {
            pts: Vec<[f64; 2]>,
        }
        let mains: Vec<Main> = self
            .tracks_out
            .iter()
            .enumerate()
            .filter(|(i, t)| {
                !self.branch_tracks.contains(i) && t.role != StationTrackRole::Crossover && t.role != StationTrackRole::Junction
            })
            .map(|(_, t)| Main { pts: t.pts.iter().map(|&p| local(p)).collect() })
            .collect();
        /// y of a local polyline at s, or null where it does not reach s.
        fn y_at(pts: &[[f64; 2]], sv: f64) -> Option<f64> {
            let mut k = 0;
            while k + 1 < pts.len() {
                let [s0, y0] = pts[k];
                let [s1, y1] = pts[k + 1];
                if (sv - s0) * (sv - s1) <= 0.0 && (s1 - s0).abs() > 1e-9 {
                    return Some(y0 + ((y1 - y0) * (sv - s0)) / (s1 - s0));
                }
                k += 1;
            }
            None
        }
        let throat_of = |me: &Self, e: StationEnd| -> f64 {
            if e == StationEnd::A {
                me.throat_a
            } else if me.terminus {
                me.plat_end_b
            } else {
                me.throat_b
            }
        };
        let dc = r + TRACK_HALF_WIDTH_M + 2.5;
        let lc = diverge_length(dc, n_turn);
        // Dry (the bank kept clear), off the station's tracks, platforms and building, its yard's cart roads and the plaza.
        let clear_of = |me: &Self, p: Pt, rad: f64| -> bool {
            !me.is_water(p[0], p[1], STATION_BANK_CLEARANCE_M)
                && !me.footprint.overlaps(p[0], p[1], rad, 0.0)
                && !yard_road_grid.overlaps(p[0], p[1], rad, 0.0)
                && !input.keep_clear.is_some_and(|kc| kc(p[0], p[1], rad))
        };
        let mut ends: Vec<StationEnd> = turn_ends.to_vec();
        if !self.terminus {
            for e in [StationEnd::A, StationEnd::B] {
                if !turn_ends.contains(&e) {
                    ends.push(e);
                }
            }
        }
        'search: for way_out in [true, false] {
            for &e in &ends {
                let s_e = if e == StationEnd::A { -1.0 } else { 1.0 };
                let plat_end = self.plat_end(e);
                let limit = throat_of(self, e) - 2.0;
                for side in [self.far_side, self.town_side] {
                    let mut sa = plat_end + 8.0;
                    while sa <= limit {
                        // The outermost station track on this side here, straight along the engine road's turnout.
                        let mut best: Option<(usize, f64)> = None;
                        for (mi, m) in mains.iter().enumerate() {
                            if let Some(y) = y_at(&m.pts, s_e * sa) {
                                if best.is_none_or(|b| y * side > b.1 * side) {
                                    best = Some((mi, y));
                                }
                            }
                        }
                        let (best_mi, best_y) = match best {
                            Some(b) if !(b.1 * side < -0.1) => b,
                            _ => {
                                sa += 4.0;
                                continue;
                            }
                        };
                        let track = &mains[best_mi];
                        let span = if way_out { [sa, sa + lc + 2.0] } else { [sa - lc - 2.0, sa] };
                        let straight = [span[0], (span[0] + span[1]) / 2.0, span[1]].iter().all(|&q| match y_at(&track.pts, s_e * q) {
                            Some(y) => (y - best_y).abs() < 0.05,
                            None => false,
                        });
                        if !straight {
                            sa += 4.0;
                            continue;
                        }
                        let dir = if way_out { s_e } else { -s_e };
                        let road = diverge_pts(s_e * sa, best_y, dir, side * dc, n_turn);
                        let neck = road[road.len() - 1];
                        let c_s = neck[0] + dir * (3.0 + r);
                        let c_y = neck[1];
                        let far_s = c_s + dir * r;
                        if way_out && far_s.abs() > limit {
                            sa += 4.0;
                            continue;
                        }
                        // Clear of everything but the track it leaves (from half the turnout on), dry, off the plaza.
                        let mut ok = true;
                        let mut k = road.len() / 2;
                        while k < road.len() && ok {
                            ok = clear_of(self, self.to_world(road[k][0], road[k][1]), TRACK_HALF_WIDTH_M + 0.5);
                            k += 1;
                        }
                        let mut q = 0.0;
                        while q <= 3.0 && ok {
                            ok = clear_of(self, self.to_world(neck[0] + (dir * (3.0 * q)) / 3.0, c_y), TRACK_HALF_WIDTH_M + 0.5);
                            q += 1.0;
                        }
                        let mut a = 0.0;
                        while a < 16.0 && ok {
                            let ang = (a / 16.0) * 2.0 * std::f64::consts::PI;
                            ok = clear_of(self, self.to_world(c_s + f64::cos(ang) * r, c_y + f64::sin(ang) * r), 1.0);
                            a += 1.0;
                        }
                        if ok {
                            ok = clear_of(self, self.to_world(c_s, c_y), r);
                        }
                        if !ok {
                            sa += 4.0;
                            continue;
                        }
                        let mut road_pts = road.clone();
                        road_pts.push([c_s - dir * r, c_y]);
                        let road_track = self.add_track(StationTrackRole::EngineRoad, &road_pts);
                        let bridge_track = self.add_track(StationTrackRole::Turntable, &[[c_s - dir * r, c_y], [c_s + dir * r, c_y]]);
                        let center = self.to_world(c_s, c_y);
                        let mut ring: Vec<Pt> = Vec::with_capacity(24);
                        let mut a = 0.0;
                        while a < 24.0 {
                            let ang = (a / 24.0) * 2.0 * std::f64::consts::PI;
                            ring.push(self.to_world(c_s + f64::cos(ang) * r, c_y + f64::sin(ang) * r));
                            a += 1.0;
                        }
                        self.platforms.push(StationPlatformArea {
                            ring,
                            tracks: vec![bridge_track as usize],
                            kind: StationPlatformKind::TurntablePit,
                        });
                        for ti in [road_track, bridge_track] {
                            let tp = self.tracks_out[ti as usize].pts.clone();
                            let mut k = 0;
                            while k + 1 < tp.len() {
                                self.add_seg(tp[k], tp[k + 1], TRACK_HALF_WIDTH_M, SegPart::Core, SegStreet::Track);
                                k += 1;
                            }
                        }
                        self.add_seg(center, center, r, SegPart::Core, SegStreet::Bridge);
                        self.turntable = Some(StationTurntable {
                            center,
                            diameter_m: params.turntable_diameter_m,
                            tracks: vec![road_track as usize, bridge_track as usize],
                        });
                        break 'search;
                    }
                }
            }
        }
        if self.turntable.is_none() {
            self.turntable_fallback =
                Some("no dry ground clear of the station for an engine turntable beyond or beside its platforms within its ends".to_string());
        }
        // An end moved out for it runs its tracks on over dry land only.
        if let (Some(_), Some(ext)) = (self.turntable.as_ref(), input.turntable_ext_at) {
            let s_e = if ext == StationEnd::A { -1.0 } else { 1.0 };
            let to = if ext == StationEnd::A { self.throat_a } else { self.throat_b };
            let d = self.d;
            let mut sa = to - self.tt_add;
            while sa <= to + 1e-9 && self.turntable.is_some() {
                for yy in [-d, 0.0, d] {
                    let w = self.to_world(s_e * sa, yy);
                    if self.is_water(w[0], w[1], STATION_BANK_CLEARANCE_M) {
                        self.turntable = None;
                        self.turntable_fallback = Some("the end moved out for the engine turntable would run onto water".to_string());
                        break;
                    }
                }
                sa += 4.0;
            }
        }
    }
}
