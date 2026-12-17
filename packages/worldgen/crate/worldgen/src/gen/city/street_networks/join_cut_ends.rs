//! Part of tail-to-junction.ts: the street ends cut at the station joined back to the network —
//! to the station approach or the nearest street within a block, around the station for an
//! arterial, or trimmed back to their last junction — and short pieces that cannot be joined
//! dropped.

use rustc_hash::FxHashMap;

use super::add_line_body::raw_line;
use super::street_network_cut_line_args::{CutLineState, Join, Piece, NO_LINE};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{polyline_length, Pt};
use crate::gen::city::station_layout::{on_station_footprint, StationTrackRole};

impl CutLineState<'_, '_> {
    /// Part of `streetNetworkCutLine`: `approach`, `clearWay`, `dropped`, `links`, `targets`,
    /// `nearestOn` and what goes with them: cut ends are joined to the station approach or the
    /// nearest street within a block, else short pieces are dropped.
    pub(crate) fn tail_to_junction_part(&mut self) {
        self.approach = self.station.building.as_ref().map(|b| b.approach);
        self.mark_station_ends();
        self.approach_joined = match self.approach {
            Some(a) => self.nearest_on(a, NO_LINE, self.block_m, false).first().map(|c| c.0).unwrap_or(f64::INFINITY) < 3.0,
            None => false,
        };
        // First the short pieces no end of which can be joined go, then the rest are joined to what is left.
        self.drop_unjoinable_short_pieces();
        self.join_pieces();
        self.drop_loose_short_pieces();
        // The goods yard's cart roads are entered from the street: `mainTracks`.
        self.main_tracks = self
            .station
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

    /// The streets joined to (`targets`), and a piece for every street ending at the station,
    /// whether this pass cut it or an earlier one stopped it short.
    fn mark_station_ends(&mut self) {
        let station = self.station;
        // Streets under 4 m are dropped below: nothing joins to them.
        self.targets = self
            .out
            .iter()
            .copied()
            .filter(|&l| self.lines[l].tier != CityStreetTier::RailSpur && !self.is_yard.contains(&l) && polyline_length(&self.lines[l].pts) >= 4.0)
            .collect();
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
    }

    /// Drops, round by round, every piece shorter than a block with a cut end `loose` says joins
    /// nothing (main lines too unless `skip_main`).
    fn drop_short_pieces(&mut self, skip_main: bool, loose: impl Fn(&Self, Piece, bool) -> bool) {
        let block_m = self.block_m;
        let mut changed = true;
        let mut round = 0;
        while changed && round < 4 {
            changed = false;
            for pi in 0..self.pieces.len() {
                let pc = self.pieces[pi];
                if self.dropped.contains(&pc.line)
                    || (skip_main && Self::is_main_line_tier(self.lines[pc.line].tier))
                    || polyline_length(&self.lines[pc.line].pts) >= block_m
                {
                    continue;
                }
                if Self::cut_ends(pc).into_iter().any(|at_start| loose(self, pc, at_start)) {
                    self.dropped.insert(pc.line);
                    changed = true;
                }
            }
            round += 1;
        }
    }

    /// The short pieces no end of which can be joined go first.
    fn drop_unjoinable_short_pieces(&mut self) {
        self.drop_short_pieces(true, |s, pc, at_start| s.join_of(pc, at_start).is_none());
    }

    /// Trimming one street back to a junction can leave another short street ending where it was:
    /// drop any piece shorter than a block left with an end on nothing (until none goes).
    fn drop_loose_short_pieces(&mut self) {
        for k in 0..self.links.len() {
            let l = self.links[k];
            self.pieces.push(Piece { line: l, cut_start: true, cut_end: true });
        }
        self.drop_short_pieces(false, |s, pc, at_start| {
            let e = s.end_of(pc.line, at_start);
            if s.at_forecourt(e, s.lines[pc.line].width_m * 0.5 + 1.5) {
                return false;
            }
            let c = s.nearest_on(e, pc.line, s.block_m, false);
            !(!c.is_empty() && c[0].0 < 3.0)
        });
    }

    /// Joins every cut end of every piece left, up to three passes while any end changes.
    fn join_pieces(&mut self) {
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
                    if self.apply_join(pc, at_start, j) {
                        break;
                    }
                }
            }
            if !pass_changed {
                break;
            }
        }
    }

    /// Carries out join `j` of the piece's end; `true` when the piece was dropped.
    fn apply_join(&mut self, pc: Piece, at_start: bool, j: Option<Join>) -> bool {
        let (tier, width_m) = (self.lines[pc.line].tier, self.lines[pc.line].width_m);
        match j {
            None => {
                // No way on within a block: the street ends at its last junction short of the station.
                match self.tail_to_junction(pc.line, at_start, f64::INFINITY) {
                    Some((_, rest)) if rest.len() >= 2 && polyline_length(&rest) >= 4.0 => self.lines[pc.line].pts = rest,
                    _ => {
                        self.dropped.insert(pc.line);
                    }
                }
                self.dropped.contains(&pc.line)
            }
            Some(Join::Trim(trim)) => {
                // A tail trimmed to nothing (the junction at its far end) goes whole.
                if polyline_length(&trim) < 4.0 {
                    self.dropped.insert(pc.line);
                } else {
                    self.lines[pc.line].pts = trim;
                }
                self.dropped.contains(&pc.line)
            }
            Some(Join::Bypass(bp)) => {
                let id = self.lines.len();
                self.lines.push(raw_line(tier, bp.pts, width_m));
                self.links.push(id);
                for cr in &bp.crossings {
                    self.net.add_crossing(self.ctx, cr.from, cr.to, tier, width_m, cr.bridge, &cr.rails);
                }
                false
            }
            Some(Join::Link(q)) => {
                let e = self.end_of(pc.line, at_start);
                // Run a metre into the street joined, so a short link is kept.
                let d = crate::math::len2(q[0] - e[0], q[1] - e[1]);
                let over: Pt = if d > 1e-6 { [q[0] + ((q[0] - e[0]) / d) * 1.0, q[1] + ((q[1] - e[1]) / d) * 1.0] } else { q };
                let id = self.lines.len();
                self.lines.push(raw_line(tier, vec![e, if d < 4.0 { over } else { q }], width_m));
                self.links.push(id);
                false
            }
            Some(Join::Joined) => unreachable!(),
        }
    }
}
