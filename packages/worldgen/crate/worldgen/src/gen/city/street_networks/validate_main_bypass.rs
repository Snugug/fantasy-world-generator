//! `validateMainBypass` (part of route-main-bypass.ts): whether a candidate way round or over the station can be
//! built, and the crossings of the station's ground it would need.

use super::street_network_cut_line_args::{BypassCrossing, CutLineState, ValidBypass};
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::station_layout::{on_station_footprint, on_station_platform, on_station_street_block};

/// The walk along a candidate bypass: the crossing of the station's ground under way and those found.
struct BypassWalk<'v, 'n, 'c> {
    cut: &'v CutLineState<'n, 'c>,
    pad: f64,
    min_cos: f64,
    /// The stretch on the station's ground being crossed: where it began, and whether it passes a platform.
    gap: Option<(Pt, bool)>,
    prev_clear: Option<Pt>,
    found: Vec<BypassCrossing>,
}

impl BypassWalk<'_, '_, '_> {
    /// Visits one point of the candidate: false where the way cannot be built through it.
    fn check_pt(&mut self, p: Pt) -> bool {
        let station = self.cut.station;
        let ctx = self.cut.ctx;
        let pad = self.pad;
        if !ctx.is_dry(p[0], p[1], 0.5) {
            return false;
        }
        if on_station_street_block(station, p[0], p[1], pad) {
            return false;
        }
        let on_fp = on_station_footprint(Some(station), p[0], p[1], pad, true);
        if !on_fp {
            if let Some((g_from, g_platform)) = self.gap {
                let span = crate::math::len2(p[0] - g_from[0], p[1] - g_from[1]);
                let along = if span > 1e-9 {
                    (((p[0] - g_from[0]) * station.u[0] + (p[1] - g_from[1]) * station.u[1]) / span).abs()
                } else {
                    1.0
                };
                if span > self.cut.max_station_crossing_m || along > self.min_cos {
                    return false;
                }
                let mid: Pt = [(g_from[0] + p[0]) / 2.0, (g_from[1] + p[1]) / 2.0];
                self.found.push(BypassCrossing {
                    from: g_from,
                    to: p,
                    bridge: g_platform || self.cut.double_track_toward(mid),
                    rails: self.cut.rails_between(g_from, p),
                });
                self.gap = None;
            }
            self.prev_clear = Some(p);
        } else {
            if self.gap.is_none() {
                let Some(pc) = self.prev_clear else { return false };
                self.gap = Some((pc, false));
            }
            let g = self.gap.as_mut().unwrap();
            if !g.1 {
                g.1 = on_station_platform(station, p[0], p[1], pad - 1.5);
            }
        }
        true
    }
}

impl CutLineState<'_, '_> {
    /// `validateMainBypass`.
    pub(crate) fn validate_main_bypass(&self, cand_pts: &[Pt], pad: f64) -> Option<ValidBypass> {
        // Collapse consecutive duplicate points
        let mut clean: Vec<Pt> = vec![cand_pts[0]];
        for &p in &cand_pts[1..] {
            let last = clean[clean.len() - 1];
            if crate::math::len2(p[0] - last[0], p[1] - last[1]) > 0.5 {
                clean.push(p);
            }
        }
        if clean.len() < 2 {
            return None;
        }
        let min_cos = f64::cos(self.net.min_crossing_angle_rad);
        let mut walk = BypassWalk { cut: self, pad, min_cos, gap: None, prev_clear: None, found: Vec::new() };
        if !walk.check_pt(clean[0]) {
            return None;
        }
        for i in 1..clean.len() {
            // Never bend a street while inside the station footprint.
            if walk.gap.is_some() {
                return None;
            }
            let a = clean[i - 1];
            let b = clean[i];
            let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
            let steps = f64::max(1.0, (len / 1.5).ceil());
            let n = steps as usize;
            for k in 1..=n {
                let t = k as f64 / steps;
                if !walk.check_pt([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) {
                    return None;
                }
            }
        }
        if walk.gap.is_some() {
            return None;
        }
        let found_crossings = walk.found;
        let len = polyline_length(&clean);
        let score = len + found_crossings.len() as f64 * 35.0;
        Some(ValidBypass { pts: clean, crossings: found_crossings, score })
    }
}
