//! The throat tracks of `layYard` (port of packages/generator/src/city/station-layout/lay-yard.ts):
//! running lines no lane continues, the throat's crossover, and the refuge loops beyond it.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::{diverge_pts, StationEnd, StationTrackRole};

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// `runningStubs(end, fan, throat)`: running lines that no lane continues, and the throat's crossover.
    pub(super) fn running_stubs(&mut self, end: StationEnd, throat: f64) {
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

    /// `layRefuges(end, k, throat0)`.
    pub(super) fn lay_refuges(&mut self, end: StationEnd, k: f64, throat0: f64) {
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
}
