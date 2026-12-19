//! A train's way along one lane of `assignStationServices` (port of
//! packages/generator/src/city/station-layout/assign.ts): in from a throat end, the lane's own points,
//! and how far a point is into an end's blend.

use super::assign::ab;
use super::assign_station_services_args::AssignStationServices;
use super::station_layout::{diverge_length, diverge_pts, StationDir, StationEnd, StationTrack, StationTrackRole};
use crate::gen::city::geom_helpers::Pt;

impl<'t> AssignStationServices<'t> {
    /// From throat end `e` inwards to the start of lane `li`'s own points there (lays the facing crossover where needed).
    pub(super) fn approach(&mut self, e: StationEnd, dir: StationDir, li: usize) -> Vec<[f64; 2]> {
        let sgn = if e == StationEnd::A { -1.0 } else { 1.0 };
        let y_run = self.run_y_for(dir, e);
        let lane_run = ab(&self.inp.lanes[li].run_y, e);
        let mut out: Vec<[f64; 2]> = vec![[sgn * ab(&self.inp.throat_ends_m, e), y_run]];
        let delta = lane_run - y_run;
        if delta.abs() > 0.05 {
            let c0 = ab(&self.inp.crossover_m, e);
            let xl = diverge_length(delta, self.n_turn);
            let xover = diverge_pts(sgn * (c0 + xl), y_run, -sgn, delta, self.n_turn);
            out.extend_from_slice(&xover);
            // A train crossing −y out to +y in needs the facing crossover beside the trailing one (a scissors).
            if y_run < 0.0 && !self.facing_laid.contains(&e) {
                self.facing_laid.push(e);
                let pts: Vec<Pt> = xover.iter().map(|&[s, y]| (self.inp.to_world)(s, y)).collect();
                self.inp.tracks.push(StationTrack { role: StationTrackRole::Crossover, pts, bridges: None, services: None });
            }
        }
        out
    }

    /// Lane `li`'s points inwards from end `e`, cut at the far platform end when `cut`.
    pub(super) fn lane_from(&self, e: StationEnd, li: usize, cut: bool) -> Vec<[f64; 2]> {
        let mut pts = self.inp.lanes[li].pts.clone();
        if e != StationEnd::A {
            pts.reverse();
        }
        if !cut {
            return pts;
        }
        let stop_s = if e == StationEnd::A { self.inp.platform_half_m } else { -self.inp.platform_half_m };
        let past = |s: f64| -> bool {
            if e == StationEnd::A {
                s > stop_s
            } else {
                s < stop_s
            }
        };
        let mut out: Vec<[f64; 2]> = Vec::new();
        for &p in &pts {
            if !past(p[0]) {
                out.push(p);
                continue;
            }
            if let Some(&q) = out.last() {
                let den = p[0] - q[0];
                let t = (stop_s - q[0]) / (if den != 0.0 && !den.is_nan() { den } else { 1e-9 });
                out.push([stop_s, q[1] + (p[1] - q[1]) * t]);
            }
            break;
        }
        out
    }

    /// How far a point at s is into end e's blend.
    pub(super) fn blend(&self, e: StationEnd, s: f64, li: usize) -> f64 {
        let sgn = if e == StationEnd::A { -1.0 } else { 1.0 };
        let along = s * sgn;
        if along <= 0.0 {
            return 0.0;
        }
        let ln = &self.inp.lanes[li];
        let first = if e == StationEnd::A { ln.pts.first() } else { ln.pts.last() };
        let inner = ab(&self.inp.platform_ends_m, e);
        let toe_at = match first {
            Some(f) if (f[1] - ln.y).abs() > 0.05 => f[0].abs(),
            _ => ab(&self.inp.zone_m, e),
        };
        let outer = f64::max(inner + 1.0, toe_at);
        f64::max(0.0, f64::min(1.0, (along - inner) / (outer - inner)))
    }
}
