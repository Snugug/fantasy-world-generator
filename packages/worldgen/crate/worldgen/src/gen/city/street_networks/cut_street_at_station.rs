//! Cutting one street where it meets the station.

use super::hub_avenues_and_crossings::CarriedStreet;
use super::station_street_cut::{CutLineState, Piece};
use super::street_line_emitter::raw_line;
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
pub(super) fn push_pt(run: &mut Vec<Pt>, p: Pt) {
    match run.last() {
        Some(last) if (last[0] - p[0]).abs() + (last[1] - p[1]).abs() <= 1e-6 => {}
        _ => run.push(p),
    }
}

/// What cutting one street around the station reads: its tier and width, the pad kept clear of
/// the station, and the cosine of the sharpest angle a crossing may make with the tracks.
#[derive(Clone, Copy)]
pub(super) struct LineCut {
    pub(super) tier: CityStreetTier,
    pub(super) width_m: f64,
    pub(super) pad: f64,
    pub(super) min_cos: f64,
}

/// The gap a side street is in, from its last clear point: whether it met the building or
/// forecourt, and a platform or shed.
struct Gap {
    from: Pt,
    blocked: bool,
    platform: bool,
}

/// A side street being rebuilt sample by sample.
struct SideRun {
    run: Vec<Pt>,
    run_cut_start: bool,
    gap: Option<Gap>,
    prev: Pt,
}

impl CutLineState<'_, '_> {
    /// `finish`.
    pub(super) fn cl_finish(&mut self, run: &mut Vec<Pt>, run_cut_start: &mut bool, cut_end: bool, tier: CityStreetTier, width_m: f64) {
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
    pub(super) fn is_ok(&self, p: Pt, pad: f64) -> bool {
        !on_station_footprint(Some(self.station), p[0], p[1], pad, true)
    }

    /// Cuts every non-rail, non-yard raw street line where it intersects the station footprint.
    pub(crate) fn cut_all_streets(&mut self) {
        for item in 0..self.lines.len() {
            self.cut_line_item(item);
        }
    }

    /// `cutLine`.
    fn cut_line_item(&mut self, item: usize) {
        let (tier, width_m) = (self.lines[item].tier, self.lines[item].width_m);
        if tier == CityStreetTier::RailSpur || self.is_yard.contains(&item) {
            self.out.push(item);
            return;
        }
        let pad = width_m * 0.5 + 1.5;
        let touches = self.lines[item].pts.windows(2).any(|w| self.near(w[0], w[1], pad));
        if !touches {
            self.out.push(item);
            return;
        }
        let src_pts = self.seam_clear_of_station(self.lines[item].pts.clone(), pad);
        let lc = LineCut { tier, width_m, pad, min_cos: f64::cos(self.net.min_crossing_angle_rad) };
        if Self::is_main_line_tier(tier) {
            self.cut_main_line(&src_pts, lc);
        } else {
            self.cut_side_street(&src_pts, lc);
        }
    }

    /// A closed loop rotated so its seam vertex lies clear of the station.
    fn seam_clear_of_station(&self, src_pts: Vec<Pt>, pad: f64) -> Vec<Pt> {
        let n = src_pts.len();
        let closed = n >= 4 && crate::math::len2(src_pts[0][0] - src_pts[n - 1][0], src_pts[0][1] - src_pts[n - 1][1]) < 1.0;
        if !closed || self.is_ok(src_pts[0], pad) {
            return src_pts;
        }
        let ring = &src_pts[..n - 1];
        let Some(ok_idx) = ring.iter().position(|&p| self.is_ok(p, pad)).filter(|&k| k > 0) else { return src_pts };
        let mut v: Vec<Pt> = Vec::with_capacity(n);
        v.extend_from_slice(&ring[ok_idx..]);
        v.extend_from_slice(&ring[..ok_idx]);
        v.push(ring[ok_idx]);
        v
    }

    /// Cuts side street `src_pts` where it enters the station, carrying it across the tracks where
    /// it can cross straight.
    fn cut_side_street(&mut self, src_pts: &[Pt], lc: LineCut) {
        let mut side = SideRun { run: Vec::new(), run_cut_start: false, gap: None, prev: src_pts[0] };
        self.visit_side_point(src_pts[0], &mut side, lc);
        for i in 1..src_pts.len() {
            let a = src_pts[i - 1];
            let b = src_pts[i];
            if side.gap.is_none() && !self.near(a, b, lc.pad) {
                // Wholly clear of the station: straight on (a is already in the run).
                push_pt(&mut side.run, b);
                side.prev = b;
                continue;
            }
            let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
            let steps = f64::max(1.0, (len / 1.5).ceil());
            let n = steps as usize;
            for k in 1..=n {
                let t = k as f64 / steps;
                self.visit_side_point([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], &mut side, lc);
            }
        }
        let cut_end = side.gap.is_some();
        self.cl_finish(&mut side.run, &mut side.run_cut_start, cut_end, lc.tier, lc.width_m);
    }

    /// Takes side-street sample `p`: clear of the station it ends any gap (crossing it or cutting
    /// the street) and joins the run; inside, it opens or extends the gap.
    fn visit_side_point(&mut self, p: Pt, side: &mut SideRun, lc: LineCut) {
        let station = self.station;
        if self.is_ok(p, lc.pad) {
            if let Some(g) = side.gap.take() {
                self.close_side_gap(g, p, side, lc);
            }
            push_pt(&mut side.run, p);
        } else {
            if side.gap.is_none() {
                if side.run.is_empty() {
                    side.run_cut_start = true;
                }
                side.gap = Some(Gap { from: side.run.last().copied().unwrap_or(side.prev), blocked: false, platform: false });
            }
            let g = side.gap.as_mut().unwrap();
            if !g.blocked {
                g.blocked = on_station_street_block(station, p[0], p[1], lc.pad);
            }
            if !g.platform {
                g.platform = on_station_platform(station, p[0], p[1], lc.pad - 1.5);
            }
        }
        side.prev = p;
    }

    /// Ends gap `g` at clear point `p`: across the tracks the street goes on over a bridge or on
    /// the level; otherwise it is cut.
    fn close_side_gap(&mut self, g: Gap, p: Pt, side: &mut SideRun, lc: LineCut) {
        let station = self.station;
        let span = crate::math::len2(p[0] - g.from[0], p[1] - g.from[1]);
        let along = if span > 1e-9 {
            (((p[0] - g.from[0]) * station.u[0] + (p[1] - g.from[1]) * station.u[1]) / span).abs()
        } else {
            1.0
        };
        if !g.blocked && !side.run.is_empty() && span <= self.max_station_crossing_m && along <= lc.min_cos {
            let mid: Pt = [(g.from[0] + p[0]) / 2.0, (g.from[1] + p[1]) / 2.0];
            let bridge = g.platform || self.double_track_toward(mid);
            let rails = self.rails_between(g.from, p);
            self.net.add_crossing(self.ctx, g.from, p, CarriedStreet { tier: lc.tier, width_m: lc.width_m }, bridge, &rails);
        } else {
            self.cl_finish(&mut side.run, &mut side.run_cut_start, true, lc.tier, lc.width_m);
            side.run_cut_start = true;
        }
    }
}
