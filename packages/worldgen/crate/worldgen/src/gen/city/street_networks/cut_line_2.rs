//! Port of packages/generator/src/city/street-networks/cut-line-2.ts.

use super::add_line_body::raw_line;
use super::street_network_cut_line_args::{CutLineState, Piece};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::station_layout::{on_station_footprint, on_station_platform, on_station_street_block};

/// `simplifyRun`.
fn simplify_run(pts: Vec<Pt>) -> Vec<Pt> {
    if pts.len() <= 2 {
        return pts;
    }
    let mut kept: Vec<Pt> = vec![pts[0]];
    for i in 1..pts.len() - 1 {
        let o = kept[kept.len() - 1];
        let p = pts[i];
        let q = pts[i + 1];
        let cross = (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
        if cross.abs() > 1e-3 * crate::math::len2(q[0] - o[0], q[1] - o[1]) {
            kept.push(p);
        }
    }
    kept.push(pts[pts.len() - 1]);
    kept
}

/// `pushPt`.
#[inline]
fn push_pt(run: &mut Vec<Pt>, p: Pt) {
    match run.last() {
        Some(last) if (last[0] - p[0]).abs() + (last[1] - p[1]).abs() <= 1e-6 => {}
        _ => run.push(p),
    }
}

/// `GapSpan`.
#[derive(Clone, Copy)]
struct GapSpan {
    s: usize,
    e: usize,
    #[allow(dead_code)]
    blocked: bool,
    platform: bool,
    can_straight: bool,
}

impl CutLineState<'_, '_> {
    /// `finish`.
    fn cl_finish(&mut self, run: &mut Vec<Pt>, run_cut_start: &mut bool, cut_end: bool, tier: CityStreetTier, width_m: f64) {
        let r = simplify_run(std::mem::take(run));
        if r.len() >= 2 && polyline_length(&r) >= 5.0 {
            let id = self.lines.len();
            self.lines.push(raw_line(tier, r, width_m));
            self.out.push(id);
            if *run_cut_start || cut_end {
                self.pieces.push(Piece { line: id, cut_start: *run_cut_start, cut_end });
            }
        }
        *run_cut_start = false;
    }

    #[inline]
    fn is_ok(&self, p: Pt, pad: f64) -> bool {
        !on_station_footprint(Some(self.station), p[0], p[1], pad, true)
    }

    /// Part of `streetNetworkCutLine`: `cutLine`, run on every raw line.
    pub(crate) fn cut_line_part(&mut self) {
        for item in 0..self.lines.len() {
            self.cut_line_item(item);
        }
    }

    /// `cutLine`.
    fn cut_line_item(&mut self, item: usize) {
        let station = self.station;
        let (tier, width_m) = (self.lines[item].tier, self.lines[item].width_m);
        if tier == CityStreetTier::RailSpur || self.is_yard.contains(&item) {
            self.out.push(item);
            return;
        }
        let pad = width_m * 0.5 + 1.5;
        let mut touches = false;
        {
            let pts = &self.lines[item].pts;
            let mut i = 0;
            while i + 1 < pts.len() && !touches {
                touches = self.near(pts[i], pts[i + 1], pad);
                i += 1;
            }
        }
        if !touches {
            self.out.push(item);
            return;
        }

        // Rotate closed loops so their seam vertex lies clear of the station.
        let mut src_pts: Vec<Pt> = self.lines[item].pts.clone();
        {
            let n = src_pts.len();
            if n >= 4
                && crate::math::len2(src_pts[0][0] - src_pts[n - 1][0], src_pts[0][1] - src_pts[n - 1][1]) < 1.0
                && !self.is_ok(src_pts[0], pad)
            {
                let ring = &src_pts[..n - 1];
                let ok_idx = ring.iter().position(|&p| self.is_ok(p, pad));
                if let Some(ok_idx) = ok_idx.filter(|&k| k > 0) {
                    let mut v: Vec<Pt> = Vec::with_capacity(n);
                    v.extend_from_slice(&ring[ok_idx..]);
                    v.extend_from_slice(&ring[..ok_idx]);
                    v.push(ring[ok_idx]);
                    src_pts = v;
                }
            }
        }

        let min_cos = f64::cos(self.net.min_crossing_angle_rad);
        if Self::is_main_line_tier(tier) {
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
            let ok_flags: Vec<bool> = samples.iter().map(|&p| self.is_ok(p, pad)).collect();
            let eval_gap = |s: usize, e: usize| -> GapSpan {
                let mut blocked = false;
                let mut platform = false;
                for p in &samples[s..=e] {
                    if !blocked && on_station_street_block(station, p[0], p[1], pad) {
                        blocked = true;
                    }
                    if !platform && on_station_platform(station, p[0], p[1], pad - 1.5) {
                        platform = true;
                    }
                }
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
                    can_straight = span <= self.max_station_crossing_m && along <= min_cos;
                }
                GapSpan { s, e, blocked, platform, can_straight }
            };
            let mut raw_gaps: Vec<GapSpan> = Vec::new();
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
                raw_gaps.push(eval_gap(i, j));
                i = j + 1;
            }
            // Merge consecutive gaps separated by a trapped clear pocket (< 55 m) whenever either gap cannot cross straight
            let mut merged_gaps: Vec<GapSpan> = Vec::new();
            for g in raw_gaps {
                if let Some(&prev_g) = merged_gaps.last() {
                    if !prev_g.can_straight || !g.can_straight {
                        let mut pocket_len = 0.0;
                        let mut k = prev_g.e + 1;
                        while k + 1 < g.s {
                            pocket_len += crate::math::len2(samples[k + 1][0] - samples[k][0], samples[k + 1][1] - samples[k][1]);
                            k += 1;
                        }
                        if pocket_len < 55.0 {
                            let last = merged_gaps.len() - 1;
                            merged_gaps[last] = eval_gap(prev_g.s, g.e);
                            continue;
                        }
                    }
                }
                merged_gaps.push(g);
            }

            let mut run: Vec<Pt> = Vec::new();
            let mut run_cut_start = false;
            let mut cursor = 0usize;
            for gi in 0..merged_gaps.len() {
                let g = merged_gaps[gi];
                if g.s == 0 {
                    run_cut_start = true;
                    cursor = g.e + 1;
                    continue;
                }
                if g.e + 1 >= samples.len() {
                    for k in cursor..g.s {
                        push_pt(&mut run, samples[k]);
                    }
                    self.cl_finish(&mut run, &mut run_cut_start, true, tier, width_m);
                    cursor = g.e + 1;
                    continue;
                }
                if g.can_straight {
                    for k in cursor..g.s {
                        push_pt(&mut run, samples[k]);
                    }
                    let from = samples[g.s - 1];
                    let to = samples[g.e + 1];
                    let mid: Pt = [(from[0] + to[0]) / 2.0, (from[1] + to[1]) / 2.0];
                    let bridge = g.platform || self.double_track_toward(mid);
                    let rails = self.rails_between(from, to);
                    self.net.add_crossing(self.ctx, from, to, tier, width_m, bridge, &rails);
                    cursor = g.e + 1;
                    continue;
                }
                // Pull anchor points back up to 45 m along the road.
                let pull_m = 45.0;
                let mut from_idx = g.s - 1;
                let mut walked_back = 0.0;
                while from_idx > cursor && walked_back < pull_m {
                    let d = crate::math::len2(samples[from_idx][0] - samples[from_idx - 1][0], samples[from_idx][1] - samples[from_idx - 1][1]);
                    if walked_back + d > pull_m && from_idx < g.s - 1 {
                        break;
                    }
                    walked_back += d;
                    from_idx -= 1;
                }
                let next_limit = if gi + 1 < merged_gaps.len() { merged_gaps[gi + 1].s - 1 } else { samples.len() - 1 };
                let mut to_idx = g.e + 1;
                let mut walked_fwd = 0.0;
                while to_idx < next_limit && walked_fwd < pull_m {
                    let d = crate::math::len2(samples[to_idx + 1][0] - samples[to_idx][0], samples[to_idx + 1][1] - samples[to_idx][1]);
                    if walked_fwd + d > pull_m && to_idx > g.e + 1 {
                        break;
                    }
                    walked_fwd += d;
                    to_idx += 1;
                }
                // `bypass.pts[0] === samples[fromIdx]` (array identity): true when the first route was
                // taken (its `pts[0]` is `samples[fromIdx]`), or the second one started at that very sample.
                let first = self.route_main_bypass(samples[from_idx], samples[to_idx], pad);
                let (bypass, use_pulled) = match first {
                    Some(b) => (Some(b), true),
                    None => {
                        if from_idx != g.s - 1 || to_idx != g.e + 1 {
                            (self.route_main_bypass(samples[g.s - 1], samples[g.e + 1], pad), from_idx == g.s - 1)
                        } else {
                            (None, false)
                        }
                    }
                };
                if let Some(bypass) = bypass {
                    let start_push = if use_pulled { from_idx } else { g.s - 1 };
                    let end_resume = if use_pulled { to_idx } else { g.e + 1 };
                    for k in cursor..=start_push {
                        push_pt(&mut run, samples[k]);
                    }
                    for k in 1..bypass.pts.len().saturating_sub(1) {
                        push_pt(&mut run, bypass.pts[k]);
                    }
                    for cr in &bypass.crossings {
                        self.net.add_crossing(self.ctx, cr.from, cr.to, tier, width_m, cr.bridge, &cr.rails);
                    }
                    cursor = end_resume;
                } else {
                    for k in cursor..g.s {
                        push_pt(&mut run, samples[k]);
                    }
                    self.cl_finish(&mut run, &mut run_cut_start, true, tier, width_m);
                    run_cut_start = true;
                    cursor = g.e + 1;
                }
            }
            for k in cursor..samples.len() {
                push_pt(&mut run, samples[k]);
            }
            self.cl_finish(&mut run, &mut run_cut_start, false, tier, width_m);
            return;
        }

        let mut run: Vec<Pt> = Vec::new();
        let mut run_cut_start = false;
        // The gap the street is in, from its last clear point: whether it met the building or
        // forecourt, and a platform or shed.
        struct Gap {
            from: Pt,
            blocked: bool,
            platform: bool,
        }
        let mut gap: Option<Gap> = None;
        let mut prev: Pt = src_pts[0];
        let visit = |this: &mut Self, p: Pt, run: &mut Vec<Pt>, run_cut_start: &mut bool, gap: &mut Option<Gap>, prev: &mut Pt| {
            if this.is_ok(p, pad) {
                if let Some(g) = gap.take() {
                    let span = crate::math::len2(p[0] - g.from[0], p[1] - g.from[1]);
                    let along = if span > 1e-9 {
                        (((p[0] - g.from[0]) * station.u[0] + (p[1] - g.from[1]) * station.u[1]) / span).abs()
                    } else {
                        1.0
                    };
                    if !g.blocked && !run.is_empty() && span <= this.max_station_crossing_m && along <= min_cos {
                        // Across the tracks: the street goes on, over a bridge or on the level.
                        let mid: Pt = [(g.from[0] + p[0]) / 2.0, (g.from[1] + p[1]) / 2.0];
                        let bridge = g.platform || this.double_track_toward(mid);
                        let rails = this.rails_between(g.from, p);
                        this.net.add_crossing(this.ctx, g.from, p, tier, width_m, bridge, &rails);
                    } else {
                        this.cl_finish(run, run_cut_start, true, tier, width_m);
                        *run_cut_start = true;
                    }
                }
                push_pt(run, p);
            } else {
                if gap.is_none() {
                    if run.is_empty() {
                        *run_cut_start = true;
                    }
                    *gap = Some(Gap { from: run.last().copied().unwrap_or(*prev), blocked: false, platform: false });
                }
                let g = gap.as_mut().unwrap();
                if !g.blocked {
                    g.blocked = on_station_street_block(station, p[0], p[1], pad);
                }
                if !g.platform {
                    g.platform = on_station_platform(station, p[0], p[1], pad - 1.5);
                }
            }
            *prev = p;
        };
        visit(self, src_pts[0], &mut run, &mut run_cut_start, &mut gap, &mut prev);
        for i in 1..src_pts.len() {
            let a = src_pts[i - 1];
            let b = src_pts[i];
            if gap.is_none() && !self.near(a, b, pad) {
                // Wholly clear of the station: straight on (a is already in the run).
                push_pt(&mut run, b);
                prev = b;
                continue;
            }
            let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
            let steps = f64::max(1.0, (len / 1.5).ceil());
            let n = steps as usize;
            for k in 1..=n {
                let t = k as f64 / steps;
                visit(self, [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], &mut run, &mut run_cut_start, &mut gap, &mut prev);
            }
        }
        let cut_end = gap.is_some();
        self.cl_finish(&mut run, &mut run_cut_start, cut_end, tier, width_m);
    }
}
