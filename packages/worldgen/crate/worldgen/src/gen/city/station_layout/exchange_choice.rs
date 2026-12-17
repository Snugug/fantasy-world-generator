//! The exchange-sidings search of `yardChoice` (port of packages/generator/src/city/station-layout/yard-choice.ts):
//! where a depot station's exchange sidings fit beside the platforms.

use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::{diverge_length, diverge_pts, ladder_toes, StationEnd, STATION_BANK_CLEARANCE_M, TRACK_HALF_WIDTH_M};
use super::yard_choice::YardChoice;
use crate::core::{goods_train_length_for, platform_faces, station_building_size};

/// `exchangeChoice.now`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ExchangeChoice {
    pub yard: YardChoice,
    pub s_toe: f64,
    pub outward: bool,
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// The exchange-sidings search of `yardChoice` (only at a depot station with a depot).
    pub(super) fn lay_exchange_choice(&mut self) {
        let input = self.input;
        let n_turn = self.n_turn;
        let d = self.d;
        let params = self.params;
        let exchange_n = self.exchange_n;
        let exchange_len_m = self.exchange_len_m;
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
            let depot = self.depot.as_ref().unwrap();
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
                // Pure tests only from here on: once chosen, the TS's remaining iterations change nothing.
                if self.exchange_choice.is_some() {
                    continue;
                }
                // Alongside the platforms on the far side only where the building can stand on the town side.
                if !outward {
                    let sz = station_building_size(
                        platform_faces(&self.plan, self.terminus),
                        self.len_l,
                        &params,
                        input.tier.unwrap_or(self.input.settlement.administrative_tier),
                    );
                    let y_in = self.extent_on(self.town_side) + 3.0;
                    let y_out = y_in + sz.depth_m + sz.forecourt_depth_m;
                    let ts = self.town_side;
                    if !self.rect_dry(-sz.length_m / 2.0, sz.length_m / 2.0, f64::min(ts * y_in, ts * y_out), f64::max(ts * y_in, ts * y_out), 1.0) {
                        continue;
                    }
                }
                for &end in &ends_try {
                    if self.exchange_choice.is_some() {
                        break;
                    }
                    let s_e = if end == StationEnd::A { -1.0 } else { 1.0 };
                    let plat_end = self.plat_end(end);
                    let outer = self.outer_on(side, Some(end));
                    if outer.lane < 0 {
                        continue;
                    }
                    let fan_here = self.fan_at(end);
                    let own_toe = fan_here.toe.get(&(outer.lane as usize)).copied();
                    let zone_here = self.zone_of(end);
                    // The outermost track's y (as a positive distance on `side`) at |s|.
                    let outer_y_at = |s_abs: f64| -> f64 {
                        let ot = match own_toe {
                            Some(t) => t,
                            None => return outer.y,
                        };
                        let curve = diverge_pts(zone_here + ot.toe, ot.run_y, -1.0, side * outer.y - ot.run_y, n_turn);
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
                    };
                    let mut s_toe_abs = -1.0;
                    let mut y_toe = 0.0;
                    let mut lengthen_to = 0.0;
                    let y_neck: f64;
                    let s_buf_abs: f64;
                    if !outward {
                        // Alongside the platforms.
                        y_neck = self.extent_on(side) + f64::max(self.side_edge, 1.5) + 0.5;
                        let last_s = match own_toe {
                            Some(t) => zone_here + t.toe - 4.0,
                            None => self.natural_throat(end) - 4.0,
                        };
                        // The toe as far in as the S across to the neck allows (the neck 8 m past the platform end).
                        let mut sa = plat_end + 8.0 + diverge_length(y_neck - outer.y, n_turn);
                        while sa <= last_s + 1e-9 {
                            let y = outer_y_at(sa);
                            if plat_end + 8.0 + diverge_length(y_neck - y, n_turn) <= sa + 1e-9 {
                                s_toe_abs = sa;
                                y_toe = y;
                                break;
                            }
                            sa += 2.0;
                        }
                        if s_toe_abs < 0.0 {
                            continue;
                        }
                        s_buf_abs = s_toe_abs - diverge_length(y_neck - y_toe, n_turn) - ex_fan - 2.0 - exchange_len_m;
                    } else {
                        // Beyond the platform end.
                        s_toe_abs = plat_end + 8.0;
                        y_toe = outer_y_at(s_toe_abs);
                        y_neck = y_toe + d;
                        s_buf_abs = s_toe_abs + diverge_length(y_neck - y_toe, n_turn) + ex_fan + 2.0 + exchange_len_m;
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
                        let lr = if end == StationEnd::A { self.lead_reach.a } else { self.lead_reach.b };
                        let within = f64::max(self.natural_throat(end), lr) + refuge_ext_m;
                        if s_buf_abs + 4.0 > within && !lengthen {
                            continue;
                        }
                        lengthen_to = if s_buf_abs + 4.0 > within { s_buf_abs + 4.0 - refuge_ext_m } else { 0.0 };
                    }
                    let y_outer = y_toe;
                    let dc = y_neck - y_outer;
                    let lc = diverge_length(dc, n_turn);
                    let s_toe = s_e * s_toe_abs;
                    let s_buf = s_e * s_buf_abs;
                    let s0 = f64::min(s_buf, s_toe);
                    let s1 = f64::max(s_buf, s_toe);
                    let y_in = side * (y_outer + TRACK_HALF_WIDTH_M);
                    let y_far = side * (y_neck + ex_width + TRACK_HALF_WIDTH_M + 2.0);
                    let y0 = f64::min(y_in, y_far);
                    let y1 = f64::max(y_in, y_far);
                    if branch_pts
                        .iter()
                        .any(|&[ps, py]| ps > s0 - 6.0 && ps < s1 + 6.0 && py > y0 - 6.0 && py < y1 + 6.0 && py.abs() > y_outer.abs() + 1.0)
                    {
                        continue;
                    }
                    // Dry with the bank kept clear as for the whole station.
                    if !self.rect_dry(s0, s1, f64::min(y_in, y_far), f64::max(y_in, y_far), STATION_BANK_CLEARANCE_M + TRACK_HALF_WIDTH_M) {
                        continue;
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
                            continue;
                        }
                    }
                    self.exchange_choice = Some(ExchangeChoice {
                        yard: YardChoice { side, end, s_e, plat_end, y_outer, y_neck, dc, lc },
                        s_toe,
                        outward,
                    });
                    if lengthen_to > 0.0 {
                        match end {
                            StationEnd::A => self.lead_reach.a = f64::max(self.lead_reach.a, lengthen_to),
                            StationEnd::B => self.lead_reach.b = f64::max(self.lead_reach.b, lengthen_to),
                        }
                    }
                }
            }
        }
        if self.exchange_choice.is_none() {
            self.exchange_fallback = Some(
                "no dry ground beside the platforms (far side) or beyond them within the throat, clear of the goods branch, for exchange sidings"
                    .to_string(),
            );
        }
    }
}
