//! Port of packages/generator/src/city/station-layout/add-id.ts.

use super::assign_station_services_args::AssignStationServices;
use super::cut_path::{cut_path, TrainState, TurnAllowed};
use super::route_train::{route_train, RoutePiece, TrainStart};
use super::station_layout::{
    StationDir, StationServicePath, StationServicePathEndBands, StationServicePathRole, StationTrackRole, StationTrackService,
};
use crate::core::{goods_train_length_for, trip_train_length_for};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

fn track_len(pts: &[Pt]) -> f64 {
    let mut len = 0.0;
    for i in 1..pts.len() {
        len += crate::math::len2(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    len
}

impl<'t> AssignStationServices<'t> {
    /// `toLocal(q)`: s of a world point along the axis.
    fn to_local_fn(&self) -> impl Fn(Pt) -> f64 {
        let o = (self.inp.to_world)(0.0, 0.0);
        let ux = (self.inp.to_world)(1.0, 0.0);
        let ax: Pt = [ux[0] - o[0], ux[1] - o[1]];
        move |q: Pt| (q[0] - o[0]) * ax[0] + (q[1] - o[1]) * ax[1]
    }

    /// `canTurnFor(trainM)(ti, atFarEnd, at, arrivedAlong)`: where a train `trainM` metres long may reverse.
    fn can_turn(&self, to_local: &dyn Fn(Pt) -> f64, train_m: f64, ti: usize, at_far_end: bool, at: Pt, arrived_along: bool) -> TurnAllowed {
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
            let s_at = to_local(at);
            let zb = if self.inp.terminus { self.inp.zone_m.a } else { self.inp.zone_m.b };
            let between = arrived_along && s_at >= -self.inp.zone_m.a - 1e-6 && s_at <= zb + 1e-6 && self.inp.zone_m.a + zb >= train_m;
            return TurnAllowed { shunt: true, run_round: between };
        }
        none
    }

    /// `routeTrain(tracks, starts, goal, canTurnFor(trainM))`.
    fn route(
        &self,
        to_local: &dyn Fn(Pt) -> f64,
        train_m: f64,
        starts: &[TrainStart],
        goal: &dyn Fn(&TrainState) -> bool,
    ) -> Option<Vec<RoutePiece>> {
        let ct = |ti: usize, f: bool, at: Pt, al: bool| self.can_turn(to_local, train_m, ti, f, at, al);
        route_train(self.inp.tracks, starts, goal, &ct)
    }

    /// `push(serviceId, piece)`.
    fn push_piece(&mut self, to_local: &dyn Fn(Pt) -> f64, service_id: u32, track: usize, pts: Vec<Pt>, engine_ahead: bool) {
        if pts.len() < 2 {
            return;
        }
        let dir = if to_local(pts[pts.len() - 1]) >= to_local(pts[0]) { StationDir::AToB } else { StationDir::BToA };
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

    fn push_route(&mut self, to_local: &dyn Fn(Pt) -> f64, service_id: u32, r: Option<Vec<RoutePiece>>) {
        for piece in r.unwrap_or_default() {
            self.push_piece(to_local, service_id, piece.track, piece.pts, piece.engine_ahead);
        }
    }

    /// A start in a siding at its buffers, heading out of it (its last 12 m, travelled away from the buffers).
    fn from_buffers(&self, ti: usize) -> TrainStart {
        let sp = &self.inp.tracks[ti].pts;
        let e1 = sp[sp.len() - 1];
        let e0 = sp[sp.len() - 2];
        let slh = crate::math::len2(e1[0] - e0[0], e1[1] - e0[1]);
        let sl = if crate::truthy(slh) { slh } else { 1.0 };
        let back: Pt = [e1[0] + ((e0[0] - e1[0]) * f64::min(12.0, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * f64::min(12.0, sl)) / sl];
        TrainStart { track: ti, pts: vec![e1, back], engine_ahead: None, at_start: true }
    }

    /// `leaveOwn(serviceId, goal, startOut, trailing)`: routes a train off its own lines to the goods and back.
    fn leave_own(
        &mut self,
        to_local: &dyn Fn(Pt) -> f64,
        train_m: f64,
        service_id: u32,
        goal: &dyn Fn(&TrainState) -> bool,
        start_out: &TrainStart,
        trailing: Option<StationDir>,
    ) -> bool {
        // `own`: (uid, path snapshot).
        let own: Vec<(usize, StationServicePath)> = self
            .paths
            .iter()
            .zip(self.path_uids.iter())
            .filter(|(p, _)| p.service_id == service_id && p.role != StationServicePathRole::Branch)
            .map(|(p, &u)| (u, p.clone()))
            .collect();
        let is_in = |p: &StationServicePath| p.role == StationServicePathRole::In || p.role == StationServicePathRole::Through;
        let is_out = |p: &StationServicePath| p.role == StationServicePathRole::Out || p.role == StationServicePathRole::Through;
        let mut ins: Vec<&(usize, StationServicePath)> = own.iter().filter(|(_, p)| is_in(p)).collect();
        let mut outs: Vec<&(usize, StationServicePath)> = own.iter().filter(|(_, p)| is_out(p)).collect();
        // G rule 12: a train running through both ways works the exchange only the way its lead trails.
        if let Some(tr) = trailing {
            if ins.iter().any(|(_, p)| p.dir == tr) {
                ins.retain(|(_, p)| p.dir == tr);
                outs.retain(|(_, p)| p.role == StationServicePathRole::Out || p.dir == tr);
            }
        }
        let mut route_in: Vec<(usize, Vec<RoutePiece>)> = Vec::new();
        let mut route_out: Vec<(usize, Vec<RoutePiece>)> = Vec::new();
        for (uid, in_p) in &ins {
            let r = self.route(
                to_local,
                train_m,
                &[TrainStart { track: in_p.track, pts: in_p.pts.clone(), engine_ahead: None, at_start: false }],
                goal,
            );
            if let Some(r) = r {
                if !r.is_empty() {
                    route_in.push((*uid, r));
                }
            }
        }
        for (uid, out_p) in &outs {
            // Away engine first.
            let g = |st: &TrainState| st.track == out_p.track && (st.on_path)(&out_p.pts) && st.engine_ahead;
            let r = self.route(to_local, train_m, std::slice::from_ref(start_out), &g);
            if let Some(r) = r {
                if !r.is_empty() {
                    route_out.push((*uid, r));
                }
            }
        }
        let role_of = |uid: usize| -> StationServicePathRole { own.iter().find(|(u, _)| *u == uid).unwrap().1.role };
        let has_in = |uid: usize| route_in.iter().any(|(u, _)| *u == uid);
        let has_out = |uid: usize| route_out.iter().any(|(u, _)| *u == uid);
        // A train goes in only where it can also come out.
        let any_in = route_in.iter().any(|(u, _)| role_of(*u) != StationServicePathRole::Through || has_out(*u));
        let any_out = route_out.iter().any(|(u, _)| role_of(*u) != StationServicePathRole::Through || has_in(*u));
        let usable = |uid: usize| -> bool {
            match role_of(uid) {
                StationServicePathRole::Through => has_in(uid) && has_out(uid),
                StationServicePathRole::In => has_in(uid) && any_out,
                _ => has_out(uid) && any_in,
            }
        };
        let mut keep_to: FxHashMap<usize, Pt> = FxHashMap::default();
        let mut keep_from: FxHashMap<usize, Pt> = FxHashMap::default();
        let usable_in: Vec<bool> = route_in.iter().map(|(u, _)| usable(*u)).collect();
        let usable_out: Vec<bool> = route_out.iter().map(|(u, _)| usable(*u)).collect();
        for ((uid, r), ok) in route_in.into_iter().zip(usable_in) {
            if !ok {
                continue;
            }
            let first = r[0].pts[0];
            for piece in r {
                self.push_piece(to_local, service_id, piece.track, piece.pts, piece.engine_ahead);
            }
            keep_to.insert(uid, first);
        }
        for ((uid, r), ok) in route_out.into_iter().zip(usable_out) {
            if !ok {
                continue;
            }
            let last = r[r.len() - 1].pts[r[r.len() - 1].pts.len() - 1];
            for piece in r {
                self.push_piece(to_local, service_id, piece.track, piece.pts, piece.engine_ahead);
            }
            keep_from.insert(uid, last);
        }
        for (uid, p) in &own {
            let to = keep_to.get(uid).copied();
            let from = keep_from.get(uid).copied();
            if to.is_none() && from.is_none() {
                continue;
            }
            let idx = self.path_uids.iter().position(|u| u == uid).unwrap();
            self.paths.remove(idx);
            self.path_uids.remove(idx);
            // A through train's line is cut into the part it comes in on and the part it leaves by.
            if let Some(t) = to {
                self.push_path(cut_path(p, None, Some(t)));
            }
            if let Some(f) = from {
                self.push_path(cut_path(p, Some(f), None));
            }
        }
        !keep_to.is_empty() && !keep_from.is_empty()
    }

    /// `workDepot(serviceId)`: the depot's working, from the branch's station end.
    fn work_depot(
        &mut self,
        to_local: &dyn Fn(Pt) -> f64,
        train_m: f64,
        service_id: u32,
        branch_track: usize,
        bank_sidings: &[usize],
        depot_sidings: &[usize],
    ) {
        let branch_pts: Vec<Pt> = self.inp.tracks[branch_track].pts.clone();
        let branch_len = branch_pts.len();
        self.push_piece(to_local, service_id, branch_track, branch_pts.clone(), true);
        let to_bank = self.route(
            to_local,
            train_m,
            &[TrainStart {
                track: branch_track,
                pts: vec![branch_pts[branch_len - 2], branch_pts[branch_len - 1]],
                engine_ahead: None,
                at_start: false,
            }],
            &|st: &TrainState| bank_sidings.contains(&st.track) && st.at_far_end && !st.engine_ahead,
        );
        let bank_road: i64 = match to_bank.as_ref() {
            Some(r) if !r.is_empty() => r[r.len() - 1].track as i64,
            _ => -1,
        };
        self.push_route(to_local, service_id, to_bank);
        // Leaving engine first: the train is made up in the longest siding and leaves by its far end over the depot's loop.
        let loop_track = self.inp.freight_tracks.iter().copied().find(|&ti| self.inp.tracks.get(ti).is_some_and(|t| t.role == StationTrackRole::RunRound));
        let loop_toe: Option<Pt> = loop_track.and_then(|lt| self.inp.tracks[lt].pts.first().copied());
        let dist_to_polyline = |q: Pt, pts: &[Pt]| -> f64 {
            let mut m = f64::INFINITY;
            let mut i = 0;
            while i + 1 < pts.len() {
                let [ax, ay] = pts[i];
                let [bx, by] = pts[i + 1];
                let dx = bx - ax;
                let dy = by - ay;
                let l2 = dx * dx + dy * dy;
                let t = if l2 > 0.0 { f64::max(0.0, f64::min(1.0, ((q[0] - ax) * dx + (q[1] - ay) * dy) / l2)) } else { 0.0 };
                m = f64::min(m, crate::math::len2(ax + dx * t - q[0], ay + dy * t - q[1]));
                i += 1;
            }
            m
        };
        let on_loop = match loop_toe {
            Some(lt) => depot_sidings.iter().copied().find(|&ti| dist_to_polyline(lt, &self.inp.tracks[ti].pts) <= 0.5),
            None => None,
        };
        let longest: i64 = match on_loop {
            Some(x) => x as i64,
            None => {
                let mut a: i64 = -1;
                for &b in depot_sidings {
                    if a < 0
                        || (self.inp.tracks[b].pts.len() > 1
                            && track_len(&self.inp.tracks[b].pts) > track_len(&self.inp.tracks[a as usize].pts))
                    {
                        a = b as i64;
                    }
                }
                a
            }
        };
        if longest < 0 {
            return;
        }
        let longest = longest as usize;
        // Out of the loading road engine first and set back into the longest siding.
        let mut stood: Option<Pt> = None;
        if bank_road >= 0 && bank_road as usize != longest {
            let lp = &self.inp.tracks[longest].pts;
            let past: Vec<Pt> = match loop_toe {
                Some(lt) => vec![lt, lp[lp.len() - 1]],
                None => vec![lp[lp.len() - 2], lp[lp.len() - 1]],
            };
            let start = self.from_buffers(bank_road as usize);
            let to_longest = self.route(
                to_local,
                train_m,
                &[start],
                &|st: &TrainState| st.track == longest && st.heading > 0.0 && !st.engine_ahead && (st.on_path)(&past),
            );
            if let Some(last) = to_longest.as_ref().and_then(|r| r.last()) {
                if last.track == longest {
                    stood = Some(last.pts[last.pts.len() - 1]);
                }
            }
            self.push_route(to_local, service_id, to_longest);
        }
        // From its buffer end (the last 12 m of it, past the loop's points), heading for the buffers.
        let sp = &self.inp.tracks[longest].pts;
        let e1 = sp[sp.len() - 1];
        let e0 = sp[sp.len() - 2];
        let slh = crate::math::len2(e1[0] - e0[0], e1[1] - e0[1]);
        let sl = if crate::truthy(slh) { slh } else { 1.0 };
        let back: Pt = [e1[0] + ((e0[0] - e1[0]) * f64::min(12.0, sl)) / sl, e1[1] + ((e0[1] - e1[1]) * f64::min(12.0, sl)) / sl];
        // From where it was set back to, where it was (its line runs on from there).
        let from = match stood {
            Some(s) => TrainStart { track: longest, pts: vec![s, e1], engine_ahead: None, at_start: true },
            None => TrainStart { track: longest, pts: vec![back, e1], engine_ahead: None, at_start: false },
        };
        let never = |_: usize, _: bool, _: Pt, _: bool| TurnAllowed { shunt: false, run_round: false };
        let away = route_train(
            self.inp.tracks,
            &[from],
            &|st: &TrainState| st.track == branch_track && st.heading < 0.0 && st.engine_ahead,
            &never,
        );
        self.push_route(to_local, service_id, away);
    }

    /// Part of `assignStationServices`: `onTrackIds`, `onRunIds`, `addId`.
    pub fn add_id(&mut self) {
        if let (Some(branch_track), false) = (self.branch_track, self.goods_calling.is_empty()) {
            let to_local_c = self.to_local_fn();
            let to_local: &dyn Fn(Pt) -> f64 = &to_local_c;
            let goods_train_m = goods_train_length_for(self.inp.params);
            let trip_m = trip_train_length_for(self.inp.params);
            let mut train_m = goods_train_m;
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
            let branch_start = {
                let bp = &self.inp.tracks[branch_track].pts;
                TrainStart { track: branch_track, pts: vec![bp[1], bp[0]], engine_ahead: None, at_start: false }
            };
            let exchange = self.exchange.clone();
            if !exchange.is_empty() {
                let in_road = exchange[0];
                let out_road = exchange[std::cmp::min(1, exchange.len() - 1)];
                let goods_calling = self.goods_calling.clone();
                for service_id in goods_calling {
                    // Wagons first into the road (the engine pushing them in from its end).
                    let start_out = self.from_buffers(out_road);
                    let worked = self.leave_own(
                        to_local,
                        train_m,
                        service_id,
                        &|st: &TrainState| st.track == in_road && st.at_far_end && !st.engine_ahead,
                        &start_out,
                        self.inp.exchange_trailing,
                    );
                    if worked && out_road != in_road {
                        let start = self.from_buffers(in_road);
                        let shunt = self.route(
                            to_local,
                            train_m,
                            &[start],
                            &|st: &TrainState| st.track == out_road && st.at_far_end && !st.engine_ahead,
                        );
                        self.push_route(to_local, service_id, shunt);
                    }
                }
                if let Some(trip) = self.inp.trip_service_id {
                    train_m = trip_m;
                    let start = self.from_buffers(in_road);
                    let out = self.route(
                        to_local,
                        train_m,
                        &[start],
                        &|st: &TrainState| st.track == branch_track && st.heading > 0.0 && st.engine_ahead,
                    );
                    self.push_route(to_local, trip, out);
                    self.work_depot(to_local, train_m, trip, branch_track, &bank_sidings, &depot_sidings);
                    let home = self.route(
                        to_local,
                        train_m,
                        std::slice::from_ref(&branch_start),
                        &|st: &TrainState| st.track == out_road && st.at_far_end && !st.engine_ahead,
                    );
                    self.push_route(to_local, trip, home);
                }
            } else {
                let goods_calling = self.goods_calling.clone();
                for service_id in goods_calling {
                    if self.leave_own(
                        to_local,
                        train_m,
                        service_id,
                        &|st: &TrainState| st.track == branch_track && st.heading > 0.0 && st.engine_ahead,
                        &branch_start,
                        None,
                    ) {
                        self.work_depot(to_local, train_m, service_id, branch_track, &bank_sidings, &depot_sidings);
                    }
                }
            }
        }
        // Bands (rule 5: a service is one line on a track): each track's services side by side by id;
        // at each throat end, each running line's by id.
        let mut on_track_ids: FxHashMap<usize, Vec<u32>> = FxHashMap::default();
        let mut on_run_ids: FxHashMap<(super::station_layout::StationEnd, StationDir), Vec<u32>> = FxHashMap::default();
        fn add_id<K: std::hash::Hash + Eq>(m: &mut FxHashMap<K, Vec<u32>>, k: K, id: u32) {
            let l = m.entry(k).or_default();
            if !l.contains(&id) {
                l.push(id);
            }
        }
        for p in &self.paths {
            add_id(&mut on_track_ids, p.track, p.service_id);
            if let Some(f) = p.from {
                add_id(&mut on_run_ids, (f, p.dir), p.service_id);
            }
            if let Some(t) = p.to {
                add_id(&mut on_run_ids, (t, p.dir), p.service_id);
            }
        }
        for l in on_track_ids.values_mut().chain(on_run_ids.values_mut()) {
            l.sort_by(|&x, &y| crate::ord(x as f64 - y as f64));
        }
        for p in self.paths.iter_mut() {
            let own = &on_track_ids[&p.track];
            let n_t = own.len() as f64;
            // A track's bands lie in one order across it whichever way a train runs on it.
            let k_fixed = own.iter().position(|&x| x == p.service_id).map_or(-1.0, |i| i as f64);
            let k_t = if p.dir == StationDir::AToB { k_fixed } else { n_t - 1.0 - k_fixed };
            let run_at = |e: Option<super::station_layout::StationEnd>| -> [f64; 2] {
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
    }
}
