//! How goods trains work the station's goods lines in `addId` (port of
//! packages/generator/src/city/station-layout/add-id.ts): off their own lines to the goods and back,
//! and the depot's working from the branch's station end.

use super::add_id::track_len;
use super::assign_station_services_args::AssignStationServices;
use super::cut_path::{cut_path, TrainState, TurnAllowed};
use super::route_train::{route_train, RoutePiece, TrainStart};
use super::station_layout::{StationDir, StationServicePath, StationServicePathRole, StationTrackRole};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

impl<'t> AssignStationServices<'t> {
    /// `leaveOwn(serviceId, goal, startOut, trailing)`: routes a train off its own lines to the goods and back.
    pub(super) fn leave_own(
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
    pub(super) fn work_depot(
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
}
