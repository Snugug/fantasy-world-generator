//! Port of packages/generator/src/city/station-layout/lay-yard.ts.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_calls::PlatformBox;
use super::station_layout::{
    diverge_length, diverge_pts, ladder_toes, StationEnd, StationGoodsLayout, StationPlatformArea, StationPlatformKind, StationTrack,
    StationTrackRole,
};
use crate::gen::city::geom_helpers::Pt;


/// The frame `layYard` lays a yard in (a along the yard, c across it).
#[derive(Clone, Copy)]
enum YardFrame {
    /// A yard beside the platforms: station(a, c) = [jS + k·a, side·(yNeck + c)]; at = toWorld(station(a, c)).
    Station { js: f64, k: f64, side: f64, y_neck: f64 },
    /// A depot: at(a, c) = toWorld(J + hd·a + n·c); no station frame.
    Depot { j: [f64; 2], hd: [f64; 2], n: [f64; 2] },
}

impl YardFrame {
    #[inline]
    fn station(&self, a: f64, c: f64) -> Option<[f64; 2]> {
        match *self {
            YardFrame::Station { js, k, side, y_neck } => Some([js + k * a, side * (y_neck + c)]),
            YardFrame::Depot { .. } => None,
        }
    }
}

/// `layYard`'s `opts`.
struct YardOpts {
    sidings: i64,
    len_m: f64,
    handling: bool,
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    #[inline]
    fn frame_at(&self, frame: &YardFrame, a: f64, c: f64) -> Pt {
        match *frame {
            YardFrame::Station { .. } => {
                let [s, y] = frame.station(a, c).unwrap();
                self.to_world(s, y)
            }
            YardFrame::Depot { j, hd, n } => self.to_world(j[0] + hd[0] * a + n[0] * c, j[1] + hd[1] * a + n[1] * c),
        }
    }

    /// `pushBox(b)`.
    fn push_box(&mut self, b: &PlatformBox) {
        let ring: Vec<Pt> =
            vec![self.to_world(b.s0, b.y0), self.to_world(b.s1, b.y0), self.to_world(b.s1, b.y1), self.to_world(b.s0, b.y1)];
        self.rects.push([b.s0, b.s1, b.y0, b.y1]);
        let tracks: Vec<usize> = b
            .lanes
            .iter()
            .map(|&li| self.lane_index_to_track.get(li).copied().unwrap_or(-1))
            .filter(|&t| t >= 0)
            .map(|t| t as usize)
            .collect();
        self.platforms.push(StationPlatformArea { ring, tracks, kind: b.kind });
    }

    /// `layYard(frame, hsLen, opts)`: a goods yard laid in a frame; returns its sidings' track indexes.
    fn lay_yard(&mut self, frame: YardFrame, hs_len: f64, opts: YardOpts) -> Vec<i64> {
        // An exchange yard (rule 9c of the plan) handles no goods: no shed, bank, cattle dock or cart roads.
        let sidings = opts.sidings;
        let yard_len = opts.len_m;
        let handling = opts.handling;
        let n_turn = self.n_turn;
        let track = |me: &mut Self, role: StationTrackRole, ac: &[[f64; 2]]| -> i64 {
            if let YardFrame::Station { .. } = frame {
                let local: Vec<[f64; 2]> = ac.iter().map(|&[a, c]| frame.station(a, c).unwrap()).collect();
                return me.add_track(role, &local);
            }
            let pts: Vec<Pt> = ac.iter().map(|&[a, c]| me.frame_at(&frame, a, c)).collect();
            me.tracks_out.push(StationTrack { role, pts, bridges: None, services: None });
            (me.tracks_out.len() - 1) as i64
        };
        let boxf = |me: &mut Self, a0: f64, a1: f64, c0: f64, c1: f64, kind: StationPlatformKind, track_idx: i64| {
            let ring: Vec<Pt> =
                vec![me.frame_at(&frame, a0, c0), me.frame_at(&frame, a1, c0), me.frame_at(&frame, a1, c1), me.frame_at(&frame, a0, c1)];
            if let (Some(p), Some(q)) = (frame.station(a0, c0), frame.station(a1, c1)) {
                me.rects.push([f64::min(p[0], q[0]), f64::max(p[0], q[0]), f64::min(p[1], q[1]), f64::max(p[1], q[1])]);
            }
            me.platforms.push(StationPlatformArea {
                ring,
                tracks: if track_idx >= 0 { vec![track_idx as usize] } else { Vec::new() },
                kind,
            });
        };
        if hs_len > 8.0 {
            track(self, StationTrackRole::Headshunt, &[[0.0, 0.0], [hs_len, 0.0]]);
        }
        let mut deltas: Vec<f64> = Vec::new();
        let mut j = 1;
        while j < sidings {
            deltas.push(self.siding_offset(j));
            j += 1;
        }
        let toes = ladder_toes(&deltas, n_turn, self.ladder_gap, 0.0);
        let fan_len = toes.last().copied().unwrap_or(0.0);
        let a_zone = -(fan_len + 2.0); // where all sidings run parallel
        let a_buf = a_zone - yard_len;
        let mut siding_track: Vec<i64> = vec![track(self, StationTrackRole::Siding, &[[0.0, 0.0], [a_buf, 0.0]])];
        let mut j = 1;
        while j < sidings {
            let mut pts = diverge_pts(a_zone + toes[(j - 1) as usize], 0.0, -1.0, self.siding_offset(j), n_turn);
            pts.push([a_buf, self.siding_offset(j)]);
            siding_track.push(track(self, StationTrackRole::Siding, &pts));
            j += 1;
        }
        if !handling {
            return siding_track;
        }
        let js = f64::min(1.0, (sidings - 1) as f64) as i64;
        let shed_len = f64::min(30.0, yard_len * 0.45);
        let shed_near = a_zone - 4.0;
        let shed_far = shed_near - shed_len;
        let off_js = self.siding_offset(js);
        if self.goods.shed {
            let ring: Vec<Pt> = vec![
                self.frame_at(&frame, shed_far, off_js - 2.0),
                self.frame_at(&frame, shed_near, off_js - 2.0),
                self.frame_at(&frame, shed_near, off_js + 6.0),
                self.frame_at(&frame, shed_far, off_js + 6.0),
            ];
            self.goods_shed = Some(ring);
            if let (Some(p), Some(q)) = (frame.station(shed_far, off_js - 2.0), frame.station(shed_near, off_js + 6.0)) {
                self.rects.push([f64::min(p[0], q[0]), f64::max(p[0], q[0]), f64::min(p[1], q[1]), f64::max(p[1], q[1])]);
            }
        }
        let side_edge = self.side_edge;
        let bank_from = a_buf + 14.0;
        let bank_to = if self.goods.shed { shed_far - 3.0 } else { a_buf + 14.0 + f64::min(30.0, yard_len * 0.4) };
        if bank_to - bank_from > 6.0 {
            boxf(
                self,
                bank_from,
                bank_to,
                off_js + side_edge,
                off_js + side_edge + 3.0,
                StationPlatformKind::LoadingBank,
                siding_track[js as usize],
            );
        }
        let jo = sidings - 1;
        let off_jo = self.siding_offset(jo);
        if self.goods.cattle_dock {
            boxf(
                self,
                a_buf + 1.0,
                a_buf + 12.0,
                off_jo + side_edge,
                off_jo + side_edge + 6.0,
                StationPlatformKind::CattleDock,
                siding_track[jo as usize],
            );
        }
        let mut j = 1;
        while j < sidings {
            let cr = self.siding_offset(j) + side_edge + 3.0 + 0.5 + 3.0;
            if j + 1 < sidings {
                let road = vec![self.frame_at(&frame, a_buf, cr), self.frame_at(&frame, a_zone, cr)];
                self.yard_roads.push(road);
            }
            j += 2;
        }
        let c_out = off_jo + side_edge + (if self.goods.cattle_dock { 6.0 } else { 3.0 }) + 4.5;
        let road = vec![self.frame_at(&frame, a_buf - 6.0, c_out), self.frame_at(&frame, a_zone + 6.0, c_out)];
        self.yard_roads.push(road);
        siding_track
    }

    /// `runningStubs(end, fan, throat)`: running lines that no lane continues, and the throat's crossover.
    fn running_stubs(&mut self, end: StationEnd, throat: f64) {
        let sgn = if end == StationEnd::A { -1.0 } else { 1.0 };
        let zone = self.zone_of(end);
        let (straight_runs, innermost, fan_fan): (Vec<f64>, Vec<(f64, f64)>, f64) = {
            let fan = if end == StationEnd::A { &self.fan_a } else { self.fan_b.as_ref().unwrap() };
            (fan.straight.iter().map(|&(y, _)| y).collect(), fan.innermost.clone(), fan.fan)
        };
        for ry in self.run_ys_at(end) {
            if straight_runs.contains(&ry) {
                continue;
            }
            let inner = innermost.iter().find(|e| e.0 == ry).map(|e| e.1).unwrap_or(fan_fan);
            self.add_track(StationTrackRole::Running, &[[sgn * throat, ry], [sgn * (zone + inner), ry]]);
        }
        if self.double_at_end(end) {
            let c0 = zone + fan_fan + 6.0;
            // Trailing crossover from the +y line out to the −y line in.
            let pts = diverge_pts(sgn * (c0 + self.xover_len), self.d / 2.0, -sgn, -self.d, self.n_turn);
            self.add_track(StationTrackRole::Crossover, &pts);
        }
    }

    /// `layRefuges(end, k, throat0)`.
    fn lay_refuges(&mut self, end: StationEnd, k: f64, throat0: f64) {
        if k <= 0.0 {
            return;
        }
        let sgn = if end == StationEnd::A { -1.0 } else { 1.0 };
        let sigma = sgn;
        let d = self.d;
        let n_turn = self.n_turn;
        let run_y = (sigma * d) / 2.0;
        let r0 = throat0 + 6.0;
        let r1 = r0 + self.refuge_len + 2.0 * k * self.refuge_x;
        let mut j = 1.0;
        while j <= k {
            let y0 = run_y + sigma * d * (j - 1.0);
            let mut pts = diverge_pts(sgn * (r0 + (j - 1.0) * self.refuge_x), y0, sgn, sigma * d, n_turn);
            let mut out = diverge_pts(sgn * (r1 - (j - 1.0) * self.refuge_x), y0, -sgn, sigma * d, n_turn);
            out.reverse();
            pts.extend(out);
            self.add_track(StationTrackRole::Refuge, &pts);
            j += 1.0;
        }
    }

    /// Part of `layoutStationOnce`: `runningStubs`, `layRefuges`, `platforms`, `yardRoads`, `goodsShed`, `pushBox` and what goes with them.
    pub fn lay_yard_part(&mut self) {
        let n_turn = self.n_turn;
        for i in 0..self.lanes.len() {
            let ln = self.lanes[i].clone();
            let mut pts: Vec<[f64; 2]> = Vec::new();
            // a end
            if ln.conn_a {
                if let Some(ft) = self.fan_a.toe.get(&i).copied() {
                    let start = -(self.zone_a + ft.toe);
                    pts.extend(diverge_pts(start, ft.run_y, 1.0, ln.y - ft.run_y, n_turn));
                } else if self.straight_a.contains(&i) {
                    pts.push([-self.throat_a, ln.y]);
                } else {
                    pts.push([-self.zone_a, ln.y]);
                }
            } else {
                pts.push([ln.s0, ln.y]);
            }
            // b end
            let fan_b_toe = self.fan_b.as_ref().map(|fb| fb.toe.get(&i).copied());
            if ln.conn_b && fan_b_toe.is_some() {
                if let Some(ft) = fan_b_toe.unwrap() {
                    let start = self.zone_b + ft.toe;
                    let mut dp = diverge_pts(start, ft.run_y, -1.0, ln.y - ft.run_y, n_turn);
                    dp.reverse();
                    pts.extend(dp);
                } else if self.straight_b.contains(&i) {
                    pts.push([self.throat_b, ln.y]);
                } else {
                    pts.push([self.zone_b, ln.y]);
                }
            } else if let Some(rel) = ln.release {
                // Release crossover into the neighbouring lane before the dead end.
                let xl = diverge_length(ln.y - rel.to_y, n_turn);
                let dead_end = if rel.end == StationEnd::B { ln.s1 - 6.0 } else { ln.s0 + 6.0 };
                if rel.end == StationEnd::B {
                    let start_s = dead_end - xl;
                    pts.push([start_s, ln.y]);
                    pts.extend_from_slice(&diverge_pts(start_s, ln.y, 1.0, rel.to_y - ln.y, n_turn)[1..]);
                } else {
                    pts.push([ln.s1, ln.y]);
                }
            } else {
                pts.push([ln.s1, ln.y]);
            }
            if let Some(rel) = ln.release {
                if rel.end == StationEnd::A && !ln.conn_a {
                    let xl = diverge_length(ln.y - rel.to_y, n_turn);
                    let start_s = ln.s0 + 6.0 + xl;
                    let mut head = diverge_pts(start_s, ln.y, -1.0, rel.to_y - ln.y, n_turn);
                    head.reverse();
                    head.extend_from_slice(&pts[1..]);
                    pts = head;
                }
            }
            let ti = self.add_track(ln.role, &pts);
            self.lane_index_to_track[i] = ti;
            self.lane_local[i] = pts;
        }
        let throat_a = self.throat_a;
        self.running_stubs(StationEnd::A, throat_a);
        if self.fan_b.is_some() {
            let throat_b = self.throat_b;
            self.running_stubs(StationEnd::B, throat_b);
        }
        let (refuge_at_a, throat_a0) = (self.refuge_at_a, self.throat_a0);
        self.lay_refuges(StationEnd::A, refuge_at_a, throat_a0);
        if self.fan_b.is_some() {
            let (refuge_at_b, throat_b0) = (self.refuge_at_b, self.throat_b0);
            self.lay_refuges(StationEnd::B, refuge_at_b, throat_b0);
        }
        // ---- Goods.
        let boxes = std::mem::take(&mut self.boxes);
        for b in &boxes {
            self.push_box(b);
        }
        self.boxes = boxes;
        let sidings = self.sidings;
        let mut depot_from: i64 = -1;
        if self.goods_layout == StationGoodsLayout::Yard && self.yard_choice.is_some() {
            let yc = self.yard_choice.unwrap();
            // Trailing lead: toe inward, diverging leg heading out towards the end.
            let s_toe = yc.s_e * (yc.plat_end + 8.0);
            let lead = diverge_pts(s_toe, yc.side * yc.y_outer, yc.s_e, yc.side * yc.dc, n_turn);
            self.add_track(StationTrackRole::GoodsLead, &lead);
            let js = s_toe + yc.s_e * yc.lc;
            // Headshunt beyond the neck, parallel to the running lines, ending short of the throat end.
            let throat_here = if yc.end == StationEnd::A { self.throat_a0 } else { self.throat_b0 };
            let hs_end = f64::min(js.abs() + 50.0, throat_here - 4.0);
            let yard_len = self.yard_len;
            self.lay_yard(
                YardFrame::Station { js, k: yc.s_e, side: yc.side, y_neck: yc.y_neck },
                hs_end - js.abs(),
                YardOpts { sidings, len_m: yard_len, handling: true },
            );
        } else if self.goods_layout == StationGoodsLayout::Depot && self.depot.is_some() {
            let depot = self.depot.take().unwrap();
            // Separate goods station: the freight branch off the station to its depot (planDepot).
            if let Some(neck) = depot.neck.as_ref() {
                self.add_track(StationTrackRole::GoodsLead, neck);
            }
            // The station's run-round loop for the branch (plan rule 6), part of the station.
            if let Some(sl) = depot.station_loop.as_ref() {
                self.add_track(StationTrackRole::RunRound, sl);
            }
            let bi = self.add_track(StationTrackRole::GoodsBranch, &depot.branch);
            if !self.branch_tracks.contains(&(bi as usize)) {
                self.branch_tracks.push(bi as usize);
            }
            if !depot.bridges.is_empty() {
                let bridges: Vec<Vec<Pt>> =
                    depot.bridges.iter().map(|&[p, q]| vec![self.to_world(p[0], p[1]), self.to_world(q[0], q[1])]).collect();
                self.tracks_out[bi as usize].bridges = Some(bridges);
            }
            depot_from = self.tracks_out.len() as i64;
            let depot_yard_len = self.depot_yard_len;
            self.lay_yard(
                YardFrame::Depot { j: depot.J, hd: depot.hd, n: depot.n },
                depot.hs_len,
                YardOpts { sidings, len_m: depot_yard_len, handling: true },
            );
            // The depot's run-round loop beside the branch's approach (rule 9c).
            let pts: Vec<Pt> = depot.loop_.iter().map(|&[s, y]| self.to_world(s, y)).collect();
            self.tracks_out.push(StationTrack { role: StationTrackRole::RunRound, pts, bridges: None, services: None });
            self.depot = Some(depot);
        }
        if depot_from >= 0 {
            for i in depot_from as usize..self.tracks_out.len() {
                if !self.branch_tracks.contains(&i) {
                    self.branch_tracks.push(i);
                }
            }
        }
        // The exchange sidings (rule 9c of the plan): part of the station.
        if let Some(ex) = self.exchange_choice {
            let yc = ex.yard;
            // Alongside the platforms the lead runs in from its toe to the neck and the roads on in;
            // beyond the platform end it runs out from its toe and the roads on out.
            let way = if ex.outward { yc.s_e } else { -yc.s_e };
            let js = ex.s_toe + way * yc.lc;
            let from = self.tracks_out.len();
            let lead = diverge_pts(ex.s_toe, yc.side * yc.y_outer, way, yc.side * yc.dc, n_turn);
            self.add_track(StationTrackRole::GoodsLead, &lead);
            let (exchange_n, exchange_len_m) = (self.exchange_n, self.exchange_len_m);
            let st = self.lay_yard(
                YardFrame::Station { js, k: -way, side: yc.side, y_neck: yc.y_neck },
                0.0,
                YardOpts { sidings: exchange_n, len_m: exchange_len_m, handling: false },
            );
            // Track indexes from `layYard` are never −1 here (every siding has two points or more).
            self.exchange_siding_tracks.extend(st.into_iter().map(|t| t as usize));
            for i in from..self.tracks_out.len() {
                self.exchange_tracks.push(i);
            }
        }
        self.depot_platforms_from = if self.goods_layout == StationGoodsLayout::Depot {
            self.platforms
                .iter()
                .position(|p| p.kind == StationPlatformKind::LoadingBank || p.kind == StationPlatformKind::CattleDock)
                .map_or(-1, |i| i as i64)
        } else {
            -1
        };
        // ---- Footprint for clearances: the grids and bounds start empty (constructor).
    }
}
