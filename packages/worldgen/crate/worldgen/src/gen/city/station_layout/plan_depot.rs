//! Port of packages/generator/src/city/station-layout/plan-depot.ts.
//!
//! The search for a freight branch and depot: its measures, its targets and the ways off the station.
//! The branch off one station end is in `depot_branch.rs`, the depot at its end in `depot_site.rs`.

use super::depot_branch::DepotApproach;
use super::layout_station_once_args::LayoutStationOnce;
use super::station_calls::DepotTargets;
use super::station_layout::{diverge_length, ladder_toes, DepotPlan, StationEnd, StationGoodsLayout};
use crate::core::{headshunt_length_for, SeparateReason};
use crate::gen::city::geom_helpers::Pt;

/// Lengths the depot search derives once from the station's dimensions.
pub(super) struct DepotMeasures {
    /// `dd`: twice the track spacing.
    pub dd: f64,
    /// `xd`: the length of a turnout diverging by `dd`.
    pub xd: f64,
    pub longest_siding_m: f64,
    pub depot_back: f64,
    pub depot_wide: f64,
    pub hs_len: f64,
    pub loop_s: f64,
    pub min_straight: f64,
    pub max_span: f64,
    pub throat_guess: f64,
}

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// Where the branch may head: the docks for a dock depot, else the commercial district.
    fn depot_targets(&self) -> Vec<Pt> {
        let input = self.input;
        if self.goods.separate_reason == Some(SeparateReason::Dock) {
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
        }
    }

    /// Open water (sea or lake) at a world point.
    pub(super) fn is_open_water_at(&self, x: f64, y: f64) -> bool {
        match self.input.is_open_water {
            Some(f) => f(x, y),
            None => self.is_water(x, y, 0.0),
        }
    }

    /// The depot's and its branch's lengths, from the station's dimensions.
    fn depot_measures(&self) -> DepotMeasures {
        let d = self.d;
        let n_turn = self.n_turn;
        let sidings = self.goods_sizes.sidings;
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
        let longest_siding_m = fan_len + 2.0 + self.goods_sizes.depot_yard_len;
        let depot_back = longest_siding_m + 8.0;
        let depot_wide = self.siding_offset(f64::max(0.0, (sidings - 1) as f64) as i64) + self.side_edge + 6.0 + 4.5 + 4.0;
        // The longest loading platform the depot lays (layYard).
        let shed_len_m = f64::min(30.0, self.goods_sizes.depot_yard_len * 0.45);
        let bank_m = if self.goods.shed { self.goods_sizes.depot_yard_len - 21.0 - shed_len_m } else { f64::min(30.0, self.goods_sizes.depot_yard_len * 0.4) };
        let hs_len = headshunt_length_for(f64::max(bank_m, if self.goods.cattle_dock { 11.0 } else { 0.0 }), &self.params);
        let loop_s = -longest_siding_m + 4.0 - xd - 2.0;
        let min_straight = -loop_s + 6.0;
        let max_span = self.params.branch_bridge_max_span_m;
        let throat_guess = f64::max(self.plat_end_a, self.plat_end_b)
            + self.p2p
            + 120.0
            + f64::max(self.station_loop_ext_at(StationEnd::A), self.station_loop_ext_at(StationEnd::B));
        DepotMeasures { dd, xd, longest_siding_m, depot_back, depot_wide, hs_len, loop_s, min_straight, max_span, throat_guess }
    }

    /// Whether the straight line from the hub by (dx, dy) crosses the sea or a lake (tested every 25 m).
    fn crosses_open_water(&self, dx: f64, dy: f64) -> bool {
        let hub = self.hub;
        let steps = (crate::math::len2(dx, dy) / 25.0).ceil();
        let mut crosses = false;
        let mut k = 1.0;
        while k < steps && !crosses {
            crosses = self.is_open_water_at(hub[0] + (dx * k) / steps, hub[1] + (dy * k) / steps);
            k += 1.0;
        }
        crosses
    }

    /// The freight branch and its depot (rules 9a–9d); see the TS doc comment. Null when none is.
    fn plan_depot(&self) -> Option<DepotPlan> {
        let targets = self.depot_targets();
        let m = self.depot_measures();
        // Ways off the station, in order.
        let modes: [(bool, f64); 3] = [(false, 100.0), (true, 200.0), (false, 200.0)];
        for &(reverse, max_turn) in &modes {
            for &t in &targets {
                if let Some(plan) = self.depot_towards(&m, t, reverse, max_turn) {
                    return Some(plan);
                }
            }
        }
        None
    }

    /// The depot on a branch towards one target, leaving the station one way (`reverse`: by a reversal).
    fn depot_towards(&self, m: &DepotMeasures, t: Pt, reverse: bool, max_turn: f64) -> Option<DepotPlan> {
        let hub = self.hub;
        let u = self.u;
        let l = self.l;
        let dx = t[0] - hub[0];
        let dy = t[1] - hub[1];
        // A target the straight line crosses the sea or a lake to is not tried.
        if self.crosses_open_water(dx, dy) {
            return None;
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
        let approach = DepotApproach {
            once: self,
            m,
            reverse,
            max_turn,
            target: [ts, ty],
            side_t,
            ext_side: self.extent_on(side_t),
            ext_other: self.extent_on(-side_t),
        };
        for &end in &ends_try {
            if let Some(plan) = approach.from_end(end) {
                return Some(plan);
            }
        }
        None
    }

    /// Part of `layoutStationOnce`: `planDepot`, `depot`.
    pub fn plan_depot_part(&mut self) {
        self.goods_choice.depot = if self.goods_choice.goods_layout == StationGoodsLayout::Depot { self.plan_depot() } else { None };
    }
}
