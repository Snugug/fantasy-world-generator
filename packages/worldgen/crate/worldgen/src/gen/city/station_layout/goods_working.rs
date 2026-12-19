//! How goods trains work the station's goods lines in `addId` (port of
//! packages/generator/src/city/station-layout/add-id.ts): off their own lines to the goods and back,
//! (the depot's working from the branch's station end is in `depot_working.rs`).

use super::assign_station_services_args::AssignStationServices;
use super::cut_path::{cut_path, TrainState};
use super::route_train::{RoutePiece, TrainStart};
use super::station_layout::{StationDir, StationServicePath, StationServicePathRole};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

/// One of a service's own paths: (uid, path snapshot).
type OwnPath = (usize, StationServicePath);
/// The way found for one of a service's own paths, by the path's uid.
type FoundRoute = (usize, Vec<RoutePiece>);

/// Which of the ways in and out may be used: a train goes in only where it can also come out.
fn usable_routes(own: &[OwnPath], route_in: &[FoundRoute], route_out: &[FoundRoute]) -> (Vec<bool>, Vec<bool>) {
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
    let usable_in: Vec<bool> = route_in.iter().map(|(u, _)| usable(*u)).collect();
    let usable_out: Vec<bool> = route_out.iter().map(|(u, _)| usable(*u)).collect();
    (usable_in, usable_out)
}

impl<'t> AssignStationServices<'t> {
    /// The service's own paths through the station (not its goods working), each with its uid.
    fn own_paths(&self, service_id: u32) -> Vec<OwnPath> {
        self
            .paths
            .iter()
            .zip(self.path_uids.iter())
            .filter(|(p, _)| p.service_id == service_id && p.role != StationServicePathRole::Branch)
            .map(|(p, &u)| (u, p.clone()))
            .collect()
    }

    /// The ways off each path in to the goods.
    fn routes_in(&self, to_local: &dyn Fn(Pt) -> f64, train_m: f64, ins: &[&OwnPath], goal: &dyn Fn(&TrainState) -> bool) -> Vec<FoundRoute> {
        let mut route_in: Vec<(usize, Vec<RoutePiece>)> = Vec::new();
        for (uid, in_p) in ins {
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
        route_in
    }

    /// The ways from the goods back onto each path out.
    fn routes_out(&self, to_local: &dyn Fn(Pt) -> f64, train_m: f64, outs: &[&OwnPath], start_out: &TrainStart) -> Vec<FoundRoute> {
        let mut route_out: Vec<(usize, Vec<RoutePiece>)> = Vec::new();
        for (uid, out_p) in outs {
            // Away engine first.
            let g = |st: &TrainState| st.track == out_p.track && (st.on_path)(&out_p.pts) && st.engine_ahead;
            let r = self.route(to_local, train_m, std::slice::from_ref(start_out), &g);
            if let Some(r) = r {
                if !r.is_empty() {
                    route_out.push((*uid, r));
                }
            }
        }
        route_out
    }

    /// Draws the usable ways in; where each leaves its own path, by the path's uid.
    fn push_routes_in(&mut self, to_local: &dyn Fn(Pt) -> f64, service_id: u32, route_in: Vec<FoundRoute>, usable_in: Vec<bool>) -> FxHashMap<usize, Pt> {
        let mut keep_to: FxHashMap<usize, Pt> = FxHashMap::default();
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
        keep_to
    }

    /// Draws the usable ways out; where each joins its own path, by the path's uid.
    fn push_routes_out(&mut self, to_local: &dyn Fn(Pt) -> f64, service_id: u32, route_out: Vec<FoundRoute>, usable_out: Vec<bool>) -> FxHashMap<usize, Pt> {
        let mut keep_from: FxHashMap<usize, Pt> = FxHashMap::default();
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
        keep_from
    }

    /// Cuts each own path worked from to the part the train comes in on and the part it leaves by.
    fn cut_own_paths(&mut self, own: &[OwnPath], keep_to: &FxHashMap<usize, Pt>, keep_from: &FxHashMap<usize, Pt>) {
        for (uid, p) in own {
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
    }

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
        let own = self.own_paths(service_id);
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
        let route_in = self.routes_in(to_local, train_m, &ins, goal);
        let route_out = self.routes_out(to_local, train_m, &outs, start_out);
        let (usable_in, usable_out) = usable_routes(&own, &route_in, &route_out);
        let keep_to = self.push_routes_in(to_local, service_id, route_in, usable_in);
        let keep_from = self.push_routes_out(to_local, service_id, route_out, usable_out);
        self.cut_own_paths(&own, &keep_to, &keep_from);
        !keep_to.is_empty() && !keep_from.is_empty()
    }

}
