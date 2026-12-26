//! Goods working off a service's own running lines to the goods yard/branch and back,
//! plus service-path slicing at shunt departure and re-entry points.

use super::route_train::{RoutePiece, TrainStart, TrainState};
use super::service_assignment_state::ServiceAssignmentState;
use super::service_bands_and_goods::AxisProj;
use super::layout_types::{StationDir, StationServicePath, StationServicePathRole};
use crate::gen::city::geom_helpers::Pt;

use rustc_hash::FxHashMap;

/// One of a service's own paths: `(uid, path snapshot)`.
type OwnPath = (usize, StationServicePath);
/// The way found for one of a service's own paths, by the path's uid.
type FoundRoute = (usize, Vec<RoutePiece>);

/// Cumulative arc length along a service path's points.
fn path_cum(p: &StationServicePath) -> Vec<f64> {
    let mut cum: Vec<f64> = Vec::with_capacity(p.pts.len());
    cum.push(0.0);
    for i in 1..p.pts.len() {
        cum.push(cum[i - 1] + crate::math::len2(p.pts[i][0] - p.pts[i - 1][0], p.pts[i][1] - p.pts[i - 1][1]));
    }
    cum
}

/// Arc-length position along a path of its point nearest `q`.
fn pos_nearest(p: &StationServicePath, cum: &[f64], q: Pt) -> f64 {
    let mut best_pos = 0.0;
    let mut best_d = f64::INFINITY;
    let mut i = 0;
    while i + 1 < p.pts.len() {
        let a = p.pts[i];
        let b = p.pts[i + 1];
        let dx = b[0] - a[0];
        let dy = b[1] - a[1];
        let l2 = dx * dx + dy * dy;
        let t = if l2 > 0.0 { crate::math::clamp_nan_hi(((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2, 0.0, 1.0) } else { 0.0 };
        let d = crate::math::len2(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
        if d < best_d {
            best_pos = cum[i] + t * l2.sqrt();
            best_d = d;
        }
        i += 1;
    }
    best_pos
}

/// Interpolated point and throat blend weight at arc-length position `pos` along a path.
fn point_and_weight_at(p: &StationServicePath, cum: &[f64], pos: f64) -> (Pt, f64) {
    let mut i = 0;
    while i + 2 < cum.len() && cum[i + 1] < pos {
        i += 1;
    }
    let seg = cum[i + 1] - cum[i];
    let t = if seg > 0.0 { crate::math::clamp_nan_hi((pos - cum[i]) / seg, 0.0, 1.0) } else { 0.0 };
    let a = p.pts[i];
    let b = p.pts[i + 1];
    ([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], p.end_weights[i] + (p.end_weights[i + 1] - p.end_weights[i]) * t)
}

/// Slices a path's points and weights from `lo` to `hi`, stitching to `from`/`to` when slightly off-line.
fn cut_points(p: &StationServicePath, cum: &[f64], lo: f64, hi: f64, from: Option<Pt>, to: Option<Pt>) -> (Vec<Pt>, Vec<f64>) {
    let at = |pos: f64| -> (Pt, f64) { point_and_weight_at(p, cum, pos) };
    let mut pts: Vec<Pt> = Vec::new();
    let mut weights: Vec<f64> = Vec::new();
    let s0 = at(lo);
    if let Some(f) = from {
        if crate::math::len2(s0.0[0] - f[0], s0.0[1] - f[1]) > 0.05 {
            pts.push([f[0], f[1]]);
            weights.push(0.0);
        }
    }
    pts.push(s0.0);
    weights.push(if from.is_some() { 0.0 } else { s0.1 });
    for i in 0..p.pts.len() {
        if cum[i] > lo + 1e-6 && cum[i] < hi - 1e-6 {
            pts.push(p.pts[i]);
            weights.push(p.end_weights[i]);
        }
    }
    let s1 = at(hi);
    pts.push(s1.0);
    weights.push(if to.is_some() { 0.0 } else { s1.1 });
    if let Some(t) = to {
        if crate::math::len2(s1.0[0] - t[0], s1.0[1] - t[1]) > 0.05 {
            pts.push([t[0], t[1]]);
            weights.push(0.0);
        }
    }
    (pts, weights)
}

/// Slice of a service's path from the point nearest `from` (or its start) to the point nearest
/// `to` (or its end), preserving per-point throat weights; cut ends lie inside the station.
fn cut_path(p: &StationServicePath, from: Option<Pt>, to: Option<Pt>) -> StationServicePath {
    let cum = path_cum(p);
    let pos_of = |q: Pt| -> f64 { pos_nearest(p, &cum, q) };
    let total = cum[cum.len() - 1];
    let lo = match from {
        Some(f) => pos_of(f),
        None => 0.0,
    };
    let hi = match to {
        Some(t) => pos_of(t),
        None => total,
    };
    let (pts, weights) = cut_points(p, &cum, lo, hi, from, to);
    StationServicePath {
        service_id: p.service_id,
        dir: p.dir,
        role: if from.is_some() && to.is_none() {
            StationServicePathRole::Out
        } else if to.is_some() && from.is_none() {
            StationServicePathRole::In
        } else {
            p.role
        },
        track: p.track,
        from: if from.is_some() { None } else { p.from },
        to: if to.is_some() { None } else { p.to },
        pts,
        end_weights: weights,
        bands: Vec::new(),
        track_band: p.track_band,
        engine_leads: p.engine_leads,
        end_bands: p.end_bands,
    }
}

/// Determines which candidate routes in and out are paired: a train goes in only where it can also come out.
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

impl<'t> ServiceAssignmentState<'t> {
    /// Returns the service's own main-line paths (excluding goods-working branches), paired with their uids.
    fn own_paths(&self, service_id: u32) -> Vec<OwnPath> {
        self.paths
            .iter()
            .zip(self.path_uids.iter())
            .filter(|(p, _)| p.service_id == service_id && p.role != StationServicePathRole::Branch)
            .map(|(p, &u)| (u, p.clone()))
            .collect()
    }

    /// Finds routes off each arriving/through path into the goods goal.
    fn routes_in(&self, axis: AxisProj, train_m: f64, ins: &[&OwnPath], goal: impl Fn(&TrainState) -> bool) -> Vec<FoundRoute> {
        let mut route_in: Vec<(usize, Vec<RoutePiece>)> = Vec::new();
        for (uid, in_p) in ins {
            let r = self.route(
                axis,
                train_m,
                &[TrainStart { track: in_p.track, pts: in_p.pts.clone(), engine_ahead: None, at_start: false }],
                &goal,
            );
            if let Some(r) = r {
                if !r.is_empty() {
                    route_in.push((*uid, r));
                }
            }
        }
        route_in
    }

    /// Finds routes from the goods departure back onto each outgoing/through path.
    fn routes_out(&self, axis: AxisProj, train_m: f64, outs: &[&OwnPath], start_out: &TrainStart) -> Vec<FoundRoute> {
        let mut route_out: Vec<(usize, Vec<RoutePiece>)> = Vec::new();
        for (uid, out_p) in outs {
            // Away engine first.
            let g = |st: &TrainState| st.track == out_p.track && (st.on_path)(&out_p.pts) && st.engine_ahead;
            let r = self.route(axis, train_m, std::slice::from_ref(start_out), g);
            if let Some(r) = r {
                if !r.is_empty() {
                    route_out.push((*uid, r));
                }
            }
        }
        route_out
    }

    /// Emits usable inward goods routes and records where each leaves its main-line path.
    fn push_routes_in(&mut self, axis: AxisProj, service_id: u32, route_in: Vec<FoundRoute>, usable_in: Vec<bool>) -> FxHashMap<usize, Pt> {
        let mut keep_to: FxHashMap<usize, Pt> = FxHashMap::default();
        for ((uid, r), ok) in route_in.into_iter().zip(usable_in) {
            if !ok {
                continue;
            }
            let first = r[0].pts[0];
            for piece in r {
                self.push_piece(axis, service_id, piece.track, piece.pts, piece.engine_ahead);
            }
            keep_to.insert(uid, first);
        }
        keep_to
    }

    /// Emits usable outward goods routes and records where each rejoins its main-line path.
    fn push_routes_out(&mut self, axis: AxisProj, service_id: u32, route_out: Vec<FoundRoute>, usable_out: Vec<bool>) -> FxHashMap<usize, Pt> {
        let mut keep_from: FxHashMap<usize, Pt> = FxHashMap::default();
        for ((uid, r), ok) in route_out.into_iter().zip(usable_out) {
            if !ok {
                continue;
            }
            let last = r[r.len() - 1].pts[r[r.len() - 1].pts.len() - 1];
            for piece in r {
                self.push_piece(axis, service_id, piece.track, piece.pts, piece.engine_ahead);
            }
            keep_from.insert(uid, last);
        }
        keep_from
    }

    /// Replaces each worked main-line path with its trimmed arrival and departure segments.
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

    /// Routes a goods service off its own main-line paths to the goods goal and back again.
    pub(super) fn leave_own(
        &mut self,
        axis: AxisProj,
        train_m: f64,
        service_id: u32,
        goal: impl Fn(&TrainState) -> bool,
        start_out: &TrainStart,
        trailing: Option<StationDir>,
    ) -> bool {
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
        let route_in = self.routes_in(axis, train_m, &ins, goal);
        let route_out = self.routes_out(axis, train_m, &outs, start_out);
        let (usable_in, usable_out) = usable_routes(&own, &route_in, &route_out);
        let keep_to = self.push_routes_in(axis, service_id, route_in, usable_in);
        let keep_from = self.push_routes_out(axis, service_id, route_out, usable_out);
        self.cut_own_paths(&own, &keep_to, &keep_from);
        !keep_to.is_empty() && !keep_from.is_empty()
    }
}
