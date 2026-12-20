//! Throat turnout-fan geometry, station coordinate helpers, and goods track sizing.

use super::layout_context::StationLayoutContext;
use super::station_layout::{
    diverge_length, ladder_toes, StationEnd, StationGoodsLayout, StationTrack, StationTrackRole, MAX_DRAWN_SIDINGS,
    TRACK_HALF_WIDTH_M,
};
use crate::core::{engine_length_for, goods_train_length_for, trip_train_length_for, GoodsKind};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

/// Turnout toe placement for a single lane in a throat fan.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct FanToe {
    pub toe: f64,
    pub run_y: f64,
}

/// Turnout ladder fan computed for one station end.
#[derive(Clone, Debug, Default)]
pub(super) struct EndFan {
    /// Per lane index: its toe distance out from the zone edge and its running line y.
    pub toe: FxHashMap<usize, FanToe>,
    /// Running line y → innermost toe (where it stops if no lane continues it), in insertion order.
    pub innermost: Vec<(f64, f64)>,
    /// Lane continuing each running line straight: (running line y, lane), in insertion order.
    pub straight: Vec<(f64, usize)>,
    pub fan: f64,
}

impl EndFan {
    /// Whether a lane continues `run_y` straight through this fan.
    pub fn straight_has(&self, run_y: f64) -> bool {
        self.straight.iter().any(|&(y, _)| y == run_y)
    }
}

/// Outermost track position and lane index on one side of the station.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct OuterOn {
    pub y: f64,
    pub lane: i64,
}

/// Between pairs of sidings: a loading bank and a cart road (12 m).
const ROAD_W: f64 = 12.0;

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// Transforms station coordinates `(s, y)` into world metres.
    #[inline]
    pub(super) fn to_world(&self, s: f64, y: f64) -> Pt {
        [self.hub[0] + self.u[0] * s + self.l[0] * y, self.hub[1] + self.u[1] * s + self.l[1] * y]
    }

    /// Appends a track from station-coordinate points and records its bounding rect; returns `-1` if fewer than two points.
    pub(super) fn add_track(&mut self, role: StationTrackRole, local: &[[f64; 2]]) -> i64 {
        if local.len() < 2 {
            return -1;
        }
        let mut s0 = f64::INFINITY;
        let mut s1 = f64::NEG_INFINITY;
        let mut y0 = f64::INFINITY;
        let mut y1 = f64::NEG_INFINITY;
        for &[s, y] in local {
            if s < s0 {
                s0 = s;
            }
            if s > s1 {
                s1 = s;
            }
            if y < y0 {
                y0 = y;
            }
            if y > y1 {
                y1 = y;
            }
        }
        // A curving freight branch's box would take in the ground inside its curve: it is kept clear
        // by its own line in the footprint instead.
        if role != StationTrackRole::GoodsBranch {
            self.ground.rects.push([s0, s1, y0 - TRACK_HALF_WIDTH_M, y1 + TRACK_HALF_WIDTH_M]);
        }
        let pts: Vec<Pt> = local.iter().map(|&[s, y]| self.to_world(s, y)).collect();
        self.tracks_out.push(StationTrack { role, pts, bridges: None, services: None });
        (self.tracks_out.len() - 1) as i64
    }

    /// Computes the turnout ladder fan connecting running lines to station lanes at `end`.
    pub(super) fn fan_at(&self, end: StationEnd) -> EndFan {
        let mut res = EndFan::default();
        struct Group {
            run_y: f64,
            dir: f64,
            members: Vec<(usize, f64)>,
        }
        let mut groups: Vec<Group> = Vec::new();
        let double = self.double_at_end(end);
        let d = self.d;
        for ry in self.run_ys_at(end) {
            groups.push(Group { run_y: ry, dir: 1.0, members: Vec::new() });
            groups.push(Group { run_y: ry, dir: -1.0, members: Vec::new() });
        }
        for (i, ln) in self.lanes.iter().enumerate() {
            if !(if end == StationEnd::A { ln.conn_a } else { ln.conn_b }) {
                continue;
            }
            let run_y = if double {
                if ln.y >= 0.0 {
                    d / 2.0
                } else {
                    -d / 2.0
                }
            } else {
                0.0
            };
            let delta = ln.y - run_y;
            if delta.abs() < 0.05 && !res.straight_has(run_y) {
                res.straight.push((run_y, i));
                continue;
            }
            let dir = if delta >= 0.0 { 1.0 } else { -1.0 };
            let g = groups.iter_mut().find(|g| g.run_y == run_y && g.dir == dir).unwrap();
            g.members.push((i, if delta.abs() < 0.05 { 0.05 * dir } else { delta }));
        }
        let mut stagger = 0.0;
        for g in groups.iter_mut() {
            if g.members.is_empty() {
                continue;
            }
            g.members.sort_by(|&p, &q| p.1.abs().total_cmp(&q.1.abs()));
            let deltas: Vec<f64> = g.members.iter().map(|m| m.1.abs()).collect();
            let toes = ladder_toes(&deltas, self.n_turn, self.ladder_gap, stagger);
            stagger += self.ladder_gap / 2.0;
            for (k, m) in g.members.iter().enumerate() {
                res.toe.insert(m.0, FanToe { toe: toes[k], run_y: g.run_y });
                match res.innermost.iter_mut().find(|e| e.0 == g.run_y) {
                    None => res.innermost.push((g.run_y, toes[k])),
                    Some(e) => {
                        if toes[k] < e.1 {
                            e.1 = toes[k];
                        }
                    }
                }
                if toes[k] > res.fan {
                    res.fan = toes[k];
                }
            }
        }
        res
    }

    /// Outermost track on `side` that runs out to `end` (a bay or loop ending short of it cannot carry a lead).
    pub(super) fn outer_on(&self, side: f64, end: Option<StationEnd>) -> OuterOn {
        let mut best = f64::NEG_INFINITY;
        let mut lane: i64 = -1;
        for (i, ln) in self.lanes.iter().enumerate() {
            if let Some(e) = end {
                if !(if e == StationEnd::A { ln.conn_a } else { ln.conn_b }) {
                    continue;
                }
            }
            let v = ln.y * side;
            if v > best {
                best = v;
                lane = i as i64;
            }
        }
        OuterOn { y: best, lane }
    }

    /// Lateral extent of all platform lanes and platform boxes on `side`.
    pub(super) fn extent_on(&self, side: f64) -> f64 {
        let mut e = 0.0;
        for ln in &self.lanes {
            e = [e, (ln.y - TRACK_HALF_WIDTH_M) * side, (ln.y + TRACK_HALF_WIDTH_M) * side].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        }
        for bx in &self.boxes {
            e = [e, bx.y0 * side, bx.y1 * side].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        }
        e
    }

    /// Lateral offset of siding `j` across a goods yard, allowing cart roads between pairs.
    #[inline]
    pub(super) fn siding_offset(&self, j: i64) -> f64 {
        j as f64 * self.d + (j as f64 / 2.0).floor() * ROAD_W
    }

    /// Whether a rectangle in station coordinates is on dry land (sampled every 12 m, edges and inside).
    pub(super) fn rect_dry(&self, s0: f64, s1: f64, y0: f64, y1: f64, margin: f64) -> bool {
        let ns = f64::max(1.0, ((s1 - s0).abs() / 12.0).ceil());
        let ny = f64::max(1.0, ((y1 - y0).abs() / 12.0).ceil());
        let mut i = 0.0;
        while i <= ns {
            let mut j = 0.0;
            while j <= ny {
                let p = self.to_world(s0 + ((s1 - s0) * i) / ns, y0 + ((y1 - y0) * j) / ny);
                if self.is_water(p[0], p[1], margin) {
                    return false;
                }
                j += 1.0;
            }
            i += 1.0;
        }
        true
    }

    /// The station's run-round for the branch (plan rule 6) must not lengthen the station: none is laid.
    #[inline]
    pub(super) fn station_loop_ext_at(&self, _end: StationEnd) -> f64 {
        0.0
    }

    /// How far out each throat ends as the station's own tracks lay it, before any goods lead.
    pub(super) fn natural_throat(&self, end: StationEnd) -> f64 {
        self.zone_of(end)
            + self.fan_at(end).fan
            + (if self.double_at_end(end) { 6.0 + diverge_length(self.d, self.n_turn) } else { 0.0 })
            + 6.0
    }

    /// Stage 2: derives goods yard, run-round loop, and depot siding dimensions from the station plan.
    pub(super) fn size_goods_tracks(&mut self) {
        let params = self.params;
        self.goods_sizes.yard_len = f64::max(60.0, self.len_l);
        // A separate goods station: a freight branch from the station to a depot (rule 9 of the plan).
        self.goods_choice.goods_layout = match self.goods.kind {
            GoodsKind::None => StationGoodsLayout::None,
            GoodsKind::Yard => StationGoodsLayout::Yard,
            GoodsKind::Separate => StationGoodsLayout::Depot,
        };
        self.goods_choice.goods_fallback = None;
        self.goods_sizes.sidings = f64::min(self.goods.sidings, MAX_DRAWN_SIDINGS as f64) as i64;
        // Run-round loops for goods trains (plan rules 6 and 9c).
        self.goods_sizes.goods_train_m = goods_train_length_for(&params);
        self.goods_sizes.loop_ramp_m = diverge_length(self.d, self.n_turn);
        self.goods_sizes.loop_len_m = self.goods_sizes.goods_train_m + 2.0 * self.goods_sizes.loop_ramp_m;
        // The depot's sidings: siding 0 with the branch alongside is its run-round loop.
        self.goods_sizes.trip_train_m = trip_train_length_for(&params);
        self.goods_sizes.depot_fan_len = {
            let mut deltas: Vec<f64> = Vec::new();
            let mut j = 1;
            while j < self.goods_sizes.sidings {
                deltas.push(self.siding_offset(j));
                j += 1;
            }
            let toes = ladder_toes(&deltas, self.n_turn, self.ladder_gap, 0.0);
            toes.last().copied().unwrap_or(0.0)
        };
        self.goods_sizes.engine_room_m = engine_length_for(&params) + params.platform_margin_m;
        self.goods_sizes.depot_yard_len =
            f64::max(self.goods_sizes.yard_len, self.goods_sizes.trip_train_m + 2.0 * self.goods_sizes.engine_room_m + 4.0 - self.goods_sizes.depot_fan_len - 2.0);
    }
}
