//! Main-line lane polylines through the throats, running-line stubs, throat crossovers, and refuge loops.

use super::layout_context::StationLayoutContext;
use super::station_calls::Lane;
use super::station_layout::{diverge_length, diverge_pts, StationEnd, StationTrackRole};

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// Builds lane `i`'s polyline (a side to b side) through each end's fan or release crossover.
    fn lane_polyline(&self, i: usize, ln: &Lane) -> Vec<[f64; 2]> {
        let n_turn = self.n_turn;
        let mut pts: Vec<[f64; 2]> = Vec::new();
        // a end
        if ln.conn_a {
            if let Some(ft) = self.throats.fan_a.toe.get(&i).copied() {
                let start = -(self.zone_a + ft.toe);
                pts.extend(diverge_pts(start, ft.run_y, 1.0, ln.y - ft.run_y, n_turn));
            } else if self.throats.straight_a.contains(&i) {
                pts.push([-self.throats.throat_a, ln.y]);
            } else {
                pts.push([-self.zone_a, ln.y]);
            }
        } else {
            pts.push([ln.s0, ln.y]);
        }
        // b end
        let fan_b_toe = self.throats.fan_b.as_ref().map(|fb| fb.toe.get(&i).copied());
        if ln.conn_b && fan_b_toe.is_some() {
            if let Some(ft) = fan_b_toe.unwrap() {
                let start = self.zone_b + ft.toe;
                let mut dp = diverge_pts(start, ft.run_y, -1.0, ln.y - ft.run_y, n_turn);
                dp.reverse();
                pts.extend(dp);
            } else if self.throats.straight_b.contains(&i) {
                pts.push([self.throats.throat_b, ln.y]);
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
        pts
    }

    /// Lays every lane as a track and stores its track index and local polyline by lane index.
    pub(super) fn lay_lane_tracks(&mut self) {
        for i in 0..self.lanes.len() {
            let ln = self.lanes[i].clone();
            let pts = self.lane_polyline(i, &ln);
            let ti = self.add_track(ln.role, &pts);
            self.throats.lane_index_to_track[i] = ti;
            self.throats.lane_local[i] = pts;
        }
    }

    /// Lays running-line stubs not continued straight by a lane, plus the throat's trailing crossover.
    fn running_stubs(&mut self, end: StationEnd, throat: f64) {
        let sgn = if end == StationEnd::A { -1.0 } else { 1.0 };
        let zone = self.zone_of(end);
        let (straight_runs, innermost, fan_fan): (Vec<f64>, Vec<(f64, f64)>, f64) = {
            let fan = if end == StationEnd::A { &self.throats.fan_a } else { self.throats.fan_b.as_ref().unwrap() };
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
            let pts = diverge_pts(sgn * (c0 + self.throats.xover_len), self.d / 2.0, -sgn, -self.d, self.n_turn);
            self.add_track(StationTrackRole::Crossover, &pts);
        }
    }

    /// Lays `k` nested refuge loops beyond `throat0` at `end` (plan rule 11).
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
        let r1 = r0 + self.throats.refuge_len + 2.0 * k * self.throats.refuge_x;
        let mut j = 1.0;
        while j <= k {
            let y0 = run_y + sigma * d * (j - 1.0);
            let mut pts = diverge_pts(sgn * (r0 + (j - 1.0) * self.throats.refuge_x), y0, sgn, sigma * d, n_turn);
            let mut out = diverge_pts(sgn * (r1 - (j - 1.0) * self.throats.refuge_x), y0, -sgn, sigma * d, n_turn);
            out.reverse();
            pts.extend(out);
            self.add_track(StationTrackRole::Refuge, &pts);
            j += 1.0;
        }
    }

    /// Lays running-line stubs, crossovers, and refuge loops beyond each active throat.
    pub(super) fn lay_stubs_and_refuges(&mut self) {
        let throat_a = self.throats.throat_a;
        self.running_stubs(StationEnd::A, throat_a);
        if self.throats.fan_b.is_some() {
            let throat_b = self.throats.throat_b;
            self.running_stubs(StationEnd::B, throat_b);
        }
        let (refuge_at_a, throat_a0) = (self.throats.refuge_at_a, self.throats.throat_a0);
        self.lay_refuges(StationEnd::A, refuge_at_a, throat_a0);
        if self.throats.fan_b.is_some() {
            let (refuge_at_b, throat_b0) = (self.throats.refuge_at_b, self.throats.throat_b0);
            self.lay_refuges(StationEnd::B, refuge_at_b, throat_b0);
        }
    }
}
