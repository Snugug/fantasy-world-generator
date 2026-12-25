//! Service assignment entry point, working state, and main-line call assignment.

use super::service_track_assignment::other;
use super::layout_types::{
    StationDir, StationEnd, StationServicePath, StationServicePathRole, StationTrack, StationTrackRole, AB,
};
use crate::core::{RailEraParams, RailServiceKind, StationCall};
use crate::gen::city::geom_helpers::Pt;
use rustc_hash::FxHashSet;

/// Assigns each train service to station tracks per direction of travel and builds its drawing paths.
///
/// Any facing crossovers needed to reach assigned tracks and the per-track service lists are written
/// directly into `inp.tracks`.
pub(super) fn assign_station_services(inp: AssignInput) -> Vec<StationServicePath> {
    let mut st = ServiceAssignmentState::assign_main_calls(inp);
    st.route_goods_and_assign_bands();
    st.paths
}

/// Working state for one `assign_station_services` pass.
pub(super) struct ServiceAssignmentState<'t> {
    pub inp: AssignInput<'t>,
    pub d: f64,
    /// Station turnout number (`N`).
    pub n_turn: f64,
    /// Weighted daily train load per lane index.
    pub load: Vec<f64>,
    pub branch_track: Option<usize>,
    pub g_side: f64,
    pub facing_laid: Vec<StationEnd>,
    pub paths: Vec<StationServicePath>,
    /// Stable unique id per entry in `paths` so goods working can match and split paths by identity.
    pub path_uids: Vec<usize>,
    pub next_uid: usize,
    /// Tracks already annotated with `(lane_index, dir, service_id)`.
    pub on_track: FxHashSet<(usize, StationDir, u32)>,
    pub goods_calling: Vec<u32>,
    pub exchange: Vec<usize>,
}

/// A main-line lane of the layout as service assignment reads it (station coordinates).
#[derive(Clone, Debug)]
pub(super) struct AssignLane {
    pub y: f64,
    pub role: StationTrackRole,
    pub conn_a: bool,
    pub conn_b: bool,
    /// Index into the layout's tracks (`-1`: none).
    pub track: i64,
    /// The lane's polyline, a side to b side.
    pub pts: Vec<[f64; 2]>,
    /// The running line it leaves at each end (its own y where it continues one straight).
    pub run_y: AB<f64>,
}

/// Inputs required to assign train services onto a laid-out station.
pub(super) struct AssignInput<'t> {
    pub calls: &'t [StationCall],
    pub params: &'t RailEraParams,
    pub terminus: bool,
    pub lanes: Vec<AssignLane>,
    pub tracks: &'t mut Vec<StationTrack>,
    pub freight_tracks: Vec<usize>,
    /// Tracks served by the goods depot's loading bank and cattle dock.
    pub goods_platform_tracks: Option<Vec<usize>>,
    pub double_at: AB<bool>,
    pub track_spacing_m: f64,
    pub turnout_n: f64,
    pub throat_ends_m: AB<f64>,
    /// `|s|` of each end's platform zone edge.
    pub zone_m: AB<f64>,
    /// `|s|` of the inner end of each throat's crossover.
    pub crossover_m: AB<f64>,
    pub platform_ends_m: AB<f64>,
    pub platform_half_m: f64,
    /// Side (sign of y) of the goods yard (or a depot station's exchange yard) beside the platforms, if any.
    pub goods_side: Option<f64>,
    /// A depot station's exchange sidings.
    pub exchange_sidings: Option<Vec<usize>>,
    /// The service id its trip train is drawn under (`trip_service_id_for`).
    pub trip_service_id: Option<u32>,
    /// The way of travel along the axis for which the exchange lead trails.
    pub exchange_trailing: Option<StationDir>,
    /// Side of the station building (the town side where it has none).
    pub building_side: f64,
    pub to_world: &'t dyn Fn(f64, f64) -> Pt,
}

/// A call's service, kind, whether it stops, and its ends (A first).
type CallKey = (u32, RailServiceKind, bool, Vec<StationEnd>);

/// Side (sign of y) goods are worked on: the yard's, else the side the goods branch leaves by, else the building's.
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

/// Merges calls of the same service that use the station alike (one track, combined trains/day), busiest first.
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

impl<'t> ServiceAssignmentState<'t> {
    /// Initializes assignment state and places all main-line passenger and goods calls onto station lanes.
    fn assign_main_calls(inp: AssignInput<'t>) -> Self {
        let d = inp.track_spacing_m;
        let n_turn = inp.turnout_n;
        let branch_track =
            inp.freight_tracks.iter().copied().find(|&t| inp.tracks.get(t).is_some_and(|tr| tr.role == StationTrackRole::GoodsBranch));
        let g_side = goods_working_side(&inp, branch_track);
        let n_lanes = inp.lanes.len();
        let mut st = ServiceAssignmentState {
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
        // Goods at a station whose goods go to a depot are routed in `service_bands_and_goods.rs`.
        st.exchange = st.inp.exchange_sidings.clone().unwrap_or_default();
        st
    }

    /// Assigns one call to its track (or two, one per direction) and appends its path(s).
    fn assign_call(&mut self, call: &StationCall, goods_path_weight: f64) {
        if call.trains_per_day <= 0.0 || call.trains_per_day.is_nan() || call.ends.is_empty() {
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

    /// Assigns a through-running call to one track per direction based on kind and stopping pattern.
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
