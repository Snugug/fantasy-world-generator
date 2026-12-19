//! The goods tracks of lay-yard.ts: the yard beside the platforms, the branch and its depot, and a depot
//! station's exchange sidings.

use super::exchange_choice::ExchangeChoice;
use super::lay_yard::{YardFrame, YardOpts};
use super::layout_station_once_args::LayoutStationOnce;
use super::station_layout::{diverge_pts, StationEnd, StationTrack, StationTrackRole};
use super::yard_choice::YardChoice;
use crate::gen::city::geom_helpers::Pt;

impl<'s, 'a> LayoutStationOnce<'s, 'a> {
    /// The goods yard beside the platforms: its lead off the outermost track, its headshunt and its sidings.
    pub(super) fn lay_goods_yard(&mut self, yc: YardChoice, sidings: i64) {
        let n_turn = self.n_turn;
        // Trailing lead: toe inward, diverging leg heading out towards the end.
        let s_toe = yc.s_e * (yc.plat_end + 8.0);
        let lead = diverge_pts(s_toe, yc.side * yc.y_outer, yc.s_e, yc.side * yc.dc, n_turn);
        self.add_track(StationTrackRole::GoodsLead, &lead);
        let js = s_toe + yc.s_e * yc.lc;
        // Headshunt beyond the neck, parallel to the running lines, ending short of the throat end.
        let throat_here = if yc.end == StationEnd::A { self.throats.throat_a0 } else { self.throats.throat_b0 };
        let hs_end = f64::min(js.abs() + 50.0, throat_here - 4.0);
        let yard_len = self.goods_sizes.yard_len;
        self.lay_yard(
            YardFrame::Station { js, k: yc.s_e, side: yc.side, y_neck: yc.y_neck },
            hs_end - js.abs(),
            YardOpts { sidings, len_m: yard_len, handling: true },
        );
    }

    /// The freight branch off the station and its depot (planDepot); the first of the depot's tracks.
    pub(super) fn lay_goods_depot(&mut self, sidings: i64) -> i64 {
        let depot = self.goods_choice.depot.take().unwrap();
        // Separate goods station: the freight branch off the station to its depot (planDepot).
        if let Some(neck) = depot.neck.as_ref() {
            self.add_track(StationTrackRole::GoodsLead, neck);
        }
        // The station's run-round loop for the branch (plan rule 6), part of the station.
        if let Some(sl) = depot.station_loop.as_ref() {
            self.add_track(StationTrackRole::RunRound, sl);
        }
        let bi = self.add_track(StationTrackRole::GoodsBranch, &depot.branch);
        if !self.freight.branch_tracks.contains(&(bi as usize)) {
            self.freight.branch_tracks.push(bi as usize);
        }
        if !depot.bridges.is_empty() {
            let bridges: Vec<Vec<Pt>> =
                depot.bridges.iter().map(|&[p, q]| vec![self.to_world(p[0], p[1]), self.to_world(q[0], q[1])]).collect();
            self.tracks_out[bi as usize].bridges = Some(bridges);
        }
        let depot_from = self.tracks_out.len() as i64;
        let depot_yard_len = self.goods_sizes.depot_yard_len;
        self.lay_yard(
            YardFrame::Depot { j: depot.J, hd: depot.hd, n: depot.n },
            depot.hs_len,
            YardOpts { sidings, len_m: depot_yard_len, handling: true },
        );
        // The depot's run-round loop beside the branch's approach (rule 9c).
        let pts: Vec<Pt> = depot.loop_.iter().map(|&[s, y]| self.to_world(s, y)).collect();
        self.tracks_out.push(StationTrack { role: StationTrackRole::RunRound, pts, bridges: None, services: None });
        self.goods_choice.depot = Some(depot);
        depot_from
    }

    /// The exchange sidings (rule 9c of the plan): part of the station.
    pub(super) fn lay_exchange_sidings(&mut self, ex: ExchangeChoice) {
        let n_turn = self.n_turn;
        let yc = ex.yard;
        // Alongside the platforms the lead runs in from its toe to the neck and the roads on in;
        // beyond the platform end it runs out from its toe and the roads on out.
        let way = if ex.outward { yc.s_e } else { -yc.s_e };
        let js = ex.s_toe + way * yc.lc;
        let from = self.tracks_out.len();
        let lead = diverge_pts(ex.s_toe, yc.side * yc.y_outer, way, yc.side * yc.dc, n_turn);
        self.add_track(StationTrackRole::GoodsLead, &lead);
        let (exchange_n, exchange_len_m) = (self.goods_sizes.exchange_n, self.goods_sizes.exchange_len_m);
        let st = self.lay_yard(
            YardFrame::Station { js, k: -way, side: yc.side, y_neck: yc.y_neck },
            0.0,
            YardOpts { sidings: exchange_n, len_m: exchange_len_m, handling: false },
        );
        // Track indexes from `layYard` are never −1 here (every siding has two points or more).
        self.freight.exchange_siding_tracks.extend(st.into_iter().map(|t| t as usize));
        for i in from..self.tracks_out.len() {
            self.freight.exchange_tracks.push(i);
        }
    }
}
