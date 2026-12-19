//! Port of packages/generator/src/city/street-networks/route-main-bypass.ts.

use super::generate_street_network::RailHit;
use super::street_network_cut_line_args::{CutLineState, ValidBypass};
use crate::core::CityStreetTier;
use crate::gen::city::geom_helpers::{polyline_length, segment_intersection, Pt};
use crate::gen::city::station_layout::{on_station_street_block, segment_near_station};

/// Both ends of a bypass, in the world and in station local (s, y) coordinates.
#[derive(Clone, Copy)]
struct BypassEnds {
    from: Pt,
    to: Pt,
    s0: f64,
    y0: f64,
    s1: f64,
    y1: f64,
}

impl CutLineState<'_, '_> {
    /// Part of `streetNetworkCutLine`: the building + forecourt bounds in station local (s, y)
    /// coordinates (`bS0`..`bY1`); the rest of the part is the methods below.
    pub(crate) fn route_main_bypass_part(&mut self) {
        if let Some(b) = &self.station.building {
            for &p in b.ring.iter().chain(b.forecourt.iter()) {
                let s = self.along_of(p);
                let y = self.across_of(p);
                if s < self.b_s0 {
                    self.b_s0 = s;
                }
                if s > self.b_s1 {
                    self.b_s1 = s;
                }
                if y < self.b_y0 {
                    self.b_y0 = y;
                }
                if y > self.b_y1 {
                    self.b_y1 = y;
                }
            }
        }
    }

    /// `isMainLine`.
    #[inline]
    pub(crate) fn is_main_line_tier(tier: CityStreetTier) -> bool {
        tier == CityStreetTier::Arterial || tier == CityStreetTier::Causeway
    }

    #[inline]
    pub(crate) fn along_of(&self, p: Pt) -> f64 {
        let st = self.station;
        (p[0] - st.hub[0]) * st.u[0] + (p[1] - st.hub[1]) * st.u[1]
    }

    #[inline]
    pub(crate) fn across_of(&self, p: Pt) -> f64 {
        let st = self.station;
        (p[0] - st.hub[0]) * st.l[0] + (p[1] - st.hub[1]) * st.l[1]
    }

    #[inline]
    pub(crate) fn to_world(&self, s: f64, y: f64) -> Pt {
        let st = self.station;
        [st.hub[0] + s * st.u[0] + y * st.l[0], st.hub[1] + s * st.u[1] + y * st.l[1]]
    }

    /// `near`.
    pub(crate) fn near(&self, a: Pt, b: Pt, pad: f64) -> bool {
        let sb = self.sb;
        f64::max(a[0], b[0]) >= sb[0] - pad
            && f64::min(a[0], b[0]) <= sb[2] + pad
            && f64::max(a[1], b[1]) >= sb[1] - pad
            && f64::min(a[1], b[1]) <= sb[3] + pad
            && segment_near_station(self.station, a[0], a[1], b[0], b[1], pad + 2.0)
    }

    #[inline]
    pub(crate) fn is_freight_track(&self, ti: usize) -> bool {
        self.station.freight_tracks.contains(&ti)
    }

    /// `railsBetween`: the station's tracks (not the freight branch) crossed between two points of a street.
    pub(crate) fn rails_between(&self, p: Pt, q: Pt) -> Vec<RailHit> {
        let mut hits: Vec<RailHit> = Vec::new();
        for (ti, t) in self.station.tracks.iter().enumerate() {
            if self.is_freight_track(ti) {
                continue;
            }
            for i in 0..t.pts.len().saturating_sub(1) {
                let a = t.pts[i];
                let b = t.pts[i + 1];
                let Some(hit) = segment_intersection(p[0], p[1], q[0], q[1], a[0], a[1], b[0], b[1]) else { continue };
                let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
                hits.push(RailHit { at: [hit.x, hit.y], dir: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] });
            }
        }
        hits
    }

    /// Which end of the station a point lies toward (`station.terminus || alongOf(p) < 0 ? 'a' : 'b'`): double track there?
    #[inline]
    pub(crate) fn double_track_toward(&self, p: Pt) -> bool {
        if self.station.terminus || self.along_of(p) < 0.0 {
            self.station.double_track_at.a
        } else {
            self.station.double_track_at.b
        }
    }

    /// Adds a candidate way (with its length, bends penalized) unless a waypoint of it is wet or on a station street block.
    fn add_bypass_candidate(&self, cands: &mut Vec<(Vec<Pt>, f64)>, pad: f64, pts: Vec<Pt>) {
        let station = self.station;
        let ctx = self.ctx;
            for p in &pts[1..pts.len() - 1] {
                if !ctx.is_dry(p[0], p[1], 0.5) || on_station_street_block(station, p[0], p[1], pad) {
                    return;
                }
            }
            // Penalize extra bends so clean 1-waypoint sweeps beat multi-bend routes
            let bend_penalty = (pts.len().saturating_sub(3)) as f64 * 18.0;
            let len = polyline_length(&pts) + bend_penalty;
            cands.push((pts, len));
    }

    /// Clean perpendicular overbridge across the tracks (when `from` and `to` lie on opposite sides).
    fn add_overbridge_candidates(&self, cands: &mut Vec<(Vec<Pt>, f64)>, ends: BypassEnds, pad: f64, m: f64) {
        let BypassEnds { from, to, s0, y0, s1, y1 } = ends;
        let [s_min, s_max, y_min, y_max] = self.station.local_box;
        let has_building = self.station.building.is_some() && self.b_s0.is_finite();
        let y_lo = y_min - m;
        let y_hi = y_max + m;
        let y_a = if y0 >= 0.0 { y_hi } else { y_lo };
        let y_b = if y1 >= 0.0 { y_hi } else { y_lo };
        if y_a != y_b {
            let mut s_crosses: Vec<f64> = vec![(s0 + s1) * 0.5, s0, s1, 0.0, s_min + 16.0, s_max - 16.0];
            if has_building {
                s_crosses.push(self.b_s0 - m - 4.0);
                s_crosses.push(self.b_s1 + m + 4.0);
            }
            for k in 1..=5 {
                s_crosses.push(s_min + ((s_max - s_min) * k as f64) / 6.0);
            }
            for s_c in s_crosses {
                self.add_bypass_candidate(cands, pad, vec![from, self.to_world(s_c, y_a), self.to_world(s_c, y_b), to]);
            }
        }
    }

    /// The candidate ways round the station at margin `m` beyond its ground, shortest first.
    fn bypass_candidates(&self, ends: BypassEnds, pad: f64, m: f64) -> Vec<(Vec<Pt>, f64)> {
        let station = self.station;
        let BypassEnds { from, to, s0, y0, s1, y1 } = ends;
        let [s_min, s_max, y_min, y_max] = station.local_box;
        let has_building = station.building.is_some() && self.b_s0.is_finite();
        let s_lo = s_min - m;
        let s_hi = s_max + m;
        let y_lo = y_min - m;
        let y_hi = y_max + m;
        let mut y_sides: Vec<f64> = vec![y_hi, y_lo];
        let mut cands: Vec<(Vec<Pt>, f64)> = Vec::new();

        if has_building {
            let y_front = if station.town_side > 0.0 { self.b_y1 + m } else { self.b_y0 - m };
            let y_back = if station.town_side > 0.0 { self.b_y0 - m } else { self.b_y1 + m };
            let b_lo = self.b_s0 - m;
            let b_hi = self.b_s1 + m;
            y_sides.push(y_front);
            y_sides.push(y_back);
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world((s0 + s1) * 0.5, y_front), to]);
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(b_lo, y_front), to]);
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(b_hi, y_front), to]);
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s0, y_front), self.to_world(s1, y_front), to]);
        }

        // Gentle 1- or 2-waypoint sweep around the station flank or buffer/throat end
        for &y_side in &y_sides {
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world((s0 + s1) * 0.5, y_side), to]);
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s0, y_side), self.to_world(s1, y_side), to]);
            for s_end in [s_hi, s_lo] {
                self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s_end, y_side), to]);
                self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s0, y_side), self.to_world(s_end, y_side), to]);
                self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s_end, y_side), self.to_world(s1, y_side), to]);
            }
        }
        for s_end in [s_hi, s_lo] {
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s_end, (y0 + y1) * 0.5), to]);
            self.add_bypass_candidate(&mut cands, pad, vec![from, self.to_world(s_end, y0), self.to_world(s_end, y1), to]);
        }

        self.add_overbridge_candidates(&mut cands, ends, pad, m);

        cands.sort_by(|a, b| a.1.total_cmp(&b.1));
        cands
    }

    /// `routeMainBypass`: fallback diversion for the rare constrained site where a main road still
    /// cannot cross the station straight.
    pub(crate) fn route_main_bypass(&self, from: Pt, to: Pt, pad: f64) -> Option<ValidBypass> {
        let ends =
            BypassEnds { from, to, s0: self.along_of(from), y0: self.across_of(from), s1: self.along_of(to), y1: self.across_of(to) };
        let mut best: Option<ValidBypass> = None;

        for extra_m in [8.0, 16.0, 26.0] {
            let m = pad + extra_m;
            let cands = self.bypass_candidates(ends, pad, m);
            for c in &cands {
                if let Some(b) = &best {
                    if c.1 >= b.score {
                        break;
                    }
                }
                if let Some(res) = self.validate_main_bypass(&c.0, pad) {
                    if best.as_ref().is_none_or(|b| res.score < b.score) {
                        best = Some(res);
                    }
                }
            }
            if best.is_some() {
                break;
            }
        }
        best
    }
}