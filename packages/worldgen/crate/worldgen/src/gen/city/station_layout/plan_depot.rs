//! Port of packages/generator/src/city/station-layout/plan-depot.ts.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_calls::{arc_towards, DepotTargets};
use super::station_layout::{diverge_length, diverge_pts, ladder_toes, DepotPlan, StationEnd, StationGoodsLayout};
use crate::core::{headshunt_length_for, SeparateReason};
use crate::gen::city::geom_helpers::Pt;


impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// The freight branch and its depot (rules 9a–9d); see the TS doc comment. Null when none is.
    fn plan_depot(&self) -> Option<DepotPlan> {
        let input = self.input;
        let targets: Vec<Pt> = if self.goods.separate_reason == Some(SeparateReason::Dock) {
            match input.depot_targets {
                Some(DepotTargets::Lazy(f)) => f(),
                Some(DepotTargets::List(l)) => l.to_vec(),
                None => Vec::new(),
            }
        } else {
            match input.commercial_target {
                Some(Some(t)) => vec![t],
                _ => Vec::new(),
            }
        };
        let keep = input.keep_clear;
        let is_open = |x: f64, y: f64| -> bool {
            match input.is_open_water {
                Some(f) => f(x, y),
                None => self.is_water(x, y, 0.0),
            }
        };
        let d = self.d;
        let n_turn = self.n_turn;
        let hub = self.hub;
        let u = self.u;
        let l = self.l;
        let sidings = self.sidings;
        let dd = 2.0 * d;
        let xd = diverge_length(dd, n_turn);
        let mut fan_deltas: Vec<f64> = Vec::new();
        let mut j = 1;
        while j < sidings {
            fan_deltas.push(self.siding_offset(j));
            j += 1;
        }
        let fan_toes = ladder_toes(&fan_deltas, n_turn, self.ladder_gap, 0.0);
        let fan_len = fan_toes.last().copied().unwrap_or(0.0);
        // Siding 0, the longest, runs from the neck back past the fan to the buffers (layYard).
        let longest_siding_m = fan_len + 2.0 + self.depot_yard_len;
        let depot_back = longest_siding_m + 8.0;
        let depot_wide = self.siding_offset(f64::max(0.0, (sidings - 1) as f64) as i64) + self.side_edge + 6.0 + 4.5 + 4.0;
        // The longest loading platform the depot lays (layYard).
        let shed_len_m = f64::min(30.0, self.depot_yard_len * 0.45);
        let bank_m = if self.goods.shed { self.depot_yard_len - 21.0 - shed_len_m } else { f64::min(30.0, self.depot_yard_len * 0.4) };
        let hs_len = headshunt_length_for(f64::max(bank_m, if self.goods.cattle_dock { 11.0 } else { 0.0 }), &self.params);
        let loop_s = -longest_siding_m + 4.0 - xd - 2.0;
        let min_straight = -loop_s + 6.0;
        let max_span = self.params.branch_bridge_max_span_m;
        let throat_guess = f64::max(self.plat_end_a, self.plat_end_b)
            + self.p2p
            + 120.0
            + f64::max(self.station_loop_ext_at(StationEnd::A), self.station_loop_ext_at(StationEnd::B));
        // Ways off the station, in order.
        let modes: [(bool, f64); 3] = [(false, 100.0), (true, 200.0), (false, 200.0)];
        for &(reverse, max_turn) in &modes {
            for &t in &targets {
                let dx = t[0] - hub[0];
                let dy = t[1] - hub[1];
                // A target the straight line crosses the sea or a lake to (tested every 25 m) is not tried.
                let steps = (crate::math::len2(dx, dy) / 25.0).ceil();
                let mut crosses = false;
                let mut k = 1.0;
                while k < steps && !crosses {
                    crosses = is_open(hub[0] + (dx * k) / steps, hub[1] + (dy * k) / steps);
                    k += 1.0;
                }
                if crosses {
                    continue;
                }
                let ts = dx * u[0] + dy * u[1];
                let ty = dx * l[0] + dy * l[1];
                let side_t: f64 = if ty >= 0.0 { 1.0 } else { -1.0 };
                let pref_end = if self.terminus {
                    StationEnd::A
                } else if ts >= 0.0 {
                    StationEnd::B
                } else {
                    StationEnd::A
                };
                let ends_try: Vec<StationEnd> = if self.terminus {
                    vec![StationEnd::A]
                } else {
                    vec![pref_end, if pref_end == StationEnd::A { StationEnd::B } else { StationEnd::A }]
                };
                let ext_side = self.extent_on(side_t);
                let ext_other = self.extent_on(-side_t);
                let on_station = |ps: f64, py: f64| -> bool {
                    ps.abs() < throat_guess && py * side_t < ext_side + 4.0 && -py * side_t < ext_other + 4.0
                };
                let check = |ps: f64, py: f64, r: f64, off_station: bool| -> bool {
                    if off_station && on_station(ps, py) {
                        return false;
                    }
                    let w = self.to_world(ps, py);
                    if let Some(kc) = keep {
                        if kc(w[0], w[1], r) {
                            return false;
                        }
                    }
                    if self.is_water(w[0], w[1], r) {
                        return false;
                    }
                    true
                };
                for &end in &ends_try {
                    let s_e = if end == StationEnd::A { -1.0 } else { 1.0 };
                    let plat_end = self.plat_end(end);
                    let station_loop_ext = self.station_loop_ext_at(end);
                    let outer = self.outer_on(side_t, Some(end));
                    if outer.lane < 0 {
                        continue;
                    }
                    let y_branch = ext_side + 8.0;
                    let dc = y_branch - outer.y;
                    let lc = diverge_length(dc, n_turn);
                    let s_toe = s_e * (plat_end + 8.0 + station_loop_ext);
                    let lead = diverge_pts(s_toe, side_t * outer.y, s_e, side_t * dc, n_turn);
                    let start: [f64; 2];
                    let start_heading: f64;
                    let head: Vec<[f64; 2]>;
                    let neck: Option<Vec<[f64; 2]>> = None;
                    let reach: f64;
                    if !reverse {
                        start = [s_toe + s_e * (lc + 12.0), side_t * y_branch];
                        start_heading = s_e;
                        head = vec![start];
                        reach = plat_end + 8.0 + station_loop_ext + lc + 12.0;
                    } else {
                        // By a reversal: the branch trails off the outermost running track at the throat.
                        let run_y = if self.double_at_end(end) { d / 2.0 } else { 0.0 };
                        let s_branch_toe = s_e * (self.zone_of(end) + self.fan_at(end).fan + 3.0);
                        head = diverge_pts(s_branch_toe, side_t * run_y, -s_e, side_t * (y_branch + dd - run_y), n_turn);
                        start = head[head.len() - 1];
                        start_heading = -s_e;
                        reach = s_branch_toe.abs() + 4.0;
                    }
                    for &r in &[200.0] {
                        let arc = match arc_towards(start, start_heading, side_t, r, [ts, ty], max_turn) {
                            Some(a) => a,
                            None => continue,
                        };
                        let arc_end = arc[arc.len() - 1];
                        let straight_len = crate::math::len2(ts - arc_end[0], ty - arc_end[1]);
                        if straight_len < min_straight {
                            continue;
                        }
                        let hd: [f64; 2] = [(ts - arc_end[0]) / straight_len, (ty - arc_end[1]) / straight_len];
                        // The lead's end (or the reversal's S) and the curve: on dry land, off the plaza and the station.
                        let mut curve: Vec<[f64; 2]> = head.clone();
                        curve.extend_from_slice(&arc[1..]);
                        let first_free = head.len(); // the reversal's S may pass close to the neck
                        let mut ok = true;
                        let mut i = 0;
                        while i + 1 < curve.len() && ok {
                            let p0 = curve[i];
                            let p1 = curve[i + 1];
                            let k = f64::max(1.0, (crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]) / 8.0).ceil());
                            let mut q = 0.0;
                            while q <= k && ok {
                                if !check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3.0, i >= first_free)
                                {
                                    ok = false;
                                }
                                q += 1.0;
                            }
                            i += 1;
                        }
                        if !ok {
                            continue;
                        }
                        // The straight, sampled every 4 m or so from the curve's end to the target.
                        let at_s = |aa: f64| -> [f64; 2] { [ts + hd[0] * aa, ty + hd[1] * aa] };
                        let k_s = f64::max(1.0, (straight_len / 4.0).ceil());
                        let step_s = straight_len / k_s;
                        let mut sample_bad: Vec<bool> = Vec::with_capacity(k_s as usize + 1);
                        let mut sample_wet: Vec<bool> = Vec::with_capacity(k_s as usize + 1);
                        let mut q = 0.0;
                        while q <= k_s {
                            let [ps, py] = at_s(-straight_len + q * step_s);
                            let w = self.to_world(ps, py);
                            sample_bad.push(on_station(ps, py) || keep.is_some_and(|kc| kc(w[0], w[1], 3.0)) || is_open(w[0], w[1]));
                            sample_wet.push(self.is_water(w[0], w[1], 3.0));
                            q += 1.0;
                        }
                        // The depot stands with its neck at the target, or set back until its headshunt ends there.
                        for &shift in &[0.0, hs_len] {
                            if straight_len - shift < min_straight {
                                continue;
                            }
                            // Dry up to the loop's outer turnout, or over one river on a bridge that ends short of it.
                            let q_end = ((straight_len - shift + loop_s) / step_s).floor();
                            let mut span: Option<[f64; 2]> = None;
                            let mut spans = 0;
                            let mut wet_prev = false;
                            let mut ok2 = true;
                            let mut q = 0.0;
                            while q <= q_end {
                                // `sampleBad[q]` past the end is undefined (falsy); `sampleWet[q]!` likewise.
                                let qi = q as usize;
                                if sample_bad.get(qi).copied().unwrap_or(false) {
                                    ok2 = false;
                                    break;
                                }
                                let aa = -straight_len + q * step_s;
                                let wet = sample_wet.get(qi).copied().unwrap_or(false);
                                if wet && !wet_prev {
                                    spans += 1;
                                    span = Some([aa, aa]);
                                }
                                if wet {
                                    span.as_mut().unwrap()[1] = aa;
                                }
                                wet_prev = wet;
                                q += 1.0;
                            }
                            // A bridge ends on dry land before the loop, and spans no more than the era allows.
                            if !ok2 || spans > 1 || wet_prev || span.is_some_and(|sp| sp[1] - sp[0] + 8.0 > max_span) {
                                continue;
                            }
                            let bridge: Vec<[[f64; 2]; 2]> = match span {
                                Some(sp) => vec![[
                                    at_s(f64::max(-straight_len, sp[0] - 4.0)),
                                    at_s(f64::min(loop_s - shift - 4.0, sp[1] + 4.0)),
                                ]],
                                None => Vec::new(),
                            };
                            let t0 = at_s(-shift);
                            for &dep_side in &[1.0, -1.0] {
                                // Depot frame in station coordinates: neck J, along hd, across n (sidings on +n).
                                let n: [f64; 2] = [-hd[1] * dep_side, hd[0] * dep_side];
                                let jj: [f64; 2] = [t0[0] + n[0] * dd, t0[1] + n[1] * dd];
                                let at = |aa: f64, cc: f64| -> [f64; 2] {
                                    [jj[0] + hd[0] * aa + n[0] * cc, jj[1] + hd[1] * aa + n[1] * cc]
                                };
                                let s_pts: Vec<[f64; 2]> =
                                    diverge_pts(-xd, -dd, 1.0, dd, n_turn).into_iter().map(|[aa, cc]| at(aa, cc)).collect();
                                // The connection closing the loop: off siding 0 just inside its buffers.
                                let loop_ac = diverge_pts(-longest_siding_m + 4.0, 0.0, -1.0, -dd, n_turn);
                                let lp: Vec<[f64; 2]> = loop_ac.into_iter().map(|[aa, cc]| at(aa, cc)).collect();
                                let mut fine = true;
                                for pts in [&s_pts, &lp] {
                                    let mut i = 0;
                                    while i + 1 < pts.len() && fine {
                                        let p0 = pts[i];
                                        let p1 = pts[i + 1];
                                        let k = f64::max(1.0, (crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]) / 8.0).ceil());
                                        let mut q = 0.0;
                                        while q <= k && fine {
                                            if !check(p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k, 3.0, true) {
                                                fine = false;
                                            }
                                            q += 1.0;
                                        }
                                        i += 1;
                                    }
                                }
                                // The depot: from the headshunt end back past the buffers, across the sidings and roads.
                                let steps_a = f64::max(1.0, ((hs_len + depot_back) / 8.0).ceil());
                                let mut q = 0.0;
                                while q <= steps_a && fine {
                                    let aa = -depot_back + ((hs_len + depot_back) * q) / steps_a;
                                    let mut cc = -2.0;
                                    while cc <= depot_wide + 0.01 && fine {
                                        let [ps, py] = at(aa, cc);
                                        if !check(ps, py, 2.0, true) {
                                            fine = false;
                                        }
                                        cc += 6.0;
                                    }
                                    q += 1.0;
                                }
                                if !fine {
                                    continue;
                                }
                                // The straight, with the bridge's ends and the loop's turnouts on it.
                                let mut straight: Vec<[f64; 2]> = Vec::new();
                                for &[p, q] in &bridge {
                                    straight.push(p);
                                    straight.push(q);
                                }
                                straight.push(at_s(loop_s + 2.0 - shift));
                                let mut tail: Vec<[f64; 2]> = curve.clone();
                                tail.extend_from_slice(&straight);
                                tail.extend_from_slice(&s_pts);
                                let branch: Vec<[f64; 2]> = if reverse {
                                    tail
                                } else {
                                    let mut b = lead.clone();
                                    b.extend_from_slice(&tail);
                                    b
                                };
                                let mut station_loop: Option<Vec<[f64; 2]>> = None;
                                if station_loop_ext > 0.0 {
                                    // The station's loop for the branch (rule 6), outside the track the lead leaves.
                                    let s0 = s_e * (plat_end + 8.0);
                                    let s1 = s_e * (plat_end + 8.0 + self.loop_len_m);
                                    let mut sl = diverge_pts(s0, side_t * outer.y, s_e, side_t * d, n_turn);
                                    let mut back = diverge_pts(s1, side_t * outer.y, -s_e, side_t * d, n_turn);
                                    back.reverse();
                                    sl.extend(back);
                                    station_loop = Some(sl);
                                }
                                return Some(DepotPlan {
                                    end,
                                    branch,
                                    lead_pts: if reverse { 0 } else { lead.len() },
                                    neck,
                                    J: jj,
                                    hd,
                                    n,
                                    hs_len,
                                    lead_reach: reach,
                                    loop_: lp,
                                    bridges: bridge,
                                    station_loop,
                                });
                            }
                        }
                    }
                }
            }
        }
        None
    }

    /// Part of `layoutStationOnce`: `planDepot`, `depot`.
    pub fn plan_depot_part(&mut self) {
        self.depot = if self.goods_layout == StationGoodsLayout::Depot { self.plan_depot() } else { None };
    }
}
