//! Engine turntable site search and placement (plan rule 14): finds dry, clear ground beside or
//! beyond the platforms within the station ends.

use super::building_and_turntable::{SegPart, SegStreet};
use super::layout_context::StationLayoutContext;
use super::layout_types::{
    diverge_length, diverge_pts, StationEnd, StationPlatformArea, StationPlatformKind, StationTrackRole, StationTurntable,
    STATION_BANK_CLEARANCE_M, TRACK_HALF_WIDTH_M,
};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

/// One of the station's own tracks, in station coordinates.
struct Main {
    pts: Vec<[f64; 2]>,
}

/// y of a local polyline at s, or null where it does not reach s.
fn y_at(pts: &[[f64; 2]], sv: f64) -> Option<f64> {
    let mut k = 0;
    while k + 1 < pts.len() {
        let [s0, y0] = pts[k];
        let [s1, y1] = pts[k + 1];
        if (sv - s0) * (sv - s1) <= 0.0 && (s1 - s0).abs() > 1e-9 {
            return Some(y0 + ((y1 - y0) * (sv - s0)) / (s1 - s0));
        }
        k += 1;
    }
    None
}

/// What the turntable search measures once.
struct TurntableSearch<'g> {
    /// The turntable's radius.
    r: f64,
    /// How far the engine road diverges from the track it leaves, and the length of that turnout.
    dc: f64,
    lc: f64,
    n_turn: f64,
    /// The station's own tracks (not its goods branch, depot or exchange roads).
    mains: Vec<Main>,
    yard_road_grid: &'g SegmentClearanceGrid,
}

/// A place found for the turntable: its engine road, the way that runs along the axis and the pit's centre.
struct TurntableSite {
    road: Vec<[f64; 2]>,
    dir: f64,
    c_s: f64,
    c_y: f64,
}

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// The station's own tracks (not its goods branch, depot or exchange roads), in station coordinates.
    fn main_tracks_local(&self) -> Vec<Main> {
        let hub = self.hub;
        let (u, l) = (self.u, self.l);
        let local = |p: Pt| -> [f64; 2] {
            let dx = p[0] - hub[0];
            let dy = p[1] - hub[1];
            [dx * u[0] + dy * u[1], dx * l[0] + dy * l[1]]
        };
        self
            .tracks_out
            .iter()
            .enumerate()
            .filter(|(i, t)| {
                !self.freight.branch_tracks.contains(i) && t.role != StationTrackRole::Crossover && t.role != StationTrackRole::Junction
            })
            .map(|(_, t)| Main { pts: t.pts.iter().map(|&p| local(p)).collect() })
            .collect()
    }

    /// |s| the turntable must lie within at an end.
    fn turntable_throat_of(&self, e: StationEnd) -> f64 {
        if e == StationEnd::A {
            self.throats.throat_a
        } else if self.terminus {
            self.plat_end_b
        } else {
            self.throats.throat_b
        }
    }

    /// Dry (the bank kept clear), off the station's tracks, platforms and building, its yard's cart roads and the plaza.
    fn turntable_clear_of(&self, search: &TurntableSearch, p: Pt, rad: f64) -> bool {
        !self.is_water(p[0], p[1], STATION_BANK_CLEARANCE_M)
            && !self.ground.footprint.overlaps(p[0], p[1], rad, 0.0)
            && !search.yard_road_grid.overlaps(p[0], p[1], rad, 0.0)
            && !self.input.keep_clear.is_some_and(|kc| kc(p[0], p[1], rad))
    }

    /// The ends to try: those engines turn at first, then (but at a terminus) the others.
    fn turntable_ends(&self, turn_ends: &[StationEnd]) -> Vec<StationEnd> {
        let mut ends: Vec<StationEnd> = turn_ends.to_vec();
        if !self.terminus {
            for e in [StationEnd::A, StationEnd::B] {
                if !turn_ends.contains(&e) {
                    ends.push(e);
                }
            }
        }
        ends
    }

    /// The outermost station track on `side` at s, and its y there; None where none lies on that side.
    fn outermost_main_at(search: &TurntableSearch, sv: f64, side: f64) -> Option<(usize, f64)> {
        let mut best: Option<(usize, f64)> = None;
        for (mi, m) in search.mains.iter().enumerate() {
            if let Some(y) = y_at(&m.pts, sv) {
                if best.is_none_or(|b| y * side > b.1 * side) {
                    best = Some((mi, y));
                }
            }
        }
        best.filter(|b| {
            let across = b.1 * side;
            across >= -0.1 || across.is_nan()
        })
    }

    /// The engine road and pit clear of everything but the track the road leaves (from half the turnout on), dry, off the plaza.
    fn turntable_ground_clear(&self, search: &TurntableSearch, site: &TurntableSite) -> bool {
        let r = search.r;
        let TurntableSite { road, dir, c_s, c_y } = site;
        let (dir, c_s, c_y) = (*dir, *c_s, *c_y);
        let neck = road[road.len() - 1];
        let mut ok = true;
        let mut k = road.len() / 2;
        while k < road.len() && ok {
            ok = self.turntable_clear_of(search, self.to_world(road[k][0], road[k][1]), TRACK_HALF_WIDTH_M + 0.5);
            k += 1;
        }
        let mut q = 0.0;
        while q <= 3.0 && ok {
            ok = self.turntable_clear_of(search, self.to_world(neck[0] + (dir * (3.0 * q)) / 3.0, c_y), TRACK_HALF_WIDTH_M + 0.5);
            q += 1.0;
        }
        let mut a = 0.0;
        while a < 16.0 && ok {
            let ang = (a / 16.0) * 2.0 * std::f64::consts::PI;
            ok = self.turntable_clear_of(search, self.to_world(c_s + f64::cos(ang) * r, c_y + f64::sin(ang) * r), 1.0);
            a += 1.0;
        }
        if ok {
            ok = self.turntable_clear_of(search, self.to_world(c_s, c_y), r);
        }
        ok
    }

    /// The turntable off the outermost track at |s| = `sa` on one side of one end, if it fits there.
    fn turntable_site(&self, search: &TurntableSearch, way_out: bool, e: StationEnd, side: f64, sa: f64, limit: f64) -> Option<TurntableSite> {
        let (r, dc, lc, n_turn) = (search.r, search.dc, search.lc, search.n_turn);
        let s_e = if e == StationEnd::A { -1.0 } else { 1.0 };
        // The outermost station track on this side here, straight along the engine road's turnout.
        let (best_mi, best_y) = Self::outermost_main_at(search, s_e * sa, side)?;
        let track = &search.mains[best_mi];
        let span = if way_out { [sa, sa + lc + 2.0] } else { [sa - lc - 2.0, sa] };
        let straight = [span[0], (span[0] + span[1]) / 2.0, span[1]].iter().all(|&q| match y_at(&track.pts, s_e * q) {
            Some(y) => (y - best_y).abs() < 0.05,
            None => false,
        });
        if !straight {
            return None;
        }
        let dir = if way_out { s_e } else { -s_e };
        let road = diverge_pts(s_e * sa, best_y, dir, side * dc, n_turn);
        let neck = road[road.len() - 1];
        let c_s = neck[0] + dir * (3.0 + r);
        let c_y = neck[1];
        let far_s = c_s + dir * r;
        if way_out && far_s.abs() > limit {
            return None;
        }
        let site = TurntableSite { road, dir, c_s, c_y };
        if !self.turntable_ground_clear(search, &site) {
            return None;
        }
        Some(site)
    }

    /// Lays the turntable at a site found: its engine road, its bridge, its pit and their footprint.
    fn lay_turntable_at(&mut self, r: f64, site: &TurntableSite) {
        let params = self.params;
        let TurntableSite { road, dir, c_s, c_y } = site;
        let (dir, c_s, c_y) = (*dir, *c_s, *c_y);
        let mut road_pts = road.clone();
        road_pts.push([c_s - dir * r, c_y]);
        let road_track = self.add_track(StationTrackRole::EngineRoad, &road_pts);
        let bridge_track = self.add_track(StationTrackRole::Turntable, &[[c_s - dir * r, c_y], [c_s + dir * r, c_y]]);
        let center = self.to_world(c_s, c_y);
        let mut ring: Vec<Pt> = Vec::with_capacity(24);
        let mut a = 0.0;
        while a < 24.0 {
            let ang = (a / 24.0) * 2.0 * std::f64::consts::PI;
            ring.push(self.to_world(c_s + f64::cos(ang) * r, c_y + f64::sin(ang) * r));
            a += 1.0;
        }
        self.features.platforms.push(StationPlatformArea {
            ring,
            tracks: vec![bridge_track as usize],
            kind: StationPlatformKind::TurntablePit,
        });
        for ti in [road_track, bridge_track] {
            let tp = self.tracks_out[ti as usize].pts.clone();
            let mut k = 0;
            while k + 1 < tp.len() {
                self.add_seg(tp[k], tp[k + 1], TRACK_HALF_WIDTH_M, SegPart::Core, SegStreet::Track);
                k += 1;
            }
        }
        self.add_seg(center, center, r, SegPart::Core, SegStreet::Bridge);
        self.features.turntable = Some(StationTurntable {
            center,
            diameter_m: params.turntable_diameter_m,
            tracks: vec![road_track as usize, bridge_track as usize],
        });
    }

    /// Searches the ends and sides for the first place a turntable fits, and lays it there.
    fn find_turntable(&mut self, search: &TurntableSearch, ends: &[StationEnd]) {
        for way_out in [true, false] {
            for &e in ends {
                let plat_end = self.plat_end(e);
                let limit = self.turntable_throat_of(e) - 2.0;
                for side in [self.far_side, self.town_side] {
                    let mut sa = plat_end + 8.0;
                    while sa <= limit {
                        if let Some(site) = self.turntable_site(search, way_out, e, side, sa, limit) {
                            self.lay_turntable_at(search.r, &site);
                            return;
                        }
                        sa += 4.0;
                    }
                }
            }
        }
    }

    /// An end moved out for the turntable runs its tracks on over dry land only; else the turntable is dropped.
    fn drop_turntable_over_water(&mut self) {
        let input = self.input;
        if let (Some(_), Some(ext)) = (self.features.turntable.as_ref(), input.turntable_ext_at) {
            let s_e = if ext == StationEnd::A { -1.0 } else { 1.0 };
            let to = if ext == StationEnd::A { self.throats.throat_a } else { self.throats.throat_b };
            let d = self.d;
            let mut sa = to - self.throats.tt_add;
            while sa <= to + 1e-9 && self.features.turntable.is_some() {
                for yy in [-d, 0.0, d] {
                    let w = self.to_world(s_e * sa, yy);
                    if self.is_water(w[0], w[1], STATION_BANK_CLEARANCE_M) {
                        self.features.turntable = None;
                        self.features.turntable_fallback = Some("the end moved out for the engine turntable would run onto water".to_string());
                        break;
                    }
                }
                sa += 4.0;
            }
        }
    }

    /// Searches for and places an engine turntable at one of `turn_ends` (plan rule 14).
    pub(super) fn lay_turntable(&mut self, turn_ends: &[StationEnd], yard_road_grid: &SegmentClearanceGrid, n_turn: f64) {
        let r = self.params.turntable_diameter_m / 2.0;
        let mains = self.main_tracks_local();
        let dc = r + TRACK_HALF_WIDTH_M + 2.5;
        let lc = diverge_length(dc, n_turn);
        let search = TurntableSearch { r, dc, lc, n_turn, mains, yard_road_grid };
        let ends = self.turntable_ends(turn_ends);
        self.find_turntable(&search, &ends);
        if self.features.turntable.is_none() {
            self.features.turntable_fallback =
                Some("no dry ground clear of the station for an engine turntable beyond or beside its platforms within its ends".to_string());
        }
        // An end moved out for it runs its tracks on over dry land only.
        self.drop_turntable_over_water();
    }
}
