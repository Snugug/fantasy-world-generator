//! Port of packages/generator/src/city/station-layout/add-seg.ts.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::{
    diverge_length, diverge_pts, StationBuilding, StationEnd, StationGoodsLayout, StationPlatformArea, StationPlatformKind,
    StationTrackRole, StationTurntable, STATION_BANK_CLEARANCE_M, TRACK_HALF_WIDTH_M,
};
use crate::core::{platform_faces, station_building_size};
use crate::gen::city::geom_helpers::{Pt, SegmentClearanceGrid};

/// `addSeg`'s `part`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegPart {
    Core,
    Depot,
    Branch,
}

/// `addSeg`'s `street`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SegStreet {
    Track,
    Bridge,
    Block,
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// `addSeg(a, b, r, part, street)`.
    pub fn add_seg(&mut self, a: Pt, b: Pt, r: f64, part: SegPart, street: SegStreet) {
        self.footprint.insert_segment(a[0], a[1], b[0], b[1], r);
        if part != SegPart::Branch {
            self.street_cut.insert_segment(a[0], a[1], b[0], b[1], r);
        }
        if street == SegStreet::Block {
            self.street_block.insert_segment(a[0], a[1], b[0], b[1], r);
        }
        if street == SegStreet::Bridge {
            self.platform_block.insert_segment(a[0], a[1], b[0], b[1], r);
        }
        let seg = [a[0], a[1], b[0], b[1], r];
        self.footprint_segs.push(seg);
        if part == SegPart::Core {
            self.core_segs.push(seg);
        }
        self.bx0 = [self.bx0, a[0] - r, b[0] - r].iter().copied().fold(f64::INFINITY, f64::min);
        self.by0 = [self.by0, a[1] - r, b[1] - r].iter().copied().fold(f64::INFINITY, f64::min);
        self.bx1 = [self.bx1, a[0] + r, b[0] + r].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        self.by1 = [self.by1, a[1] + r, b[1] + r].iter().copied().fold(f64::NEG_INFINITY, f64::max);
    }

    /// `addRingFootprint(ring, part, street)`: a rectangle as its long centre line with half its short side.
    fn add_ring_footprint(&mut self, ring: &[Pt], part: SegPart, street: SegStreet) {
        let e01 = crate::math::len2(ring[1][0] - ring[0][0], ring[1][1] - ring[0][1]);
        let e12 = crate::math::len2(ring[2][0] - ring[1][0], ring[2][1] - ring[1][1]);
        let mid = |p: Pt, q: Pt| -> Pt { [(p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0] };
        if e01 >= e12 {
            self.add_seg(mid(ring[0], ring[3]), mid(ring[1], ring[2]), e12 / 2.0, part, street);
        } else {
            self.add_seg(mid(ring[0], ring[1]), mid(ring[3], ring[2]), e01 / 2.0, part, street);
        }
    }

    /// Part of `layoutStationOnce`: `addSeg`, `exchangeSegs`, `addRingFootprint`, `faces`, `size`, `building` and what goes with them.
    pub fn add_seg_part(&mut self) {
        let input = self.input;
        let params = self.params;
        let n_turn = self.n_turn;
        let tracks = std::mem::take(&mut self.tracks_out);
        for (ti, t) in tracks.iter().enumerate() {
            let part = if !self.branch_tracks.contains(&ti) {
                SegPart::Core
            } else if t.role == StationTrackRole::GoodsBranch {
                SegPart::Branch
            } else {
                SegPart::Depot
            };
            let from_seg = self.footprint_segs.len();
            // The branch's lead off the station track is the station's ground too.
            let lead_segs: i64 = if part == SegPart::Branch {
                match self.depot.as_ref() {
                    Some(dp) => dp.lead_pts as i64 - 1,
                    None => 0,
                }
            } else {
                0
            };
            let empty: Vec<Vec<Pt>> = Vec::new();
            let bridged = t.bridges.as_ref().unwrap_or(&empty);
            let mut i = 0;
            while i + 1 < t.pts.len() {
                self.add_seg(t.pts[i], t.pts[i + 1], TRACK_HALF_WIDTH_M, if (i as i64) < lead_segs { SegPart::Core } else { part }, SegStreet::Track);
                // A bridge's ends are points of the track (planDepot), so a bridged segment is one of its spans.
                let a = t.pts[i];
                let b = t.pts[i + 1];
                if bridged.iter().any(|pq| pq[0][0] == a[0] && pq[0][1] == a[1] && pq[1][0] == b[0] && pq[1][1] == b[1]) {
                    let last = self.footprint_segs[self.footprint_segs.len() - 1];
                    self.bridge_segs.push(last);
                }
                i += 1;
            }
            if self.exchange_tracks.contains(&ti) {
                let segs: Vec<_> = self.footprint_segs[from_seg..].to_vec();
                self.exchange_segs.extend(segs);
            }
        }
        self.tracks_out = tracks;
        let platforms = std::mem::take(&mut self.platforms);
        for (i, p) in platforms.iter().enumerate() {
            let part = if self.depot_platforms_from >= 0 && i as i64 >= self.depot_platforms_from { SegPart::Depot } else { SegPart::Core };
            self.add_ring_footprint(&p.ring, part, SegStreet::Bridge);
        }
        self.platforms = platforms;
        if let Some(shed) = self.goods_shed.clone() {
            let part = if self.goods_layout == StationGoodsLayout::Depot { SegPart::Depot } else { SegPart::Core };
            self.add_ring_footprint(&shed, part, SegStreet::Bridge);
        }
        // ---- The station building and forecourt (plan rule 12).
        let faces = platform_faces(&self.plan, self.terminus);
        let size = station_building_size(faces, self.len_l, &params, input.tier.unwrap_or(input.settlement.administrative_tier));
        self.building = None;
        let half_b = size.length_m / 2.0;
        // The goods yard's cart roads (6 m, and a footway) are kept off too.
        let mut yard_road_grid = SegmentClearanceGrid::new(48.0);
        for r in &self.yard_roads {
            let mut i = 0;
            while i + 1 < r.len() {
                yard_road_grid.insert_segment(r[i][0], r[i][1], r[i + 1][0], r[i + 1][1], 3.0 + 2.0);
                i += 1;
            }
        }
        let fits = |me: &Self, s0: f64, s1: f64, y0: f64, y1: f64| -> bool {
            let ns = f64::max(1.0, ((s1 - s0) / 6.0).ceil());
            let ny = f64::max(1.0, ((y1 - y0).abs() / 6.0).ceil());
            let mut i = 0.0;
            while i <= ns {
                let mut j = 0.0;
                while j <= ny {
                    let p = me.to_world(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
                    if me.is_water(p[0], p[1], 1.0) {
                        return false;
                    }
                    if me.footprint.overlaps(p[0], p[1], 0.5, 0.0) {
                        return false;
                    }
                    if yard_road_grid.overlaps(p[0], p[1], 0.5, 0.0) {
                        return false;
                    }
                    j += 1.0;
                }
                i += 1.0;
            }
            true
        };
        'search: for side in [self.town_side, self.far_side] {
            // Not across exchange roads laid alongside the platforms (passengers would cross them).
            if let Some(ex) = self.exchange_choice {
                if !ex.outward && side == ex.yard.side {
                    continue;
                }
            }
            for extra_y in [0.0, 8.0, 18.0, 30.0] {
                for k in [0.0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1.0, -1.0] {
                    let sc = k * self.len_l;
                    let mut extent = 0.0;
                    for r in &self.rects {
                        if r[1] < sc - half_b || r[0] > sc + half_b {
                            continue;
                        }
                        extent = [extent, r[2] * side, r[3] * side].iter().copied().fold(f64::NEG_INFINITY, f64::max);
                    }
                    let y_in = extent + 3.0 + extra_y;
                    let y_mid = y_in + size.depth_m;
                    let y_out = y_mid + size.forecourt_depth_m;
                    if !fits(self, sc - half_b, sc + half_b, side * y_in, side * y_out) {
                        continue;
                    }
                    let ring: Vec<Pt> = vec![
                        self.to_world(sc - half_b, side * y_in),
                        self.to_world(sc + half_b, side * y_in),
                        self.to_world(sc + half_b, side * y_mid),
                        self.to_world(sc - half_b, side * y_mid),
                    ];
                    let forecourt: Vec<Pt> = vec![
                        self.to_world(sc - half_b, side * y_mid),
                        self.to_world(sc + half_b, side * y_mid),
                        self.to_world(sc + half_b, side * y_out),
                        self.to_world(sc - half_b, side * y_out),
                    ];
                    self.building = Some(StationBuilding {
                        center: self.to_world(sc, side * (y_in + size.depth_m / 2.0)),
                        // Local +y (rotate (0,1) by angle) must equal side·l: angle = axis on +y, axis + π otherwise.
                        angle_rad: if side > 0.0 { self.axis_rad } else { self.axis_rad + std::f64::consts::PI },
                        length_m: size.length_m,
                        depth_m: size.depth_m,
                        forecourt_depth_m: size.forecourt_depth_m,
                        faces,
                        ring,
                        forecourt,
                        approach: self.to_world(sc, side * (y_out + 8.0)),
                    });
                    break 'search;
                }
            }
        }
        if let Some(b) = self.building.as_ref() {
            let (ring, forecourt) = (b.ring.clone(), b.forecourt.clone());
            self.add_ring_footprint(&ring, SegPart::Core, SegStreet::Block);
            self.add_ring_footprint(&forecourt, SegPart::Core, SegStreet::Block);
        }
        // ---- Engine turntable (rule 14 of core rail-stations.ts).
        self.turntable = None;
        self.turntable_fallback = None;
        // `turnEnds` (a Set, in insertion order).
        let mut turn_ends: Vec<StationEnd> = Vec::new();
        for c in &self.calls {
            if c.trains_per_day > 0.0 && !c.ends.is_empty() && (self.terminus || c.ends.len() == 1) {
                let e = if self.terminus { StationEnd::A } else { c.ends[0] };
                if !turn_ends.contains(&e) {
                    turn_ends.push(e);
                }
            }
        }
        if !turn_ends.is_empty() && !input.plain {
            self.lay_turntable(&turn_ends, &yard_road_grid, n_turn);
        }
        // ---- Which track each service uses, and its way through the station on it.
        self.building_side = match self.building.as_ref() {
            Some(b) => {
                if (b.center[0] - self.hub[0]) * self.l[0] + (b.center[1] - self.hub[1]) * self.l[1] >= 0.0 {
                    1.0
                } else {
                    -1.0
                }
            }
            None => self.town_side,
        };
        self.tracks_before_assign = self.tracks_out.len();
    }

    /// The engine-turntable search of `addSeg`'s part (rule 14).
    fn lay_turntable(&mut self, turn_ends: &[StationEnd], yard_road_grid: &SegmentClearanceGrid, n_turn: f64) {
        let input = self.input;
        let params = self.params;
        let r = params.turntable_diameter_m / 2.0;
        let hub = self.hub;
        let (u, l) = (self.u, self.l);
        let local = |p: Pt| -> [f64; 2] {
            let dx = p[0] - hub[0];
            let dy = p[1] - hub[1];
            [dx * u[0] + dy * u[1], dx * l[0] + dy * l[1]]
        };
        // The station's own tracks (not its goods branch, depot or exchange roads), in station coordinates.
        struct Main {
            pts: Vec<[f64; 2]>,
        }
        let mains: Vec<Main> = self
            .tracks_out
            .iter()
            .enumerate()
            .filter(|(i, t)| {
                !self.branch_tracks.contains(i) && t.role != StationTrackRole::Crossover && t.role != StationTrackRole::Junction
            })
            .map(|(_, t)| Main { pts: t.pts.iter().map(|&p| local(p)).collect() })
            .collect();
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
        let throat_of = |me: &Self, e: StationEnd| -> f64 {
            if e == StationEnd::A {
                me.throat_a
            } else if me.terminus {
                me.plat_end_b
            } else {
                me.throat_b
            }
        };
        let dc = r + TRACK_HALF_WIDTH_M + 2.5;
        let lc = diverge_length(dc, n_turn);
        // Dry (the bank kept clear), off the station's tracks, platforms and building, its yard's cart roads and the plaza.
        let clear_of = |me: &Self, p: Pt, rad: f64| -> bool {
            !me.is_water(p[0], p[1], STATION_BANK_CLEARANCE_M)
                && !me.footprint.overlaps(p[0], p[1], rad, 0.0)
                && !yard_road_grid.overlaps(p[0], p[1], rad, 0.0)
                && !input.keep_clear.is_some_and(|kc| kc(p[0], p[1], rad))
        };
        let mut ends: Vec<StationEnd> = turn_ends.to_vec();
        if !self.terminus {
            for e in [StationEnd::A, StationEnd::B] {
                if !turn_ends.contains(&e) {
                    ends.push(e);
                }
            }
        }
        'search: for way_out in [true, false] {
            for &e in &ends {
                let s_e = if e == StationEnd::A { -1.0 } else { 1.0 };
                let plat_end = self.plat_end(e);
                let limit = throat_of(self, e) - 2.0;
                for side in [self.far_side, self.town_side] {
                    let mut sa = plat_end + 8.0;
                    while sa <= limit {
                        // The outermost station track on this side here, straight along the engine road's turnout.
                        let mut best: Option<(usize, f64)> = None;
                        for (mi, m) in mains.iter().enumerate() {
                            if let Some(y) = y_at(&m.pts, s_e * sa) {
                                if best.is_none_or(|b| y * side > b.1 * side) {
                                    best = Some((mi, y));
                                }
                            }
                        }
                        let (best_mi, best_y) = match best {
                            Some(b) if !(b.1 * side < -0.1) => b,
                            _ => {
                                sa += 4.0;
                                continue;
                            }
                        };
                        let track = &mains[best_mi];
                        let span = if way_out { [sa, sa + lc + 2.0] } else { [sa - lc - 2.0, sa] };
                        let straight = [span[0], (span[0] + span[1]) / 2.0, span[1]].iter().all(|&q| match y_at(&track.pts, s_e * q) {
                            Some(y) => (y - best_y).abs() < 0.05,
                            None => false,
                        });
                        if !straight {
                            sa += 4.0;
                            continue;
                        }
                        let dir = if way_out { s_e } else { -s_e };
                        let road = diverge_pts(s_e * sa, best_y, dir, side * dc, n_turn);
                        let neck = road[road.len() - 1];
                        let c_s = neck[0] + dir * (3.0 + r);
                        let c_y = neck[1];
                        let far_s = c_s + dir * r;
                        if way_out && far_s.abs() > limit {
                            sa += 4.0;
                            continue;
                        }
                        // Clear of everything but the track it leaves (from half the turnout on), dry, off the plaza.
                        let mut ok = true;
                        let mut k = road.len() / 2;
                        while k < road.len() && ok {
                            ok = clear_of(self, self.to_world(road[k][0], road[k][1]), TRACK_HALF_WIDTH_M + 0.5);
                            k += 1;
                        }
                        let mut q = 0.0;
                        while q <= 3.0 && ok {
                            ok = clear_of(self, self.to_world(neck[0] + (dir * (3.0 * q)) / 3.0, c_y), TRACK_HALF_WIDTH_M + 0.5);
                            q += 1.0;
                        }
                        let mut a = 0.0;
                        while a < 16.0 && ok {
                            let ang = (a / 16.0) * 2.0 * std::f64::consts::PI;
                            ok = clear_of(self, self.to_world(c_s + f64::cos(ang) * r, c_y + f64::sin(ang) * r), 1.0);
                            a += 1.0;
                        }
                        if ok {
                            ok = clear_of(self, self.to_world(c_s, c_y), r);
                        }
                        if !ok {
                            sa += 4.0;
                            continue;
                        }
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
                        self.platforms.push(StationPlatformArea {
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
                        self.turntable = Some(StationTurntable {
                            center,
                            diameter_m: params.turntable_diameter_m,
                            tracks: vec![road_track as usize, bridge_track as usize],
                        });
                        break 'search;
                    }
                }
            }
        }
        if self.turntable.is_none() {
            self.turntable_fallback =
                Some("no dry ground clear of the station for an engine turntable beyond or beside its platforms within its ends".to_string());
        }
        // An end moved out for it runs its tracks on over dry land only.
        if let (Some(_), Some(ext)) = (self.turntable.as_ref(), input.turntable_ext_at) {
            let s_e = if ext == StationEnd::A { -1.0 } else { 1.0 };
            let to = if ext == StationEnd::A { self.throat_a } else { self.throat_b };
            let d = self.d;
            let mut sa = to - self.tt_add;
            while sa <= to + 1e-9 && self.turntable.is_some() {
                for yy in [-d, 0.0, d] {
                    let w = self.to_world(s_e * sa, yy);
                    if self.is_water(w[0], w[1], STATION_BANK_CLEARANCE_M) {
                        self.turntable = None;
                        self.turntable_fallback = Some("the end moved out for the engine turntable would run onto water".to_string());
                        break;
                    }
                }
                sa += 4.0;
            }
        }
    }
}
