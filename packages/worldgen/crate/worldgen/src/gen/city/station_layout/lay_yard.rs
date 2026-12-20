//! Track laying for main lanes, platforms, goods yards, depots, and exchange sidings.

use super::layout_context::StationLayoutContext;
use super::station_calls::PlatformBox;
use super::station_layout::{
    diverge_pts, ladder_toes, StationGoodsLayout, StationPlatformArea, StationPlatformKind, StationTrack, StationTrackRole,
};
use crate::gen::city::geom_helpers::Pt;


/// The frame `layYard` lays a yard in (a along the yard, c across it).
#[derive(Clone, Copy)]
pub(super) enum YardFrame {
    /// A yard beside the platforms: station(a, c) = [jS + k·a, side·(yNeck + c)]; at = toWorld(station(a, c)).
    Station { js: f64, k: f64, side: f64, y_neck: f64 },
    /// A depot: at(a, c) = toWorld(J + hd·a + n·c); no station frame.
    Depot { j: [f64; 2], hd: [f64; 2], n: [f64; 2] },
}

impl YardFrame {
    #[inline]
    fn station(&self, a: f64, c: f64) -> Option<[f64; 2]> {
        match *self {
            YardFrame::Station { js, k, side, y_neck } => Some([js + k * a, side * (y_neck + c)]),
            YardFrame::Depot { .. } => None,
        }
    }
}

/// The sidings `layYard` laid: their track indexes, and where they run parallel from and to their buffers.
struct YardSidings {
    siding_track: Vec<i64>,
    a_zone: f64,
    a_buf: f64,
}

/// `layYard`'s `opts`.
pub(super) struct YardOpts {
    pub sidings: i64,
    pub len_m: f64,
    pub handling: bool,
}

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    #[inline]
    pub(super) fn frame_at(&self, frame: &YardFrame, a: f64, c: f64) -> Pt {
        match *frame {
            YardFrame::Station { .. } => {
                let [s, y] = frame.station(a, c).unwrap();
                self.to_world(s, y)
            }
            YardFrame::Depot { j, hd, n } => self.to_world(j[0] + hd[0] * a + n[0] * c, j[1] + hd[1] * a + n[1] * c),
        }
    }

    /// `pushBox(b)`.
    fn push_box(&mut self, b: &PlatformBox) {
        let ring: Vec<Pt> =
            vec![self.to_world(b.s0, b.y0), self.to_world(b.s1, b.y0), self.to_world(b.s1, b.y1), self.to_world(b.s0, b.y1)];
        self.ground.rects.push([b.s0, b.s1, b.y0, b.y1]);
        let tracks: Vec<usize> = b
            .lanes
            .iter()
            .map(|&li| self.throats.lane_index_to_track.get(li).copied().unwrap_or(-1))
            .filter(|&t| t >= 0)
            .map(|t| t as usize)
            .collect();
        self.features.platforms.push(StationPlatformArea { ring, tracks, kind: b.kind });
    }

    /// A track laid in the yard's frame; its track index.
    fn yard_track(&mut self, frame: &YardFrame, role: StationTrackRole, ac: &[[f64; 2]]) -> i64 {
        if let YardFrame::Station { .. } = *frame {
            let local: Vec<[f64; 2]> = ac.iter().map(|&[a, c]| frame.station(a, c).unwrap()).collect();
            return self.add_track(role, &local);
        }
        let pts: Vec<Pt> = ac.iter().map(|&[a, c]| self.frame_at(frame, a, c)).collect();
        self.tracks_out.push(StationTrack { role, pts, bridges: None, services: None });
        (self.tracks_out.len() - 1) as i64
    }

    /// A loading platform laid in the yard's frame (its extent `along` and `across` it), serving one track (−1: none).
    fn yard_box(&mut self, frame: &YardFrame, along: [f64; 2], across: [f64; 2], kind: StationPlatformKind, track_idx: i64) {
        let ([a0, a1], [c0, c1]) = (along, across);
        let ring: Vec<Pt> =
            vec![self.frame_at(frame, a0, c0), self.frame_at(frame, a1, c0), self.frame_at(frame, a1, c1), self.frame_at(frame, a0, c1)];
        if let (Some(p), Some(q)) = (frame.station(a0, c0), frame.station(a1, c1)) {
            self.ground.rects.push([f64::min(p[0], q[0]), f64::max(p[0], q[0]), f64::min(p[1], q[1]), f64::max(p[1], q[1])]);
        }
        self.features.platforms.push(StationPlatformArea {
            ring,
            tracks: if track_idx >= 0 { vec![track_idx as usize] } else { Vec::new() },
            kind,
        });
    }

    /// The yard's headshunt and its sidings fanning off the neck.
    fn lay_yard_sidings(&mut self, frame: &YardFrame, hs_len: f64, sidings: i64, yard_len: f64) -> YardSidings {
        let n_turn = self.n_turn;
        if hs_len > 8.0 {
            self.yard_track(frame, StationTrackRole::Headshunt, &[[0.0, 0.0], [hs_len, 0.0]]);
        }
        let mut deltas: Vec<f64> = Vec::new();
        let mut j = 1;
        while j < sidings {
            deltas.push(self.siding_offset(j));
            j += 1;
        }
        let toes = ladder_toes(&deltas, n_turn, self.ladder_gap, 0.0);
        let fan_len = toes.last().copied().unwrap_or(0.0);
        let a_zone = -(fan_len + 2.0); // where all sidings run parallel
        let a_buf = a_zone - yard_len;
        let mut siding_track: Vec<i64> = vec![self.yard_track(frame, StationTrackRole::Siding, &[[0.0, 0.0], [a_buf, 0.0]])];
        let mut j = 1;
        while j < sidings {
            let mut pts = diverge_pts(a_zone + toes[(j - 1) as usize], 0.0, -1.0, self.siding_offset(j), n_turn);
            pts.push([a_buf, self.siding_offset(j)]);
            siding_track.push(self.yard_track(frame, StationTrackRole::Siding, &pts));
            j += 1;
        }
        YardSidings { siding_track, a_zone, a_buf }
    }

    /// The goods shed over the loading siding.
    fn lay_goods_shed(&mut self, frame: &YardFrame, shed_far: f64, shed_near: f64, off_js: f64) {
        let ring: Vec<Pt> = vec![
            self.frame_at(frame, shed_far, off_js - 2.0),
            self.frame_at(frame, shed_near, off_js - 2.0),
            self.frame_at(frame, shed_near, off_js + 6.0),
            self.frame_at(frame, shed_far, off_js + 6.0),
        ];
        self.features.goods_shed = Some(ring);
        if let (Some(p), Some(q)) = (frame.station(shed_far, off_js - 2.0), frame.station(shed_near, off_js + 6.0)) {
            self.ground.rects.push([f64::min(p[0], q[0]), f64::max(p[0], q[0]), f64::min(p[1], q[1]), f64::max(p[1], q[1])]);
        }
    }

    /// The cart roads between pairs of sidings and the one outside them all.
    fn lay_cart_roads(&mut self, frame: &YardFrame, sidings: i64, a_zone: f64, a_buf: f64, off_jo: f64) {
        let side_edge = self.side_edge;
        let mut j = 1;
        while j < sidings {
            let cr = self.siding_offset(j) + side_edge + 3.0 + 0.5 + 3.0;
            if j + 1 < sidings {
                let road = vec![self.frame_at(frame, a_buf, cr), self.frame_at(frame, a_zone, cr)];
                self.features.yard_roads.push(road);
            }
            j += 2;
        }
        let c_out = off_jo + side_edge + (if self.goods.cattle_dock { 6.0 } else { 3.0 }) + 4.5;
        let road = vec![self.frame_at(frame, a_buf - 6.0, c_out), self.frame_at(frame, a_zone + 6.0, c_out)];
        self.features.yard_roads.push(road);
    }

    /// `layYard(frame, hsLen, opts)`: a goods yard laid in a frame; returns its sidings' track indexes.
    pub(super) fn lay_yard(&mut self, frame: YardFrame, hs_len: f64, opts: YardOpts) -> Vec<i64> {
        // An exchange yard (rule 9c of the plan) handles no goods: no shed, bank, cattle dock or cart roads.
        let sidings = opts.sidings;
        let yard_len = opts.len_m;
        let YardSidings { siding_track, a_zone, a_buf } = self.lay_yard_sidings(&frame, hs_len, sidings, yard_len);
        if !opts.handling {
            return siding_track;
        }
        let js = f64::min(1.0, (sidings - 1) as f64) as i64;
        let shed_len = f64::min(30.0, yard_len * 0.45);
        let shed_near = a_zone - 4.0;
        let shed_far = shed_near - shed_len;
        let off_js = self.siding_offset(js);
        if self.goods.shed {
            self.lay_goods_shed(&frame, shed_far, shed_near, off_js);
        }
        let side_edge = self.side_edge;
        let bank_from = a_buf + 14.0;
        let bank_to = if self.goods.shed { shed_far - 3.0 } else { a_buf + 14.0 + f64::min(30.0, yard_len * 0.4) };
        if bank_to - bank_from > 6.0 {
            self.yard_box(
                &frame,
                [bank_from, bank_to],
                [off_js + side_edge, off_js + side_edge + 3.0],
                StationPlatformKind::LoadingBank,
                siding_track[js as usize],
            );
        }
        let jo = sidings - 1;
        let off_jo = self.siding_offset(jo);
        if self.goods.cattle_dock {
            self.yard_box(
                &frame,
                [a_buf + 1.0, a_buf + 12.0],
                [off_jo + side_edge, off_jo + side_edge + 6.0],
                StationPlatformKind::CattleDock,
                siding_track[jo as usize],
            );
        }
        self.lay_cart_roads(&frame, sidings, a_zone, a_buf, off_jo);
        siding_track
    }

    /// Stage 5: lays lane tracks, throat stubs/refuges, platform areas, goods yard/depot, and exchange sidings.
    pub(super) fn lay_tracks_and_yards(&mut self) {
        self.lay_lane_tracks();
        self.lay_stubs_and_refuges();
        // ---- Goods.
        let boxes = std::mem::take(&mut self.boxes);
        for b in &boxes {
            self.push_box(b);
        }
        self.boxes = boxes;
        let sidings = self.goods_sizes.sidings;
        let mut depot_from: i64 = -1;
        if self.goods_choice.goods_layout == StationGoodsLayout::Yard && self.goods_choice.yard_choice.is_some() {
            let yc = self.goods_choice.yard_choice.unwrap();
            self.lay_goods_yard(yc, sidings);
        } else if self.goods_choice.goods_layout == StationGoodsLayout::Depot && self.goods_choice.depot.is_some() {
            depot_from = self.lay_goods_depot(sidings);
        }
        if depot_from >= 0 {
            for i in depot_from as usize..self.tracks_out.len() {
                if !self.freight.branch_tracks.contains(&i) {
                    self.freight.branch_tracks.push(i);
                }
            }
        }
        // The exchange sidings (rule 9c of the plan): part of the station.
        if let Some(ex) = self.goods_choice.exchange_choice {
            self.lay_exchange_sidings(ex);
        }
        self.features.depot_platforms_from = if self.goods_choice.goods_layout == StationGoodsLayout::Depot {
            self.features.platforms
                .iter()
                .position(|p| p.kind == StationPlatformKind::LoadingBank || p.kind == StationPlatformKind::CattleDock)
                .map_or(-1, |i| i as i64)
        } else {
            -1
        };
        // ---- Footprint for clearances: the grids and bounds start empty (constructor).
    }
}
