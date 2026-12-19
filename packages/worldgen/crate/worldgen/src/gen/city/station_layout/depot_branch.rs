//! The freight branch off one station end towards a depot target (part of `planDepot`, rules 9a–9b).

use super::layout_station_once_args::LayoutStationOnce;
use super::plan_depot::DepotMeasures;
use super::station_calls::arc_towards;
use super::station_layout::{diverge_length, diverge_pts, DepotPlan, StationEnd};

/// One way of reaching one depot target: the search state shared by every end, curve and depot site tried.
pub(super) struct DepotApproach<'p, 's, 'a> {
    pub once: &'p LayoutStationOnce<'s, 'a>,
    pub m: &'p DepotMeasures,
    /// By a reversal: the branch trails off the running track at the throat.
    pub reverse: bool,
    pub max_turn: f64,
    /// The target in station coordinates (along, across).
    pub target: [f64; 2],
    /// The side of the station the target lies on (+1 / −1).
    pub side_t: f64,
    pub ext_side: f64,
    pub ext_other: f64,
}

/// Where and how the branch leaves the station at one end.
pub(super) struct BranchStart {
    pub end: StationEnd,
    pub s_e: f64,
    pub plat_end: f64,
    pub station_loop_ext: f64,
    /// The lateral offset of the outermost track the lead leaves.
    pub outer_y: f64,
    pub lead: Vec<[f64; 2]>,
    pub start: [f64; 2],
    pub start_heading: f64,
    pub head: Vec<[f64; 2]>,
    pub reach: f64,
}

/// The branch's curve off the station and its straight on to the target, sampled for obstacles.
pub(super) struct BranchStraight {
    pub curve: Vec<[f64; 2]>,
    pub target: [f64; 2],
    /// The unit direction of the straight, towards the target.
    pub hd: [f64; 2],
    pub straight_len: f64,
    pub step_s: f64,
    pub sample_bad: Vec<bool>,
    pub sample_wet: Vec<bool>,
}

impl BranchStraight {
    /// The point on the straight `aa` metres past the target (negative: before it).
    pub(super) fn at(&self, aa: f64) -> [f64; 2] {
        [self.target[0] + self.hd[0] * aa, self.target[1] + self.hd[1] * aa]
    }
}

impl<'p, 's, 'a> DepotApproach<'p, 's, 'a> {
    /// Whether a station-frame point lies on the station's own ground.
    fn on_station(&self, ps: f64, py: f64) -> bool {
        ps.abs() < self.m.throat_guess && py * self.side_t < self.ext_side + 4.0 && -py * self.side_t < self.ext_other + 4.0
    }

    /// Whether a station-frame point is free to build on: dry, off the kept-clear ground and (when asked) off the station.
    pub(super) fn check(&self, ps: f64, py: f64, r: f64, off_station: bool) -> bool {
        if off_station && self.on_station(ps, py) {
            return false;
        }
        let w = self.once.to_world(ps, py);
        if let Some(kc) = self.once.input.keep_clear {
            if kc(w[0], w[1], r) {
                return false;
            }
        }
        if self.once.is_water(w[0], w[1], r) {
            return false;
        }
        true
    }

    /// Whether a polyline, sampled every 8 m or so, is free to build on; segments from `first_free` on must be off the station too.
    pub(super) fn polyline_clear(&self, pts: &[[f64; 2]], first_free: usize) -> bool {
        let mut ok = true;
        let mut i = 0;
        while i + 1 < pts.len() && ok {
            let p0 = pts[i];
            let p1 = pts[i + 1];
            let k = f64::max(1.0, (crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]) / 8.0).ceil());
            let mut q = 0.0;
            while q <= k && ok {
                if !self.check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3.0, i >= first_free) {
                    ok = false;
                }
                q += 1.0;
            }
            i += 1;
        }
        ok
    }

    /// The lead off one station end: its toe, its first points and the heading the curve starts on.
    fn branch_start(&self, end: StationEnd) -> Option<BranchStart> {
        let once = self.once;
        let (d, n_turn, side_t) = (once.d, once.n_turn, self.side_t);
        let s_e = if end == StationEnd::A { -1.0 } else { 1.0 };
        let plat_end = once.plat_end(end);
        let station_loop_ext = once.station_loop_ext_at(end);
        let outer = once.outer_on(side_t, Some(end));
        if outer.lane < 0 {
            return None;
        }
        let y_branch = self.ext_side + 8.0;
        let dc = y_branch - outer.y;
        let lc = diverge_length(dc, n_turn);
        let s_toe = s_e * (plat_end + 8.0 + station_loop_ext);
        let lead = diverge_pts(s_toe, side_t * outer.y, s_e, side_t * dc, n_turn);
        let start: [f64; 2];
        let start_heading: f64;
        let head: Vec<[f64; 2]>;
        let reach: f64;
        if !self.reverse {
            start = [s_toe + s_e * (lc + 12.0), side_t * y_branch];
            start_heading = s_e;
            head = vec![start];
            reach = plat_end + 8.0 + station_loop_ext + lc + 12.0;
        } else {
            // By a reversal: the branch trails off the outermost running track at the throat.
            let run_y = if once.double_at_end(end) { d / 2.0 } else { 0.0 };
            let s_branch_toe = s_e * (once.zone_of(end) + once.fan_at(end).fan + 3.0);
            head = diverge_pts(s_branch_toe, side_t * run_y, -s_e, side_t * (y_branch + self.m.dd - run_y), n_turn);
            start = head[head.len() - 1];
            start_heading = -s_e;
            reach = s_branch_toe.abs() + 4.0;
        }
        Some(BranchStart { end, s_e, plat_end, station_loop_ext, outer_y: outer.y, lead, start, start_heading, head, reach })
    }

    /// The depot on a branch leaving one station end.
    pub(super) fn from_end(&self, end: StationEnd) -> Option<DepotPlan> {
        let bs = self.branch_start(end)?;
        for &r in &[200.0] {
            if let Some(plan) = self.along_arc(&bs, r) {
                return Some(plan);
            }
        }
        None
    }

    /// The depot on a branch curving at radius `r` towards the target, then running straight to it.
    fn along_arc(&self, bs: &BranchStart, r: f64) -> Option<DepotPlan> {
        let [ts, ty] = self.target;
        let arc = arc_towards(bs.start, bs.start_heading, self.side_t, r, [ts, ty], self.max_turn)?;
        let arc_end = arc[arc.len() - 1];
        let straight_len = crate::math::len2(ts - arc_end[0], ty - arc_end[1]);
        if straight_len < self.m.min_straight {
            return None;
        }
        let hd: [f64; 2] = [(ts - arc_end[0]) / straight_len, (ty - arc_end[1]) / straight_len];
        // The lead's end (or the reversal's S) and the curve: on dry land, off the plaza and the station.
        let mut curve: Vec<[f64; 2]> = bs.head.clone();
        curve.extend_from_slice(&arc[1..]);
        let first_free = bs.head.len(); // the reversal's S may pass close to the neck
        if !self.polyline_clear(&curve, first_free) {
            return None;
        }
        let straight = self.sample_straight(curve, hd, straight_len);
        // The depot stands with its neck at the target, or set back until its headshunt ends there.
        for &shift in &[0.0, self.m.hs_len] {
            if let Some(plan) = self.depot_at_shift(bs, &straight, shift) {
                return Some(plan);
            }
        }
        None
    }

    /// The straight, sampled every 4 m or so from the curve's end to the target.
    fn sample_straight(&self, curve: Vec<[f64; 2]>, hd: [f64; 2], straight_len: f64) -> BranchStraight {
        let once = self.once;
        let keep = once.input.keep_clear;
        let k_s = f64::max(1.0, (straight_len / 4.0).ceil());
        let step_s = straight_len / k_s;
        let mut straight = BranchStraight {
            curve,
            target: self.target,
            hd,
            straight_len,
            step_s,
            sample_bad: Vec::with_capacity(k_s as usize + 1),
            sample_wet: Vec::with_capacity(k_s as usize + 1),
        };
        let mut q = 0.0;
        while q <= k_s {
            let [ps, py] = straight.at(-straight_len + q * step_s);
            let w = once.to_world(ps, py);
            let bad = self.on_station(ps, py) || keep.is_some_and(|kc| kc(w[0], w[1], 3.0)) || once.is_open_water_at(w[0], w[1]);
            straight.sample_bad.push(bad);
            straight.sample_wet.push(once.is_water(w[0], w[1], 3.0));
            q += 1.0;
        }
        straight
    }
}
