//! The lanes laid as tracks through the throats (part of lay-yard.ts): each lane's polyline a side to b side,
//! then the running stubs and refuge loops beyond the throats.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_calls::Lane;
use super::station_layout::{diverge_length, diverge_pts, StationEnd};

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// Lane `i` as a polyline (a side to b side): through each end's fan, to the throat or zone edge, or to its dead end.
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

    /// Every lane laid as a track, with its polyline kept by lane index.
    pub(super) fn lay_lane_tracks(&mut self) {
        for i in 0..self.lanes.len() {
            let ln = self.lanes[i].clone();
            let pts = self.lane_polyline(i, &ln);
            let ti = self.add_track(ln.role, &pts);
            self.throats.lane_index_to_track[i] = ti;
            self.throats.lane_local[i] = pts;
        }
    }

    /// The running lines on beyond each throat, and the refuge loops there.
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
