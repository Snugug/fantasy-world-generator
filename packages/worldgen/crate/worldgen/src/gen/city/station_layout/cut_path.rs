//! Cut path (`TrainState`, `TurnAllowed`, `cut_path`) for station layout.

use super::station_layout::{StationServicePath, StationServicePathRole};
use crate::gen::city::geom_helpers::Pt;


/// The running distance along a path's points.
fn path_cum(p: &StationServicePath) -> Vec<f64> {
    let mut cum: Vec<f64> = Vec::with_capacity(p.pts.len());
    cum.push(0.0);
    for i in 1..p.pts.len() {
        cum.push(cum[i - 1] + crate::math::len2(p.pts[i][0] - p.pts[i - 1][0], p.pts[i][1] - p.pts[i - 1][1]));
    }
    cum
}

/// The position along a path of its point nearest `q`.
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
        let t = if l2 > 0.0 { f64::max(0.0, f64::min(1.0, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2)) } else { 0.0 };
        let d = crate::math::len2(a[0] + dx * t - q[0], a[1] + dy * t - q[1]);
        if d < best_d {
            best_pos = cum[i] + t * l2.sqrt();
            best_d = d;
        }
        i += 1;
    }
    best_pos
}

/// A path's point at a position along it, with its end weight there.
fn point_and_weight_at(p: &StationServicePath, cum: &[f64], pos: f64) -> (Pt, f64) {
    let mut i = 0;
    while i + 2 < cum.len() && cum[i + 1] < pos {
        i += 1;
    }
    let seg = cum[i + 1] - cum[i];
    let t = if seg > 0.0 { f64::max(0.0, f64::min(1.0, (pos - cum[i]) / seg)) } else { 0.0 };
    let a = p.pts[i];
    let b = p.pts[i + 1];
    ([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], p.end_weights[i] + (p.end_weights[i + 1] - p.end_weights[i]) * t)
}

/// The cut's points and weights: from position `lo` to `hi`, joined to `from` / `to` where the path passes them by.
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

/// Part of a service's path: from the point of it nearest `from` (or its start) to the point nearest
/// `to` (or its end), its per-point weights carried with it; a cut end is inside the station (no throat end).
pub fn cut_path(p: &StationServicePath, from: Option<Pt>, to: Option<Pt>) -> StationServicePath {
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

/// A train's state on a station track for `routeTrain`.
pub struct TrainState<'r> {
    pub track: usize,
    /// +1 running the way the track's points run, −1 against.
    pub heading: f64,
    /// Whether the train is within the span of `pts` (a path drawn on this track).
    pub on_path: &'r dyn Fn(&[Pt]) -> bool,
    /// Whether the train has reached the end of its track it is heading for, with no track beyond (buffers).
    pub at_far_end: bool,
    /// Whether its engine is at the end it is heading for (leading), not pushing from the rear.
    pub engine_ahead: bool,
}

/// How a train may reverse at a place.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TurnAllowed {
    pub shunt: bool,
    pub run_round: bool,
}
