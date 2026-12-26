//! Main-road station cutting: samples roads every 1.5 m near the station, merges gaps across
//! short trapped pockets, and crosses straight over the tracks, routes around the station, or cuts.

use super::cut_street_at_station::{push_pt, LineCut};
use super::hub_avenues_and_crossings::CarriedStreet;
use super::station_street_cut::CutLineState;
use crate::gen::city::geom_helpers::Pt;
use crate::gen::city::station_layout::{on_station_platform, on_station_street_block};

/// How far (m) a bypass may pull its anchors back along the road from a gap.
const PULL_M: f64 = 45.0;

/// `GapSpan`: samples `s..=e` lie in the station footprint.
#[derive(Clone, Copy)]
struct GapSpan {
    s: usize,
    e: usize,
    platform: bool,
    can_straight: bool,
}

/// The road being rebuilt: its current run, whether that run starts at a cut, and the next sample
/// it takes.
struct MainRun {
    run: Vec<Pt>,
    run_cut_start: bool,
    cursor: usize,
}

impl MainRun {
    /// Adds samples `from..to` to the run.
    fn take(&mut self, samples: &[Pt], from: usize, to: usize) {
        for &p in &samples[from..to] {
            push_pt(&mut self.run, p);
        }
    }
}

/// Distance along `samples` from `i` to `j`.
fn step_len(samples: &[Pt], i: usize, j: usize) -> f64 {
    crate::math::len2(samples[j][0] - samples[i][0], samples[j][1] - samples[i][1])
}

impl CutLineState<'_, '_> {
    /// Cuts main road `src_pts` around the station.
    pub(super) fn cut_main_line(&mut self, src_pts: &[Pt], lc: LineCut) {
        let samples = self.main_line_samples(src_pts, lc.pad);
        let gaps = self.station_gaps(&samples, lc);
        let mut road = MainRun { run: Vec::new(), run_cut_start: false, cursor: 0 };
        for gi in 0..gaps.len() {
            let next_limit = if gi + 1 < gaps.len() { gaps[gi + 1].s - 1 } else { samples.len() - 1 };
            self.cross_gap(&samples, gaps[gi], next_limit, &mut road, lc);
        }
        road.take(&samples, road.cursor, samples.len());
        self.cl_finish(&mut road.run, &mut road.run_cut_start, false, lc.tier, lc.width_m);
    }

    /// The road's points, with every segment near the station sampled every 1.5 m.
    fn main_line_samples(&self, src_pts: &[Pt], pad: f64) -> Vec<Pt> {
        let mut samples: Vec<Pt> = vec![src_pts[0]];
        for i in 1..src_pts.len() {
            let a = src_pts[i - 1];
            let b = src_pts[i];
            if !self.near(a, b, pad) {
                samples.push(b);
                continue;
            }
            let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
            let steps = f64::max(1.0, (len / 1.5).ceil());
            let n = steps as usize;
            for k in 1..=n {
                let t = k as f64 / steps;
                samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            }
        }
        samples
    }

    /// The gap of samples `s..=e`: whether it meets a platform, and whether the road may cross it
    /// straight (clear of the building and forecourt, short, and across the tracks).
    fn eval_gap(&self, samples: &[Pt], s: usize, e: usize, lc: LineCut) -> GapSpan {
        let station = self.station;
        let pad = lc.pad;
        let blocked = samples[s..=e].iter().any(|p| on_station_street_block(station, p[0], p[1], pad));
        let platform = samples[s..=e].iter().any(|p| on_station_platform(station, p[0], p[1], pad - 1.5));
        let mut can_straight = false;
        if !blocked && s > 0 && e + 1 < samples.len() {
            let from = samples[s - 1];
            let to = samples[e + 1];
            let span = crate::math::len2(to[0] - from[0], to[1] - from[1]);
            let along = if span > 1e-9 {
                (((to[0] - from[0]) * station.u[0] + (to[1] - from[1]) * station.u[1]) / span).abs()
            } else {
                1.0
            };
            can_straight = span <= self.max_station_crossing_m && along <= lc.min_cos;
        }
        GapSpan { s, e, platform, can_straight }
    }

    /// The road's gaps in the station footprint; two gaps around a trapped clear pocket under
    /// 55 m merge when either cannot cross straight.
    fn station_gaps(&self, samples: &[Pt], lc: LineCut) -> Vec<GapSpan> {
        let ok_flags: Vec<bool> = samples.iter().map(|&p| self.is_ok(p, lc.pad)).collect();
        let mut merged_gaps: Vec<GapSpan> = Vec::new();
        let mut i = 0;
        while i < samples.len() {
            if ok_flags[i] {
                i += 1;
                continue;
            }
            let mut j = i;
            while j + 1 < samples.len() && !ok_flags[j + 1] {
                j += 1;
            }
            let g = self.eval_gap(samples, i, j, lc);
            i = j + 1;
            if let Some(&prev_g) = merged_gaps.last() {
                let pocket_len: f64 = (prev_g.e + 1..g.s.saturating_sub(1)).map(|k| step_len(samples, k, k + 1)).sum();
                if (!prev_g.can_straight || !g.can_straight) && pocket_len < 55.0 {
                    let last = merged_gaps.len() - 1;
                    merged_gaps[last] = self.eval_gap(samples, prev_g.s, g.e, lc);
                    continue;
                }
            }
            merged_gaps.push(g);
        }
        merged_gaps
    }

    /// Takes the road past gap `g`; `next_limit` is the last sample before the next gap.
    fn cross_gap(&mut self, samples: &[Pt], g: GapSpan, next_limit: usize, road: &mut MainRun, lc: LineCut) {
        if g.s == 0 {
            road.run_cut_start = true;
            road.cursor = g.e + 1;
            return;
        }
        if g.e + 1 >= samples.len() {
            road.take(samples, road.cursor, g.s);
            self.cl_finish(&mut road.run, &mut road.run_cut_start, true, lc.tier, lc.width_m);
            road.cursor = g.e + 1;
            return;
        }
        if g.can_straight {
            road.take(samples, road.cursor, g.s);
            let from = samples[g.s - 1];
            let to = samples[g.e + 1];
            let mid: Pt = [(from[0] + to[0]) / 2.0, (from[1] + to[1]) / 2.0];
            let bridge = g.platform || self.double_track_toward(mid);
            let rails = self.rails_between(from, to);
            self.net.add_crossing(self.ctx, from, to, CarriedStreet { tier: lc.tier, width_m: lc.width_m }, bridge, &rails);
            road.cursor = g.e + 1;
            return;
        }
        self.bypass_gap(samples, g, next_limit, road, lc);
    }

    /// Routes the road around the station past gap `g` from anchors pulled back up to 45 m along
    /// it (or from the gap's own ends), or cuts it there when no route is found.
    fn bypass_gap(&mut self, samples: &[Pt], g: GapSpan, next_limit: usize, road: &mut MainRun, lc: LineCut) {
        let from_idx = pull_back(samples, g.s - 1, road.cursor);
        let to_idx = pull_forward(samples, g.e + 1, next_limit);
        // `bypass.pts[0] === samples[fromIdx]` (array identity): true when the first route was
        // taken (its `pts[0]` is `samples[fromIdx]`), or the second one started at that very sample.
        let (bypass, use_pulled) = match self.route_main_bypass(samples[from_idx], samples[to_idx], lc.pad) {
            Some(b) => (Some(b), true),
            None if from_idx != g.s - 1 || to_idx != g.e + 1 => {
                (self.route_main_bypass(samples[g.s - 1], samples[g.e + 1], lc.pad), from_idx == g.s - 1)
            }
            None => (None, false),
        };
        let Some(bypass) = bypass else {
            road.take(samples, road.cursor, g.s);
            self.cl_finish(&mut road.run, &mut road.run_cut_start, true, lc.tier, lc.width_m);
            road.run_cut_start = true;
            road.cursor = g.e + 1;
            return;
        };
        let start_push = if use_pulled { from_idx } else { g.s - 1 };
        road.take(samples, road.cursor, start_push + 1);
        for &p in bypass.pts.get(1..bypass.pts.len().saturating_sub(1)).unwrap_or(&[]) {
            push_pt(&mut road.run, p);
        }
        for cr in &bypass.crossings {
            self.net.add_crossing(self.ctx, cr.from, cr.to, CarriedStreet { tier: lc.tier, width_m: lc.width_m }, cr.bridge, &cr.rails);
        }
        road.cursor = if use_pulled { to_idx } else { g.e + 1 };
    }
}

/// The sample up to `PULL_M` back along the road from `start`, no further back than `cursor`.
fn pull_back(samples: &[Pt], start: usize, cursor: usize) -> usize {
    let mut from_idx = start;
    let mut walked_back = 0.0;
    while from_idx > cursor && walked_back < PULL_M {
        let d = step_len(samples, from_idx - 1, from_idx);
        if walked_back + d > PULL_M && from_idx < start {
            break;
        }
        walked_back += d;
        from_idx -= 1;
    }
    from_idx
}

/// The sample up to `PULL_M` on along the road from `start`, no further on than `limit`.
fn pull_forward(samples: &[Pt], start: usize, limit: usize) -> usize {
    let mut to_idx = start;
    let mut walked_fwd = 0.0;
    while to_idx < limit && walked_fwd < PULL_M {
        let d = step_len(samples, to_idx, to_idx + 1);
        if walked_fwd + d > PULL_M && to_idx > start {
            break;
        }
        walked_fwd += d;
        to_idx += 1;
    }
    to_idx
}
