//! Port of packages/generator/src/city/station-layout/assign.ts: the calls in the order they take
//! their tracks, and the track each takes.

use super::assign::other;
use super::assign_station_services_args::{AssignInput, AssignStationServices};
use super::station_layout::{StationDir, StationEnd, StationServicePathRole, StationTrackRole};
use crate::core::{RailServiceKind, StationCall};

/// A call's service, kind, whether it stops, and its ends (A first).
type CallKey = (u32, RailServiceKind, bool, Vec<StationEnd>);

/// The side (sign of y) goods are worked on: the yard's, else the side the goods branch leaves the station by, else the building's.
fn goods_working_side(inp: &AssignInput, branch_track: Option<usize>) -> f64 {
    let mut goods_side = inp.goods_side;
    if goods_side.is_none() {
        if let Some(bt) = branch_track {
            let p = inp.tracks[bt].pts[0];
            let o = (inp.to_world)(0.0, 0.0);
            let l1 = (inp.to_world)(0.0, 1.0);
            goods_side = Some(if (p[0] - o[0]) * (l1[0] - o[0]) + (p[1] - o[1]) * (l1[1] - o[1]) >= 0.0 { 1.0 } else { -1.0 });
        }
    }
    goods_side.unwrap_or(inp.building_side)
}

/// A service's calls that use the station alike are its one line here: one track, its trains a day together. Busiest first.
fn merged_calls_by_traffic(calls: &[StationCall]) -> Vec<StationCall> {
    let mut merged: Vec<(CallKey, StationCall)> = Vec::new();
    for c in calls {
        let mut ends = c.ends.clone();
        ends.sort_by_key(|e| *e == StationEnd::B);
        let key = (c.service_id, c.kind, c.stops, ends);
        match merged.iter_mut().find(|(k, _)| *k == key) {
            Some((_, m)) => m.trains_per_day += c.trains_per_day,
            None => merged.push((key, c.clone())),
        }
    }
    let mut order: Vec<StationCall> = merged.into_iter().map(|(_, c)| c).collect();
    order.sort_by(|p, q| q.trains_per_day.total_cmp(&p.trains_per_day).then(p.service_id.cmp(&q.service_id)));
    order
}

impl<'t> AssignStationServices<'t> {
    /// Part of `assignStationServices`: `calls`, `lanes`, `tracks`, `params`, `d`, `left` and what goes
    /// with them. The constructor of the state.
    pub fn assign(inp: AssignInput<'t>) -> Self {
        let d = inp.track_spacing_m;
        let n_turn = inp.turnout_n;
        let branch_track =
            inp.freight_tracks.iter().copied().find(|&t| inp.tracks.get(t).is_some_and(|tr| tr.role == StationTrackRole::GoodsBranch));
        let g_side = goods_working_side(&inp, branch_track);
        let n_lanes = inp.lanes.len();
        let mut st = AssignStationServices {
            inp,
            d,
            n_turn,
            load: vec![0.0; n_lanes],
            branch_track,
            g_side,
            facing_laid: Vec::new(),
            paths: Vec::new(),
            path_uids: Vec::new(),
            next_uid: 0,
            on_track: Default::default(),
            goods_calling: Vec::new(),
            exchange: Vec::new(),
        };
        let order = merged_calls_by_traffic(st.inp.calls);
        let goods_path_weight = st.inp.params.goods_path_weight;
        for call in &order {
            st.assign_call(call, goods_path_weight);
        }
        // Goods at a station whose goods go to a depot (rule 3; rule 9c of the plan): see `add_id.rs`.
        st.exchange = st.inp.exchange_sidings.clone().unwrap_or_default();
        st
    }

    /// Gives one call its track (or its two, one each way) and lays its paths there.
    fn assign_call(&mut self, call: &StationCall, goods_path_weight: f64) {
        if !(call.trains_per_day > 0.0) || call.ends.is_empty() {
            return;
        }
        let goods = call.kind == RailServiceKind::Goods;
        let weight = call.trains_per_day * (if goods { goods_path_weight } else { 1.0 });
        if goods && call.stops && !self.goods_calling.contains(&call.service_id) {
            self.goods_calling.push(call.service_id);
        }
        if call.ends.len() == 2 && !self.inp.terminus {
            self.assign_through_call(call, goods, weight);
            return;
        }
        // Turning back at its one end (a terminus: always its a end).
        let e = if self.inp.terminus { StationEnd::A } else { call.ends[0] };
        let in_dir = if e == StationEnd::A { StationDir::AToB } else { StationDir::BToA };
        let bay_here = self.bays(e);
        if !bay_here.is_empty() {
            let li = if goods { self.nearest_goods(&bay_here) } else { self.pick(&bay_here) } as usize;
            self.assign_path(call.service_id, in_dir, StationServicePathRole::In, li, Some(e), false);
            self.assign_path(call.service_id, other(in_dir), StationServicePathRole::Out, li, Some(e), false);
            self.load[li] += weight;
            return;
        }
        // No bay: it stands at its arriving direction's track to the far platform end and leaves back along it.
        let mut cands = self.of_dir(in_dir, &[StationTrackRole::Platform, StationTrackRole::Running]);
        cands.extend(self.of_dir(in_dir, &[StationTrackRole::Through]));
        let li = if goods { self.nearest_goods(&cands) } else { self.pick(&cands) };
        if li < 0 {
            return;
        }
        self.assign_path(call.service_id, in_dir, StationServicePathRole::In, li as usize, Some(e), true);
        self.assign_path(call.service_id, other(in_dir), StationServicePathRole::Out, li as usize, Some(e), true);
        self.load[li as usize] += weight;
    }

    /// A call running through: a track each way, by what it is and whether it stops.
    fn assign_through_call(&mut self, call: &StationCall, goods: bool, weight: f64) {
        for dir in [StationDir::AToB, StationDir::BToA] {
            let platform = self.of_dir(dir, &[StationTrackRole::Platform, StationTrackRole::Running]);
            let through = self.of_dir(dir, &[StationTrackRole::Through]);
            let li = if goods && call.stops {
                let mut c = platform.clone();
                c.extend_from_slice(&through);
                self.nearest_goods(&c)
            } else if !call.stops && !through.is_empty() {
                self.pick(&through)
            } else {
                self.pick(if !platform.is_empty() { &platform } else { &through })
            };
            if li < 0 {
                continue;
            }
            self.assign_path(call.service_id, dir, StationServicePathRole::Through, li as usize, None, false);
            self.load[li as usize] += weight;
        }
    }
}
