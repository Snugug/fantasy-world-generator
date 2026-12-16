//! Port of packages/generator/src/city/street-networks/tail-to-junction.ts.

use rustc_hash::FxHashMap;

use super::add_line_body::raw_line;
use super::generate_street_network::StreetNetworkState;
use super::street_network_cut_line_args::{CutLineState, Join, Piece, NO_LINE};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, polyline_length, segment_intersection, Pt};
use crate::gen::city::station_layout::{on_station_footprint, on_station_platform, on_station_street_block, StationTrackRole};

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
                let t = if l2 > 1e-9 { f64::max(0.0, f64::min(1.0, ((e[0] - a[0]) * dx + (e[1] - a[1]) * dy) / l2)) } else { 0.0 };
                let q: Pt = [a[0] + dx * t, a[1] + dy * t];
                let d = crate::math::len2(q[0] - e[0], q[1] - e[1]);
                if d <= max_d {
                    candidates.push((d, q));
                }
            }
        }
        candidates.sort_by(|&p, &q| crate::ord(p.0 - q.0));
        candidates
    }

    /// `atForecourt`: a street ending on the forecourt's front ends at the station, joined to it.
    fn at_forecourt(&self, e: Pt, pad: f64) -> bool {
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
    fn tail_to_junction(&self, line: usize, at_start: bool, max_len: f64) -> Option<(f64, Vec<Pt>)> {
        let l_line = &self.lines[line];
        let main_only = Self::is_main_line_tier(l_line.tier);
        let line_pad = l_line.width_m * 0.5;
        let pts: Vec<Pt> = if at_start { l_line.pts.clone() } else { l_line.pts.iter().rev().copied().collect() };
        let mut walked = 0.0;
        for i in 0..pts.len().saturating_sub(1) {
            let a = pts[i];
            let b = pts[i + 1];
            let seg_len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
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
            if let Some(bp) = best_pt {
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

    #[inline]
    fn end_of(&self, line: usize, at_start: bool) -> Pt {
        let pts = &self.lines[line].pts;
        if at_start {
            pts[0]
        } else {
            pts[pts.len() - 1]
        }
    }

    /// `joinOf`: how a cut end joins the network (`None`: not at all).
    fn join_of(&self, pc: Piece, at_start: bool) -> Option<Join> {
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
    fn cut_ends(pc: Piece) -> Vec<bool> {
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

    /// Part of `streetNetworkCutLine`: `approach`, `clearWay`, `dropped`, `links`, `targets`,
    /// `nearestOn` and what goes with them: cut ends are joined to the station approach or the
    /// nearest street within a block, else short pieces are dropped.
    pub(crate) fn tail_to_junction_part(&mut self) {
        let station = self.station;
        let block_m = self.block_m;
        self.approach = station.building.as_ref().map(|b| b.approach);
        // Streets under 4 m are dropped below: nothing joins to them.
        self.targets = self
            .out
            .iter()
            .copied()
            .filter(|&l| {
                self.lines[l].tier != CityStreetTier::RailSpur && !self.is_yard.contains(&l) && polyline_length(&self.lines[l].pts) >= 4.0
            })
            .collect();
        // Every street ending at the station counts, whether this pass cut it or an earlier one stopped it short.
        let listed: FxHashMap<usize, usize> = self.pieces.iter().enumerate().map(|(i, pc)| (pc.line, i)).collect();
        for ti in 0..self.targets.len() {
            let l = self.targets[ti];
            let line = &self.lines[l];
            if line.tier == CityStreetTier::Bridge || line.pts.len() < 2 {
                continue;
            }
            let pad = line.width_m * 0.5 + 1.5;
            let e0 = line.pts[0];
            let e1 = line.pts[line.pts.len() - 1];
            if crate::math::len2(e0[0] - e1[0], e0[1] - e1[1]) < 4.0 {
                continue; // closed loop
            }
            let c0 = on_station_footprint(Some(station), e0[0], e0[1], pad + 10.0, true);
            let c1 = on_station_footprint(Some(station), e1[0], e1[1], pad + 10.0, true);
            if let Some(&pi) = listed.get(&l) {
                let pc = &mut self.pieces[pi];
                pc.cut_start = pc.cut_start || c0;
                pc.cut_end = pc.cut_end || c1;
            } else if c0 || c1 {
                self.pieces.push(Piece { line: l, cut_start: c0, cut_end: c1 });
            }
        }
        self.approach_joined = match self.approach {
            Some(a) => self.nearest_on(a, NO_LINE, block_m, false).first().map(|c| c.0).unwrap_or(f64::INFINITY) < 3.0,
            None => false,
        };

        // First the short pieces no end of which can be joined go, then the rest are joined to what is left.
        let mut changed = true;
        let mut round = 0;
        while changed && round < 4 {
            changed = false;
            for pi in 0..self.pieces.len() {
                let pc = self.pieces[pi];
                if self.dropped.contains(&pc.line)
                    || Self::is_main_line_tier(self.lines[pc.line].tier)
                    || polyline_length(&self.lines[pc.line].pts) >= block_m
                {
                    continue;
                }
                if Self::cut_ends(pc).into_iter().any(|at_start| self.join_of(pc, at_start).is_none()) {
                    self.dropped.insert(pc.line);
                    changed = true;
                }
            }
            round += 1;
        }
        for _pass in 0..3 {
            let mut pass_changed = false;
            for pi in 0..self.pieces.len() {
                let pc = self.pieces[pi];
                if self.dropped.contains(&pc.line) {
                    continue;
                }
                for at_start in Self::cut_ends(pc) {
                    let j = self.join_of(pc, at_start);
                    if matches!(j, Some(Join::Joined)) {
                        continue;
                    }
                    pass_changed = true;
                    match j {
                        None => {
                            // No way on within a block: the street ends at its last junction short of the station.
                            let tail = self.tail_to_junction(pc.line, at_start, f64::INFINITY);
                            match tail {
                                Some((_, rest)) if rest.len() >= 2 && polyline_length(&rest) >= 4.0 => {
                                    self.lines[pc.line].pts = rest;
                                }
                                _ => {
                                    self.dropped.insert(pc.line);
                                }
                            }
                            if self.dropped.contains(&pc.line) {
                                break;
                            }
                            continue;
                        }
                        Some(Join::Trim(trim)) => {
                            // A tail trimmed to nothing (the junction at its far end) goes whole.
                            if polyline_length(&trim) < 4.0 {
                                self.dropped.insert(pc.line);
                            } else {
                                self.lines[pc.line].pts = trim;
                            }
                            if self.dropped.contains(&pc.line) {
                                break;
                            }
                            continue;
                        }
                        Some(Join::Bypass(bp)) => {
                            let (tier, width_m) = (self.lines[pc.line].tier, self.lines[pc.line].width_m);
                            let id = self.lines.len();
                            self.lines.push(raw_line(tier, bp.pts, width_m));
                            self.links.push(id);
                            for cr in &bp.crossings {
                                self.net.add_crossing(self.ctx, cr.from, cr.to, tier, width_m, cr.bridge, &cr.rails);
                            }
                            continue;
                        }
                        Some(Join::Link(q)) => {
                            let e = self.end_of(pc.line, at_start);
                            // Run a metre into the street joined, so a short link is kept.
                            let d = crate::math::len2(q[0] - e[0], q[1] - e[1]);
                            let over: Pt = if d > 1e-6 { [q[0] + ((q[0] - e[0]) / d) * 1.0, q[1] + ((q[1] - e[1]) / d) * 1.0] } else { q };
                            let (tier, width_m) = (self.lines[pc.line].tier, self.lines[pc.line].width_m);
                            let id = self.lines.len();
                            self.lines.push(raw_line(tier, vec![e, if d < 4.0 { over } else { q }], width_m));
                            self.links.push(id);
                        }
                        Some(Join::Joined) => unreachable!(),
                    }
                }
            }
            if !pass_changed {
                break;
            }
        }
        // Trimming one street back to a junction can leave another short street ending where it was:
        // drop any piece shorter than a block left with an end on nothing (until none goes).
        for k in 0..self.links.len() {
            let l = self.links[k];
            self.pieces.push(Piece { line: l, cut_start: true, cut_end: true });
        }
        let mut changed = true;
        let mut round = 0;
        while changed && round < 4 {
            changed = false;
            for pi in 0..self.pieces.len() {
                let pc = self.pieces[pi];
                if self.dropped.contains(&pc.line) || polyline_length(&self.lines[pc.line].pts) >= block_m {
                    continue;
                }
                let loose = Self::cut_ends(pc).into_iter().any(|at_start| {
                    let e = self.end_of(pc.line, at_start);
                    if self.at_forecourt(e, self.lines[pc.line].width_m * 0.5 + 1.5) {
                        return false;
                    }
                    let c = self.nearest_on(e, pc.line, block_m, false);
                    !(!c.is_empty() && c[0].0 < 3.0)
                });
                if loose {
                    self.dropped.insert(pc.line);
                    changed = true;
                }
            }
            round += 1;
        }
        // The goods yard's cart roads are entered from the street: `mainTracks`.
        self.main_tracks = station
            .tracks
            .iter()
            .enumerate()
            .filter(|(ti, t)| {
                !self.is_freight_track(*ti)
                    && t.role != StationTrackRole::Siding
                    && t.role != StationTrackRole::Headshunt
                    && t.role != StationTrackRole::GoodsLead
            })
            .map(|(ti, _)| ti)
            .collect();
    }
}
