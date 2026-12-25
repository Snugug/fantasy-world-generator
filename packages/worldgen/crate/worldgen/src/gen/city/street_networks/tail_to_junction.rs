//! Nearest-street, forecourt, junction-trim, and goods-yard clearance queries for station-cut streets.

use super::generate_street_network::StreetNetworkState;
use super::station_street_cut::{CutLineState, Join, Piece};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, segment_intersection, Pt};
use crate::gen::city::station_layout::{on_station_footprint, on_station_platform, on_station_street_block};

impl CutLineState<'_, '_> {
    /// `clearWay`.
    fn clear_way(&self, a: Pt, b: Pt, pad: f64) -> bool {
        let station = Some(self.station);
        if on_station_footprint(station, b[0], b[1], 0.5, true) {
            return false;
        }
        let n = f64::max(1.0, (crate::math::len2(b[0] - a[0], b[1] - a[1]) / 3.0).ceil());
        let mut k = 1.0;
        while k < n {
            let x = a[0] + ((b[0] - a[0]) * k) / n;
            let y = a[1] + ((b[1] - a[1]) * k) / n;
            if on_station_footprint(station, x, y, pad, true) {
                return false;
            }
            if !self.ctx.is_dry(x, y, 0.5) {
                return false;
            }
            k += 1.0;
        }
        true
    }

    /// `nearestOn` (defaults `maxD = blockM`, `mainOnly = false`): distance from `e` to the nearest
    /// street other than `self_id`, and the point there, nearest first.
    pub(crate) fn nearest_on(&self, e: Pt, self_id: usize, max_d: f64, main_only: bool) -> Vec<(f64, Pt)> {
        let mut candidates: Vec<(f64, Pt)> = Vec::new();
        let yard: &[usize] = if main_only { &[] } else { &self.net.yard_road_lines };
        for &l in self.targets.iter().chain(self.links.iter()).chain(yard.iter()) {
            if l == self_id || self.dropped.contains(&l) {
                continue;
            }
            let line = &self.lines[l];
            if main_only && !StreetNetworkState::is_main_road_tier(line.tier) {
                continue;
            }
            for i in 0..line.pts.len().saturating_sub(1) {
                let a = line.pts[i];
                let b = line.pts[i + 1];
                let dx = b[0] - a[0];
                let dy = b[1] - a[1];
                let l2 = dx * dx + dy * dy;
                let t = if l2 > 1e-9 { crate::math::clamp_nan_hi(((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2, 0.0, 1.0) } else { 0.0 };
                let q: Pt = [a[0] + dx * t, a[1] + dy * t];
                let d = crate::math::len2(q[0] - e[0], q[1] - e[1]);
                if d <= max_d {
                    candidates.push((d, q));
                }
            }
        }
        candidates.sort_by(|&p, &q| p.0.total_cmp(&q.0));
        candidates
    }

    /// `atForecourt`: a street ending on the forecourt's front ends at the station, joined to it.
    pub(super) fn at_forecourt(&self, e: Pt, pad: f64) -> bool {
        let Some(b) = &self.station.building else { return false };
        let fc = &b.forecourt;
        for i in 0..fc.len() {
            let a = fc[i];
            let b = fc[(i + 1) % fc.len()];
            if dist_point_to_segment_sq(e[0], e[1], a[0], a[1], b[0], b[1]) <= f64::powf(pad + 3.0, 2.0) {
                return true;
            }
        }
        false
    }

    /// `tailToJunction` (default `maxLen = blockM`): the piece from its `atStart` end back to the first
    /// place another street meets it, more than 3 m in: the tail's length and the piece without it.
    pub(super) fn tail_to_junction(&self, line: usize, at_start: bool, max_len: f64) -> Option<(f64, Vec<Pt>)> {
        let l_line = &self.lines[line];
        let pts: Vec<Pt> = if at_start { l_line.pts.clone() } else { l_line.pts.iter().rev().copied().collect() };
        let mut walked = 0.0;
        for i in 0..pts.len().saturating_sub(1) {
            let (a, b) = (pts[i], pts[i + 1]);
            let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
            if let Some((best, bp)) = self.first_junction_on(line, a, b, walked) {
                if best <= seg_len + 3.0 {
                    let mut rest: Vec<Pt> = Vec::with_capacity(pts.len() - i);
                    rest.push(bp);
                    rest.extend_from_slice(&pts[i + 1..]);
                    if rest.len() > 2 && crate::math::len2(rest[1][0] - bp[0], rest[1][1] - bp[1]) < 1e-6 {
                        rest.remove(1);
                    }
                    if !at_start {
                        rest.reverse();
                    }
                    return Some((walked + best, rest));
                }
            }
            walked += seg_len;
            if walked > max_len {
                return None;
            }
        }
        None
    }

    /// The nearest point along segment `a`–`b` of `line` (already `walked` metres in) where another
    /// street (main roads only for a main line; any but a bridge else) crosses it or ends on it,
    /// off the station and more than 3 m in: its distance from `a` and the point.
    fn first_junction_on(&self, line: usize, a: Pt, b: Pt, walked: f64) -> Option<(f64, Pt)> {
        let l_line = &self.lines[line];
        let main_only = Self::is_main_line_tier(l_line.tier);
        let line_pad = l_line.width_m * 0.5;
        let mut best = f64::INFINITY;
        let mut best_pt: Option<Pt> = None;
        for &l in self.targets.iter().chain(self.links.iter()) {
            if l == line || self.dropped.contains(&l) {
                continue;
            }
            let other = &self.lines[l];
            if if main_only { !StreetNetworkState::is_main_road_tier(other.tier) } else { other.tier == CityStreetTier::Bridge } {
                continue;
            }
            for k in 0..other.pts.len().saturating_sub(1) {
                let c = other.pts[k];
                let d = other.pts[k + 1];
                let hit = segment_intersection(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1]);
                let mut hits: Vec<Pt> = Vec::with_capacity(3);
                if let Some(h) = hit {
                    hits.push([h.x, h.y]);
                }
                for e in [c, d] {
                    if dist_point_to_segment_sq(e[0], e[1], a[0], a[1], b[0], b[1]) < 9.0 {
                        hits.push(e);
                    }
                }
                for h in hits {
                    if on_station_footprint(Some(self.station), h[0], h[1], line_pad, true) {
                        continue;
                    }
                    let t = crate::math::len2(h[0] - a[0], h[1] - a[1]);
                    if walked + t > 3.0 && t < best {
                        best = t;
                        best_pt = Some(h);
                    }
                }
            }
        }
        best_pt.map(|p| (best, p))
    }

    #[inline]
    pub(super) fn end_of(&self, line: usize, at_start: bool) -> Pt {
        let pts = &self.lines[line].pts;
        if at_start {
            pts[0]
        } else {
            pts[pts.len() - 1]
        }
    }

    /// `joinOf`: how a cut end joins the network (`None`: not at all).
    pub(super) fn join_of(&self, pc: Piece, at_start: bool) -> Option<Join> {
        let line = &self.lines[pc.line];
        let main_only = Self::is_main_line_tier(line.tier);
        let e = self.end_of(pc.line, at_start);
        let pad = line.width_m * 0.5 + 1.5;
        let block_m = self.block_m;
        if self.at_forecourt(e, pad) {
            return Some(Join::Joined);
        }
        let cands = self.nearest_on(e, pc.line, block_m, main_only);
        if !cands.is_empty() && cands[0].0 < 3.0 {
            return Some(Join::Joined);
        }
        if self.approach_joined {
            let approach = self.approach.unwrap();
            if crate::math::len2(approach[0] - e[0], approach[1] - e[1]) <= block_m && self.clear_way(e, approach, pad) {
                return Some(Join::Link(approach));
            }
        }
        let q = cands.iter().find(|(_, p)| self.clear_way(e, *p, pad)).map(|c| c.1);
        if main_only {
            if let Some(q) = q {
                return Some(Join::Link(q));
            }
            // Try routing the arterial smoothly around or squarely over the station to a nearby arterial
            let wide_cands = self.nearest_on(e, pc.line, self.net.base_radius_m * 0.85, true);
            for &(_, p) in wide_cands.iter().take(12) {
                if let Some(bp) = self.route_main_bypass(e, p, pad) {
                    return Some(Join::Bypass(bp));
                }
            }
            let tail = self.tail_to_junction(pc.line, at_start, block_m);
            if let Some((len, rest)) = tail {
                if len < block_m && rest.len() >= 2 {
                    return Some(Join::Trim(rest));
                }
            }
            return None;
        }
        let tail = self.tail_to_junction(pc.line, at_start, block_m);
        if let Some((len, rest)) = tail {
            if len < block_m && rest.len() >= 2 {
                return Some(Join::Trim(rest));
            }
        }
        q.map(Join::Link)
    }

    /// `cutEnds`: `true` for a cut start, `false` for a cut end.
    #[inline]
    pub(super) fn cut_ends(pc: Piece) -> Vec<bool> {
        let mut v = Vec::with_capacity(2);
        if pc.cut_start {
            v.push(true);
        }
        if pc.cut_end {
            v.push(false);
        }
        v
    }

    /// `yardWay`.
    pub(crate) fn yard_way(&self, a: Pt, b: Pt, half: f64, across_main: bool) -> bool {
        let station = self.station;
        let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
        if len < 1e-9 {
            return false;
        }
        for &ti in &self.main_tracks {
            let t = &station.tracks[ti].pts;
            for i in 0..t.len().saturating_sub(1) {
                let p = t[i];
                let q = t[i + 1];
                if segment_intersection(a[0], a[1], b[0], b[1], p[0], p[1], q[0], q[1]).is_none() {
                    continue;
                }
                if !across_main {
                    return false;
                }
                let tl = crate::math::len2(q[0] - p[0], q[1] - p[1]);
                let sin = ((b[0] - a[0]) * (q[1] - p[1]) - (b[1] - a[1]) * (q[0] - p[0])).abs() / (len * f64::max(tl, 1e-9));
                if sin < f64::sin(self.net.min_crossing_angle_rad) {
                    return false;
                }
            }
        }
        let n = f64::max(1.0, (len / 1.5).ceil());
        let clear = f64::powf(2.0 + half + 0.5, 2.0);
        let mut k = 0.0;
        while k <= n {
            let x = a[0] + ((b[0] - a[0]) * k) / n;
            let y = a[1] + ((b[1] - a[1]) * k) / n;
            if on_station_street_block(station, x, y, half) || on_station_platform(station, x, y, half) {
                return false;
            }
            if !self.ctx.is_dry(x, y, 0.5) {
                return false;
            }
            if !across_main {
                for &ti in &self.main_tracks {
                    let t = &station.tracks[ti].pts;
                    for i in 0..t.len().saturating_sub(1) {
                        if dist_point_to_segment_sq(x, y, t[i][0], t[i][1], t[i + 1][0], t[i + 1][1]) < clear {
                            return false;
                        }
                    }
                }
            }
            k += 1.0;
        }
        true
    }
}
