//! Goods yard site selection, exchange siding coordination, and throat length sizing.

use super::layout_context::StationLayoutContext;
use super::station_layout::{diverge_length, StationEnd, StationGoodsLayout, TRACK_HALF_WIDTH_M};
use super::throat_fan::EndFan;
use crate::core::{goods_train_length_for, SeparateReason};

/// Chosen side, end, and neck geometry for an on-site goods yard or exchange yard.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct YardChoice {
    pub side: f64,
    pub end: StationEnd,
    pub s_e: f64,
    pub plat_end: f64,
    pub y_outer: f64,
    pub y_neck: f64,
    pub dc: f64,
    pub lc: f64,
}

impl<'s, 'a> StationLayoutContext<'s, 'a> {
    /// A depot station whose branch found no way becomes a yard station, with the reason noted.
    fn fall_back_from_depot(&mut self) {
        self.goods_choice.goods_layout = StationGoodsLayout::Yard;
        self.goods_choice.goods_fallback = Some(
            if self.goods.separate_reason == Some(SeparateReason::Dock) {
                "no branch on dry land (bar one river bridge) clear of the plaza reaches the quays"
            } else {
                "no branch on dry land (bar one river bridge) clear of the plaza reaches the commercial side"
            }
            .to_string(),
        );
    }

    /// Reserves the depot branch's lead at its end, and the plain track on past the station's loop for it.
    fn reserve_depot_lead(&mut self) {
        if let Some(depot) = self.goods_choice.depot.as_ref() {
            let (end, reach, has_loop) = (depot.end, depot.lead_reach, depot.station_loop.is_some());
            match end {
                StationEnd::A => self.throats.lead_reach.a = reach,
                StationEnd::B => self.throats.lead_reach.b = reach,
            }
            if has_loop {
                // The plain track at the branch's end runs on past the loop to the branch's turnout.
                let pe = self.plat_end(end);
                let ext = self.station_loop_ext_at(end);
                if end == StationEnd::A {
                    self.zone_a = f64::max(self.zone_a, pe + 8.0 + ext + 8.0);
                } else {
                    self.zone_b = f64::max(self.zone_b, pe + 8.0 + ext + 8.0);
                }
            }
        }
    }

    /// Whether a yard on `side` at `end` lies dry: its middle, ends and outer edge, then the whole of it.
    fn yard_option_dry(&self, opt: (f64, StationEnd)) -> bool {
        let input = self.input;
        let yard_len = self.goods_sizes.yard_len;
        let yard_width = self.goods_sizes.yard_width;
        let base = self.extent_on(opt.0) + 6.0;
        let s_e = if opt.1 == StationEnd::A { -1.0 } else { 1.0 };
        let s_mid = s_e * (self.plat_end(opt.1) - yard_len / 2.0);
        let y_mid = opt.0 * (base + yard_width / 2.0);
        let mut wet = false;
        for (ss, yy) in [
            (s_mid, y_mid),
            (s_mid - yard_len / 2.0, y_mid),
            (s_mid + yard_len / 2.0, y_mid),
            (s_mid, opt.0 * (base + yard_width)),
        ] {
            let p = self.to_world(ss, yy);
            if (input.is_wet)(p[0], p[1], 4.0) {
                wet = true;
            }
        }
        if !wet {
            // The whole yard, from its headshunt to the buffers, on dry land.
            let pe = self.plat_end(opt.1);
            let s_far = s_e * (pe + 8.0 + 110.0);
            let s_back = s_e * (pe - yard_len - 30.0);
            wet = !self.rect_dry(f64::min(s_far, s_back), f64::max(s_far, s_back), opt.0 * base, opt.0 * (base + yard_width), 2.0);
        }
        !wet
    }

    /// The goods yard beside the platforms: the far side at each end, then the town side; the first that is dry.
    fn choose_yard(&mut self) {
        let n_turn = self.n_turn;
        // Try the far side at each end, then the town side: the first whose yard is dry and off the roads.
        let ends_try: Vec<StationEnd> = if self.terminus { vec![StationEnd::A] } else { vec![StationEnd::B, StationEnd::A] };
        let mut options: Vec<(f64, StationEnd)> = Vec::new();
        for side in [self.far_side, self.town_side] {
            for &end in &ends_try {
                options.push((side, end));
            }
        }
        let mut chosen = options[0];
        for &opt in &options {
            if self.yard_option_dry(opt) {
                chosen = opt;
                break;
            }
        }
        let side = chosen.0;
        let s_e = if chosen.1 == StationEnd::A { -1.0 } else { 1.0 };
        let plat_end = self.plat_end(chosen.1);
        let outer = self.outer_on(side, Some(chosen.1));
        let y_outer = outer.y; // a positive distance on `side`
        let y_neck = self.extent_on(side) + 6.0;
        let dc = y_neck - y_outer;
        let lc = diverge_length(dc, n_turn);
        self.goods_choice.yard_choice = Some(YardChoice { side, end: chosen.1, s_e, plat_end, y_outer, y_neck, dc, lc });
        // The lead and a headshunt of at least 30 m lie inside the throat end.
        let reach = plat_end + 8.0 + lc + 34.0;
        match chosen.1 {
            StationEnd::A => self.throats.lead_reach.a = reach,
            StationEnd::B => self.throats.lead_reach.b = reach,
        }
    }

    /// Each end's fan and throat length: the turnouts, the crossover of a double line and the goods lead's reach.
    fn size_throats(&mut self) {
        let (d, n_turn) = (self.d, self.n_turn);
        // Plain track before the goods lead: the lead leaves the outermost far-side track in the plain stretch.
        self.throats.fan_a = self.fan_at(StationEnd::A);
        self.throats.fan_b = if self.terminus { None } else { Some(self.fan_at(StationEnd::B)) };
        self.throats.xover_len = diverge_length(d, n_turn);
        let xover_len = self.throats.xover_len;
        let double_at = self.double_at;
        let throat_len = |fan: &EndFan, end: StationEnd| -> f64 {
            let dbl = if end == StationEnd::A { double_at.a } else { double_at.b };
            fan.fan + (if dbl { 6.0 + xover_len } else { 0.0 }) + 6.0
        };
        self.throats.throat_a0 = f64::max(self.zone_a + throat_len(&self.throats.fan_a, StationEnd::A), self.throats.lead_reach.a);
        self.throats.throat_b0 = match self.throats.fan_b.as_ref() {
            Some(fb) => f64::max(self.zone_b + throat_len(fb, StationEnd::B), self.throats.lead_reach.b),
            None => 0.0,
        };
    }

    /// The refuge loops (plan rule 11) and the turntable's ground (rule 14) beyond each throat, and the throat ends with them.
    fn extend_throats(&mut self) {
        let input = self.input;
        let (d, n_turn) = (self.d, self.n_turn);
        let params = self.params;
        // Refuge loops (plan rule 11) beyond the throat at the end trains leave by into the stretch that asks for them.
        self.throats.refuge_x = diverge_length(d, n_turn);
        self.throats.refuge_len = goods_train_length_for(&params);
        self.throats.refuge_at_a = if self.double_at.a { self.plan.refuge_loops.b_to_a } else { 0.0 };
        self.throats.refuge_at_b = if self.double_at.b && self.throats.fan_b.is_some() { self.plan.refuge_loops.a_to_b } else { 0.0 };
        let (refuge_len, refuge_x) = (self.throats.refuge_len, self.throats.refuge_x);
        let refuge_ext = |k: f64| -> f64 {
            if k > 0.0 {
                6.0 + refuge_len + 2.0 * k * refuge_x + 6.0
            } else {
                0.0
            }
        };
        // The engine turntable's ground beyond everything else at an end (rule 14), where it is moved out for it.
        let tt_ext = diverge_length(params.turntable_diameter_m / 2.0 + TRACK_HALF_WIDTH_M + 2.5, n_turn)
            + 3.0
            + params.turntable_diameter_m
            + 12.0;
        self.throats.tt_add = input.turntable_ext_m.unwrap_or(tt_ext);
        self.throats.throat_a = self.throats.throat_a0
            + refuge_ext(self.throats.refuge_at_a)
            + (if input.turntable_ext_at == Some(StationEnd::A) { self.throats.tt_add } else { 0.0 });
        self.throats.throat_b = if self.throats.fan_b.is_some() {
            self.throats.throat_b0
                + refuge_ext(self.throats.refuge_at_b)
                + (if input.turntable_ext_at == Some(StationEnd::B) { self.throats.tt_add } else { 0.0 })
        } else {
            0.0
        };
    }

    /// Stage 4: chooses goods yard / exchange siding sites (with depot fallback) and sizes both throats.
    pub(super) fn choose_goods_yard_and_throats(&mut self) {
        let params = self.params;
        if self.goods_choice.goods_layout == StationGoodsLayout::Depot && self.goods_choice.depot.is_none() {
            self.fall_back_from_depot();
        }
        self.reserve_depot_lead();
        self.goods_sizes.yard_width = self.siding_offset(f64::max(0.0, (self.goods_sizes.sidings - 1) as f64) as i64) + 14.0;
        self.goods_choice.yard_choice = None;
        if self.goods_choice.goods_layout == StationGoodsLayout::Yard {
            self.choose_yard();
        }
        // Exchange sidings (rule 9c of the plan).
        self.goods_choice.exchange_choice = None;
        self.goods_choice.exchange_fallback = None;
        self.goods_sizes.exchange_n = f64::max(1.0, params.exchange_sidings.round()) as i64;
        self.goods_sizes.exchange_len_m = self.goods_sizes.trip_train_m;
        if self.goods_choice.goods_layout == StationGoodsLayout::Depot && self.goods_choice.depot.is_some() {
            self.lay_exchange_choice();
        }
        self.size_throats();
        self.extend_throats();
        // Lanes → polylines (a side to b side).
        self.throats.lane_index_to_track = vec![-1; self.lanes.len()];
        self.throats.lane_local = vec![Vec::new(); self.lanes.len()];
        self.throats.straight_a = self.throats.fan_a.straight.iter().map(|&(_, i)| i).collect();
        self.throats.straight_b = match self.throats.fan_b.as_ref() {
            Some(fb) => fb.straight.iter().map(|&(_, i)| i).collect(),
            None => Vec::new(),
        };
    }
}