//! Exchange-sidings site search for a depot station (plan rule 9c): finds dry, clear ground
//! alongside or beyond the platforms for exchange sidings.

use super::layout_context::StationLayoutContext;
use super::station_layout::{diverge_length, diverge_pts, ladder_toes, StationEnd, STATION_BANK_CLEARANCE_M, TRACK_HALF_WIDTH_M};
use super::throat_fan::{FanToe, OuterOn};
use super::yard_choice::YardChoice;
use crate::core::{goods_train_length_for, platform_faces, station_building_size};

/// Selected placement for a depot station's exchange sidings.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct ExchangeChoice {
    pub yard: YardChoice,
    pub s_toe: f64,
    pub outward: bool,
}

/// What the exchange search measures once: the sidings' fan and width, and the depot's tracks to keep off.
struct ExchangeGround {
    ex_fan: f64,
    ex_width: f64,
    /// The depot's tracks at the station end, sampled every 4 m (station coordinates).
    branch_pts: Vec<[f64; 2]>,
}

/// The outermost station track on one side at one end, with the turnout it leaves its running line by.
struct OuterTrack {
    own_toe: Option<FanToe>,
    zone_here: f64,
    outer: OuterOn,
    side: f64,
    n_turn: f64,
}

impl OuterTrack {
    /// The outermost track's y (as a positive distance on `side`) at |s|.
    fn y_at(&self, s_abs: f64) -> f64 {
        let (outer, side) = (self.outer, self.side);
        let ot = match self.own_toe {
            Some(t) => t,
            None => return outer.y,
        };
        let curve = diverge_pts(self.zone_here + ot.toe, ot.run_y, -1.0, side * outer.y - ot.run_y, self.n_turn);
            if s_abs <= curve[curve.len() - 1][0] {
                return outer.y;
            }
            let mut i = 0;
            while i + 1 < curve.len() {
                let [s0, y0] = curve[i + 1];
                let [s1, y1] = curve[i];
                if s_abs >= s0 && s_abs <= s1 {
                    return (y0 + ((y1 - y0) * (s_abs - s0)) / f64::max(1e-9, s1 - s0)) * side;
                }
                i += 1;
            }
            ot.run_y * side
    }
}

/// Where the exchange sidings' lead leaves the outermost track, their neck and how far they reach.
struct ExchangeToe {
    s_toe_abs: f64,
    y_toe: f64,
    y_neck: f64,
    s_buf_abs: f64,
    /// |s| the end's lead must be lengthened to for them (0: not at all).
    lengthen_to: f64,
}

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// The sidings' fan and width, and the depot's tracks at the station end.
    fn exchange_ground(&self) -> ExchangeGround {
        let n_turn = self.n_turn;
        let exchange_n = self.goods_sizes.exchange_n;
        let ex_fan = {
            let mut deltas: Vec<f64> = Vec::new();
            let mut j = 1;
            while j < exchange_n {
                deltas.push(self.siding_offset(j));
                j += 1;
            }
            let toes = ladder_toes(&deltas, n_turn, self.ladder_gap, 0.0);
            toes.last().copied().unwrap_or(0.0)
        };
        let ex_width = self.siding_offset(exchange_n - 1);
        // The depot's tracks at the station end, sampled every 4 m (station coordinates).
        let mut branch_pts: Vec<[f64; 2]> = Vec::new();
        {
            let depot = self.goods_choice.depot.as_ref().unwrap();
            let empty: Vec<[f64; 2]> = Vec::new();
            for line in [&depot.branch, depot.neck.as_ref().unwrap_or(&empty), depot.station_loop.as_ref().unwrap_or(&empty)] {
                let mut i = 0;
                while i + 1 < line.len() {
                    let p0 = line[i];
                    let p1 = line[i + 1];
                    let k = f64::max(1.0, (crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]) / 4.0).ceil());
                    let mut q = 0.0;
                    while q <= k {
                        branch_pts.push([p0[0] + ((p1[0] - p0[0]) * q) / k, p0[1] + ((p1[1] - p0[1]) * q) / k]);
                        q += 1.0;
                    }
                    i += 1;
                }
            }
        }
        ExchangeGround { ex_fan, ex_width, branch_pts }
    }

    /// Whether the station building can stand dry on the town side (so the sidings may lie alongside on the far side).
    fn building_dry_on_town_side(&self) -> bool {
        let input = self.input;
        let params = self.params;
            let sz = station_building_size(
                platform_faces(&self.plan, self.terminus),
                self.len_l,
                &params,
                input.tier.unwrap_or(self.input.settlement.administrative_tier),
            );
            let y_in = self.extent_on(self.town_side) + 3.0;
            let y_out = y_in + sz.depth_m + sz.forecourt_depth_m;
            let ts = self.town_side;
        self.rect_dry(-sz.length_m / 2.0, sz.length_m / 2.0, f64::min(ts * y_in, ts * y_out), f64::max(ts * y_in, ts * y_out), 1.0)
    }

    /// The toe for sidings alongside the platforms: as far in as the S across to the neck allows.
    fn exchange_toe_alongside(&self, ground: &ExchangeGround, track: &OuterTrack, end: StationEnd, plat_end: f64) -> Option<ExchangeToe> {
        let n_turn = self.n_turn;
        let (outer, side) = (track.outer, track.side);
        let mut s_toe_abs = -1.0;
        let mut y_toe = 0.0;
            let y_neck = self.extent_on(side) + f64::max(self.side_edge, 1.5) + 0.5;
            let last_s = match track.own_toe {
                Some(t) => track.zone_here + t.toe - 4.0,
                None => self.natural_throat(end) - 4.0,
            };
            // The toe as far in as the S across to the neck allows (the neck 8 m past the platform end).
            let mut sa = plat_end + 8.0 + diverge_length(y_neck - outer.y, n_turn);
            while sa <= last_s + 1e-9 {
                let y = track.y_at(sa);
                if plat_end + 8.0 + diverge_length(y_neck - y, n_turn) <= sa + 1e-9 {
                    s_toe_abs = sa;
                    y_toe = y;
                    break;
                }
                sa += 2.0;
            }
            if s_toe_abs < 0.0 {
                return None;
            }
            let s_buf_abs = s_toe_abs - diverge_length(y_neck - y_toe, n_turn) - ground.ex_fan - 2.0 - self.goods_sizes.exchange_len_m;
        Some(ExchangeToe { s_toe_abs, y_toe, y_neck, s_buf_abs, lengthen_to: 0.0 })
    }

    /// The toe for sidings beyond the platform end, if they end within the station's end (or it may be lengthened for them).
    fn exchange_toe_beyond(
        &self,
        ground: &ExchangeGround,
        track: &OuterTrack,
        end: StationEnd,
        plat_end: f64,
        lengthen: bool,
    ) -> Option<ExchangeToe> {
        let (d, n_turn, side) = (self.d, self.n_turn, track.side);
        let params = self.params;
            let s_toe_abs = plat_end + 8.0;
            let y_toe = track.y_at(s_toe_abs);
            let y_neck = y_toe + d;
            let s_buf_abs = s_toe_abs + diverge_length(y_neck - y_toe, n_turn) + ground.ex_fan + 2.0 + self.goods_sizes.exchange_len_m;
            // The station's end as it is laid without them, and beyond it any refuge loops.
            let refuge_k = if end == StationEnd::A {
                if self.double_at.a {
                    self.plan.refuge_loops.b_to_a
                } else {
                    0.0
                }
            } else if self.double_at.b && !self.terminus {
                self.plan.refuge_loops.a_to_b
            } else {
                0.0
            };
            let refuge_side = if end == StationEnd::A { -1.0 } else { 1.0 };
            let refuge_ext_m = if refuge_k > 0.0 && side != refuge_side {
                6.0 + goods_train_length_for(&params) + 2.0 * refuge_k * diverge_length(d, n_turn) + 6.0
            } else {
                0.0
            };
            let lr = if end == StationEnd::A { self.throats.lead_reach.a } else { self.throats.lead_reach.b };
            let within = f64::max(self.natural_throat(end), lr) + refuge_ext_m;
            if s_buf_abs + 4.0 > within && !lengthen {
                return None;
            }
            let lengthen_to = if s_buf_abs + 4.0 > within { s_buf_abs + 4.0 - refuge_ext_m } else { 0.0 };
        Some(ExchangeToe { s_toe_abs, y_toe, y_neck, s_buf_abs, lengthen_to })
    }

    /// Whether the sidings' ground is clear of the goods branch, dry and off the plaza.
    fn exchange_ground_free(&self, ground: &ExchangeGround, s0: f64, s1: f64, y_in: f64, y_far: f64, y_outer: f64) -> bool {
        let input = self.input;
        let y0 = f64::min(y_in, y_far);
        let y1 = f64::max(y_in, y_far);
        if ground.branch_pts
            .iter()
            .any(|&[ps, py]| ps > s0 - 6.0 && ps < s1 + 6.0 && py > y0 - 6.0 && py < y1 + 6.0 && py.abs() > y_outer.abs() + 1.0)
        {
            return false;
        }
        // Dry with the bank kept clear as for the whole station.
        if !self.rect_dry(s0, s1, f64::min(y_in, y_far), f64::max(y_in, y_far), STATION_BANK_CLEARANCE_M + TRACK_HALF_WIDTH_M) {
            return false;
        }
        // Off the plaza.
        if let Some(kc) = input.keep_clear {
            let mut on_plaza = false;
            let mut sa = s0;
            while sa <= s1 + 1e-9 && !on_plaza {
                let mut yy = f64::min(y_in, y_far);
                while yy <= f64::max(y_in, y_far) + 1e-9 && !on_plaza {
                    let w = self.to_world(sa, yy);
                    on_plaza = kc(w[0], w[1], TRACK_HALF_WIDTH_M);
                    yy += 4.0;
                }
                sa += 8.0;
            }
            if on_plaza {
                return false;
            }
        }
        true
    }

    /// Tries the sidings on one side at one end, beyond the platform end (`outward`) or alongside; sets the choice where they fit.
    fn try_exchange_at(&mut self, ground: &ExchangeGround, outward: bool, lengthen: bool, side: f64, end: StationEnd) {
        let n_turn = self.n_turn;
        let s_e = if end == StationEnd::A { -1.0 } else { 1.0 };
        let plat_end = self.plat_end(end);
        let outer = self.outer_on(side, Some(end));
        if outer.lane < 0 {
            return;
        }
        let fan_here = self.fan_at(end);
        let own_toe = fan_here.toe.get(&(outer.lane as usize)).copied();
        let track = OuterTrack { own_toe, zone_here: self.zone_of(end), outer, side, n_turn };
        let toe = if !outward {
            self.exchange_toe_alongside(ground, &track, end, plat_end)
        } else {
            self.exchange_toe_beyond(ground, &track, end, plat_end, lengthen)
        };
        let ExchangeToe { s_toe_abs, y_toe, y_neck, s_buf_abs, lengthen_to } = match toe {
            Some(t) => t,
            None => return,
        };
        let y_outer = y_toe;
        let dc = y_neck - y_outer;
        let lc = diverge_length(dc, n_turn);
        let s_toe = s_e * s_toe_abs;
        let s_buf = s_e * s_buf_abs;
        let s0 = f64::min(s_buf, s_toe);
        let s1 = f64::max(s_buf, s_toe);
        let y_in = side * (y_outer + TRACK_HALF_WIDTH_M);
        let y_far = side * (y_neck + ground.ex_width + TRACK_HALF_WIDTH_M + 2.0);
        if !self.exchange_ground_free(ground, s0, s1, y_in, y_far, y_outer) {
            return;
        }
        self.goods_choice.exchange_choice = Some(ExchangeChoice {
            yard: YardChoice { side, end, s_e, plat_end, y_outer, y_neck, dc, lc },
            s_toe,
            outward,
        });
        if lengthen_to > 0.0 {
            match end {
                StationEnd::A => self.throats.lead_reach.a = f64::max(self.throats.lead_reach.a, lengthen_to),
                StationEnd::B => self.throats.lead_reach.b = f64::max(self.throats.lead_reach.b, lengthen_to),
            }
        }
    }

    /// Searches for a dry, clear exchange-sidings site (only at a depot station with a planned depot).
    pub(super) fn lay_exchange_choice(&mut self) {
        let input = self.input;
        let ground = self.exchange_ground();
        let ends_try: Vec<StationEnd> = if self.terminus { vec![StationEnd::A] } else { vec![StationEnd::B, StationEnd::A] };
        let mut ways: Vec<(bool, bool)> = vec![(true, false), (false, false)];
        if !input.plain {
            ways.push((true, true));
        }
        for &(outward, lengthen) in &ways {
            for side in [self.far_side, self.town_side] {
                if !outward && side != self.far_side {
                    continue;
                }
                // Pure predicates only from here on: once chosen, remaining iterations have no effect.
                if self.goods_choice.exchange_choice.is_some() {
                    continue;
                }
                // Alongside the platforms on the far side only where the building can stand on the town side.
                if !outward && !self.building_dry_on_town_side() {
                    continue;
                }
                for &end in &ends_try {
                    if self.goods_choice.exchange_choice.is_some() {
                        break;
                    }
                    self.try_exchange_at(&ground, outward, lengthen, side, end);
                }
            }
        }
        if self.goods_choice.exchange_choice.is_none() {
            self.goods_choice.exchange_fallback = Some(
                "no dry ground beside the platforms (far side) or beyond them within the throat, clear of the goods branch, for exchange sidings"
                    .to_string(),
            );
        }
    }
}
