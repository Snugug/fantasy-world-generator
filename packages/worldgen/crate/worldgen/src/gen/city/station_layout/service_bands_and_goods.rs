//! Goods/exchange/trip train working coordination and per-track service stripe band assignment.

use super::route_train::{route_train, RoutePiece, TrainStart, TrainState, TurnAllowed};
use super::service_assignment_state::ServiceAssignmentState;
use super::layout_types::{
    StationDir, StationEnd, StationServicePath, StationServicePathEndBands, StationServicePathRole, StationTrackRole,
    StationTrackService,
};
use crate::core::{goods_train_length_for, trip_train_length_for};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

/// Total Euclidean length of a world-coordinate track polyline.
pub(super) fn track_len(pts: &[Pt]) -> f64 {
    let mut len = 0.0;
    for i in 1..pts.len() {
        len += crate::math::len2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    len
}

/// Projects a world point onto the station axis.
#[derive(Clone, Copy)]
pub(super) struct AxisProj {
    o: Pt,
    ax: Pt,
}

impl AxisProj {
    #[inline]
    pub(super) fn s(self, q: Pt) -> f64 {
        (q[0] - self.o[0]) * self.ax[0] + (q[1] - self.o[1]) * self.ax[1]
    }
}

/// Shared parameters for routing goods workings at a depot station.
struct GoodsWorking {
    axis: AxisProj,
    branch_track: usize,
    /// Sidings at the loading bank (falls back to all depot sidings when none is marked).
    bank_sidings: Vec<usize>,
    depot_sidings: Vec<usize>,
    /// Start at the branch's station end, heading into the station.
    branch_start: TrainStart,
}

/// Records `id` under key `k` at most once while preserving insertion order.
/// The sorted service ids on each track.
type TrackBandIds = FxHashMap<usize, Vec<u32>>;
/// The sorted service ids on each throat-end running line.
type RunBandIds = FxHashMap<(StationEnd, StationDir), Vec<u32>>;

fn note_id<K: std::hash::Hash + Eq>(m: &mut FxHashMap<K, Vec<u32>>, k: K, id: u32) {
    let l = m.entry(k).or_default();
    if !l.contains(&id) {
        l.push(id);
    }
}

/// Sets a path's stripe bands: its slot among its track's services blended into its slot on each end's running line.
fn set_path_bands(
    p: &mut StationServicePath,
    on_track_ids: &TrackBandIds,
    on_run_ids: &RunBandIds,
) {
    let own = &on_track_ids[&p.track];
    let n_t = own.len() as f64;
    // A track's bands lie in one order across it whichever way a train runs on it.
    let k_fixed = own.iter().position(|&x| x == p.service_id).map_or(-1.0, |i| i as f64);
    let k_t = if p.dir == StationDir::AToB { k_fixed } else { n_t - 1.0 - k_fixed };
    let run_at = |e: Option<StationEnd>| -> [f64; 2] {
        match e.and_then(|e| on_run_ids.get(&(e, p.dir))) {
            Some(l) => [l.iter().position(|&x| x == p.service_id).map_or(-1.0, |i| i as f64), l.len() as f64],
            None => [k_t, n_t],
        }
    };
    let [k_f, n_f] = run_at(p.from);
    let [k_e, n_e] = run_at(p.to);
    p.track_band = [k_t, n_t];
    p.end_bands = StationServicePathEndBands {
        from: if p.from.is_some() { Some([k_f, n_f]) } else { None },
        to: if p.to.is_some() { Some([k_e, n_e]) } else { None },
    };
    p.bands = p
        .end_weights
        .iter()
        .map(|&q| {
            let w = q.abs();
            let (k1, n1) = if q < 0.0 { (k_f, n_f) } else { (k_e, n_e) };
            [k_t + (k1 - k_t) * w, n_t + (n1 - n_t) * w]
        })
        .collect();
}

impl<'t> ServiceAssignmentState<'t> {
    /// Builds a projection onto the station axis from `to_world`.
    pub(super) fn axis_proj(&self) -> AxisProj {
        let o = (self.inp.to_world)(0.0, 0.0);
        let ux = (self.inp.to_world)(1.0, 0.0);
        AxisProj { o, ax: [ux[0] - o[0], ux[1] - o[1]] }
    }

    /// Whether a train `train_m` metres long may shunt or run round at a track position.
    pub(super) fn can_turn(&self, axis: AxisProj, train_m: f64, ti: usize, at_far_end: bool, at: Pt, arrived_along: bool) -> TurnAllowed {
        let r = self.inp.tracks[ti].role;
        let none = TurnAllowed { shunt: false, run_round: false };
        // Drawn out onto a headshunt and set back from its far end.
        if r == StationTrackRole::Headshunt {
            return TurnAllowed { shunt: at_far_end, run_round: false };
        }
        if r == StationTrackRole::RunRound {
            return if self.inp.freight_tracks.contains(&ti) {
                none
            } else {
                TurnAllowed { shunt: true, run_round: arrived_along && at_far_end && track_len(&self.inp.tracks[ti].pts) >= train_m }
            };
        }
        if r == StationTrackRole::Bay {
            return TurnAllowed { shunt: true, run_round: true };
        }
        if r == StationTrackRole::Platform || r == StationTrackRole::Running || r == StationTrackRole::Through {
            let s_at = axis.s(at);
            let zb = if self.inp.terminus { self.inp.zone_m.a } else { self.inp.zone_m.b };
            let between = arrived_along && s_at >= -self.inp.zone_m.a - 1e-6 && s_at <= zb + 1e-6 && self.inp.zone_m.a + zb >= train_m;
            return TurnAllowed { shunt: true, run_round: between };
        }
        none
    }

    /// Routes a train over the station tracks using `axis` and `train_m`.
    pub(super) fn route(
        &self,
        axis: AxisProj,
        train_m: f64,
        starts: &[TrainStart],
        goal: impl Fn(&TrainState) -> bool,
    ) -> Option<Vec<RoutePiece>> {
        route_train(self.inp.tracks, starts, goal, |ti, f, at, al| self.can_turn(axis, train_m, ti, f, at, al))
    }

    /// Appends one routed piece to the station's service paths and annotates its track.
    pub(super) fn push_piece(&mut self, axis: AxisProj, service_id: u32, track: usize, pts: Vec<Pt>, engine_ahead: bool) {
        if pts.len() < 2 {
            return;
        }
        let dir = if axis.s(pts[pts.len() - 1]) >= axis.s(pts[0]) { StationDir::AToB } else { StationDir::BToA };
        let t = &mut self.inp.tracks[track];
        if !t.services.as_ref().is_some_and(|s| s.iter().any(|x| x.service_id == service_id)) {
            t.services.get_or_insert_with(Vec::new).push(StationTrackService { service_id, dir });
        }
        let end_weights = vec![0.0; pts.len()];
        self.push_path(StationServicePath {
            service_id,
            dir,
            role: StationServicePathRole::Branch,
            track,
            from: None,
            to: None,
            pts,
            end_weights,
            bands: Vec::new(),
            track_band: [0.0, 1.0],
            engine_leads: Some(engine_ahead),
            end_bands: StationServicePathEndBands { from: None, to: None },
        });
    }

    /// Appends every piece of an optional route to the station's service paths.
    pub(super) fn push_route(&mut self, axis: AxisProj, service_id: u32, r: Option<Vec<RoutePiece>>) {
        for piece in r.unwrap_or_default() {
            self.push_piece(axis, service_id, piece.track, piece.pts, piece.engine_ahead);
        }
    }

    /// A start in a siding at its buffers, heading out of it (its last 12 m travelled away from the buffers).
    pub(super) fn start_from_buffers(&self, ti: usize) -> TrainStart {
        let sp = &self.inp.tracks[ti].pts;
        let e1 = sp[sp.len() - 1];
        let e0 = sp[sp.len() - 2];
        let slh = crate::math::len2(e1[0] - e0[0], e1[1] - e0[1]);
        let sl = if slh > 0.0 { slh } else { 1.0 };
        let back: Pt = [e1[0] + ((e0[0] - e1[0]) * f64::min(12.0, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * f64::min(12.0, sl)) / sl];
        TrainStart { track: ti, pts: vec![e1, back], engine_ahead: None, at_start: true }
    }

    /// Returns `(bank_sidings, depot_sidings)` for goods working at a freight depot.
    fn goods_sidings(&self) -> (Vec<usize>, Vec<usize>) {
        let sidings_at_bank: Vec<usize> = self
            .inp
            .goods_platform_tracks
            .as_deref()
            .unwrap_or(&[])
            .iter()
            .copied()
            .filter(|&ti| self.inp.tracks.get(ti).is_some_and(|t| t.role == StationTrackRole::Siding))
            .collect();
        let depot_sidings: Vec<usize> = self
            .inp
            .freight_tracks
            .iter()
            .copied()
            .filter(|&ti| self.inp.tracks.get(ti).is_some_and(|t| t.role == StationTrackRole::Siding))
            .collect();
        let bank_sidings = if !sidings_at_bank.is_empty() { sidings_at_bank } else { depot_sidings.clone() };
        (bank_sidings, depot_sidings)
    }

    /// Routes goods trains over exchange sidings (where present) or directly onto the freight branch (plan rule 9c).
    fn work_goods(&mut self, branch_track: usize) {
        let axis = self.axis_proj();
        let goods_train_m = goods_train_length_for(self.inp.params);
        let trip_m = trip_train_length_for(self.inp.params);
        let (bank_sidings, depot_sidings) = self.goods_sidings();
        let branch_start = {
            let bp = &self.inp.tracks[branch_track].pts;
            TrainStart { track: branch_track, pts: vec![bp[1], bp[0]], engine_ahead: None, at_start: false }
        };
        let exchange = self.exchange.clone();
        let w = GoodsWorking { axis, branch_track, bank_sidings, depot_sidings, branch_start };
        if !exchange.is_empty() {
            self.work_exchange(&w, &exchange, goods_train_m, trip_m);
        } else {
            self.work_branch_calls(&w, goods_train_m);
        }
    }

    /// Each calling goods train sets its wagons into the exchange sidings; the trip train works them to the depot.
    fn work_exchange(&mut self, w: &GoodsWorking, exchange: &[usize], train_m: f64, trip_m: f64) {
        let axis = w.axis;
        let in_road = exchange[0];
        let out_road = exchange[std::cmp::min(1, exchange.len() - 1)];
        let goods_calling = self.goods_calling.clone();
        for service_id in goods_calling {
            // Wagons first into the road (the engine pushing them in from its end).
            let start_out = self.start_from_buffers(out_road);
            let worked = self.leave_own(
                axis,
                train_m,
                service_id,
                |st: &TrainState| st.track == in_road && st.at_far_end && !st.engine_ahead,
                &start_out,
                self.inp.exchange_trailing,
            );
            if worked && out_road != in_road {
                let start = self.start_from_buffers(in_road);
                let shunt = self.route(
                    axis,
                    train_m,
                    &[start],
                    |st: &TrainState| st.track == out_road && st.at_far_end && !st.engine_ahead,
                );
                self.push_route(axis, service_id, shunt);
            }
        }
        if let Some(trip) = self.inp.trip_service_id {
            self.work_trip(w, trip, trip_m, in_road, out_road);
        }
    }

    /// Routes the trip train from the exchange road onto the branch, through the depot, and back to the exchange road.
    fn work_trip(&mut self, w: &GoodsWorking, trip: u32, train_m: f64, in_road: usize, out_road: usize) {
        let (axis, branch_track) = (w.axis, w.branch_track);
        let start = self.start_from_buffers(in_road);
        let out = self.route(
            axis,
            train_m,
            &[start],
            |st: &TrainState| st.track == branch_track && st.heading > 0.0 && st.engine_ahead,
        );
        self.push_route(axis, trip, out);
        self.work_depot(axis, train_m, trip, branch_track, &w.bank_sidings, &w.depot_sidings);
        let home = self.route(
            axis,
            train_m,
            std::slice::from_ref(&w.branch_start),
            |st: &TrainState| st.track == out_road && st.at_far_end && !st.engine_ahead,
        );
        self.push_route(axis, trip, home);
    }

    /// Without exchange sidings, each calling goods train runs onto the branch itself and works the depot.
    fn work_branch_calls(&mut self, w: &GoodsWorking, train_m: f64) {
        let (axis, branch_track) = (w.axis, w.branch_track);
        let goods_calling = self.goods_calling.clone();
        for service_id in goods_calling {
            if self.leave_own(
                axis,
                train_m,
                service_id,
                |st: &TrainState| st.track == branch_track && st.heading > 0.0 && st.engine_ahead,
                &w.branch_start,
                None,
            ) {
                self.work_depot(axis, train_m, service_id, branch_track, &w.bank_sidings, &w.depot_sidings);
            }
        }
    }

    /// Collects sorted service ids per track and per throat-end running line for stripe band layout.
    fn band_ids(&self) -> (TrackBandIds, RunBandIds) {
        let mut on_track_ids = TrackBandIds::default();
        let mut on_run_ids = RunBandIds::default();
        for p in &self.paths {
            note_id(&mut on_track_ids, p.track, p.service_id);
            if let Some(f) = p.from {
                note_id(&mut on_run_ids, (f, p.dir), p.service_id);
            }
            if let Some(t) = p.to {
                note_id(&mut on_run_ids, (t, p.dir), p.service_id);
            }
        }
        for l in on_track_ids.values_mut().chain(on_run_ids.values_mut()) {
            l.sort_unstable();
        }
        (on_track_ids, on_run_ids)
    }

    /// Routes freight branch/depot workings (when present) and computes drawing stripe bands for every service path.
    pub(super) fn route_goods_and_assign_bands(&mut self) {
        if let (Some(branch_track), false) = (self.branch_track, self.goods_calling.is_empty()) {
            self.work_goods(branch_track);
        }
        // Bands: each track's services sit side by side ordered by id, blending into each throat end's running line.
        let (on_track_ids, on_run_ids) = self.band_ids();
        for p in self.paths.iter_mut() {
            set_path_bands(p, &on_track_ids, &on_run_ids);
        }
    }
}
