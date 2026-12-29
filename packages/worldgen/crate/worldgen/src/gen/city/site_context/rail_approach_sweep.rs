//! The first search for a railway approach curve: single Hermite curves over a sweep of handle
//! weights, then two-piece curves through one waypoint, then a detour round the plaza.

use super::rail_approach_curve::{eval_with_end_tangents, ApproachObstacles, CurveMetrics};
use super::rail_approach_grid::eval_hermite;
use super::rail_approach_helpers::ACCEPTABLE_RADIUS_M;
use super::rail_approach_reach::ways_round;
use crate::gen::city::geom_helpers::Pt;

/// The best curve found so far, by `CurveMetrics::cost`.
struct Best {
    pts: Vec<Pt>,
    m: CurveMetrics,
    cost: f64,
}

/// The two ends of an approach curve: positions and unit tangents.
#[derive(Clone, Copy)]
struct Leg {
    p0: Pt,
    t0: Pt,
    p1: Pt,
    t1: Pt,
}

impl Leg {
    /// Keeps `cand` in `best` when it costs less.
    fn offer(&self, cand: Vec<Pt>, obs: &ApproachObstacles, margin: f64, best: &mut Best) {
        let m = eval_with_end_tangents(&cand, self.t0, self.t1, obs, margin);
        let cost = m.cost();
        if cost < best.cost {
            *best = Best { pts: cand, m, cost };
        }
    }

    /// Two Hermite pieces joined at `wp` with tangent `tm`, both with handle weight `k`.
    fn via(&self, wp: Pt, tm: Pt, k: f64) -> Vec<Pt> {
        let mut cand = eval_hermite(self.p0, self.t0, wp, tm, k, k, 20.0);
        cand.extend_from_slice(&eval_hermite(wp, tm, self.p1, self.t1, k, k, 20.0)[1..]);
        cand
    }
}

/// The chord from `p0` to `p1`: its vector, length (at least 1 m), unit direction and left normal.
struct ChordFrame {
    d: Pt,
    len: f64,
    u: Pt,
    n: Pt,
}

fn chord_frame(p0: Pt, p1: Pt) -> ChordFrame {
    let d = [p1[0] - p0[0], p1[1] - p0[1]];
    let len = crate::math::len2(d[0], d[1]).max(1.0);
    let u = [d[0] / len, d[1] / len];
    ChordFrame { d, len, u, n: [-u[1], u[0]] }
}

/// Single Hermite curves over a sweep of handle weights. Returns true once the best is ideal.
fn handle_sweep(leg: &Leg, obs: &ApproachObstacles, margin: f64, best: &mut Best) -> bool {
    for &(k0, k1) in &[
        (1.00, 1.00), (1.12, 1.12), (1.25, 1.25), (0.86, 0.86),
        (0.85, 1.15), (1.15, 0.85), (0.72, 1.18), (1.18, 0.72),
        (0.62, 0.62), (1.36, 1.36), (1.55, 1.55),
        (0.55, 1.15), (1.15, 0.55), (0.45, 0.95), (0.95, 0.45),
    ] {
        leg.offer(eval_hermite(leg.p0, leg.t0, leg.p1, leg.t1, k0, k1, 20.0), obs, margin, best);
        if best.m.is_ideal() {
            return true;
        }
    }
    false
}

/// The tangent at a waypoint: the mean of the directions in and out, or the chord direction `u`.
fn waypoint_tangent(p0: Pt, wp: Pt, p1: Pt, u: Pt) -> Pt {
    let (a_dx, a_dy) = (wp[0] - p0[0], wp[1] - p0[1]);
    let (b_dx, b_dy) = (p1[0] - wp[0], p1[1] - wp[1]);
    let al = crate::math::len2(a_dx, a_dy).max(1e-6);
    let bl = crate::math::len2(b_dx, b_dy).max(1e-6);
    let (tx, ty) = (a_dx / al + b_dx / bl, a_dy / al + b_dy / bl);
    let tl = crate::math::len2(tx, ty);
    if tl > 1e-4 { [tx / tl, ty / tl] } else { u }
}

/// Two-piece curves through one waypoint, swept along and across the chord.
fn waypoint_sweep(leg: &Leg, c: &ChordFrame, obs: &ApproachObstacles, margin: f64, best: &mut Best) {
    let p0 = leg.p0;
    for &u in &[0.5_f64, 0.34, 0.68, 0.78, 0.86] {
        for &lat in &[0.06_f64, -0.06, 0.12, -0.12, 0.24, -0.24, 0.38, -0.38, 0.54, -0.54] {
            let wp = [p0[0] + c.d[0] * u + c.n[0] * c.len * lat, p0[1] + c.d[1] * u + c.n[1] * c.len * lat];
            if obs.point_blocked(wp[0], wp[1], margin) {
                continue;
            }
            for tm in [waypoint_tangent(p0, wp, leg.p1, c.u), c.u] {
                for &k in &[0.96_f64, 1.18, 1.38, 0.72] {
                    leg.offer(leg.via(wp, tm, k), obs, margin, best);
                }
            }
        }
    }
}

/// Curves that pass the plaza on either side, just outside it.
fn plaza_detour(leg: &Leg, c: &ChordFrame, obs: &ApproachObstacles, margin: f64, best: &mut Best) {
    for &sgn in &[1.0_f64, -1.0] {
        let off = obs.plaza_r + 48.0;
        let wp = [obs.center[0] + c.n[0] * sgn * off, obs.center[1] + c.n[1] * sgn * off];
        if obs.point_blocked(wp[0], wp[1], margin) {
            continue;
        }
        leg.offer(leg.via(wp, c.u, 1.0), obs, margin, best);
    }
}

/// Constant-radius Dubins candidates (turn + straight + turn) for wide-angle S-curves and
/// reverse-heading approaches that pinch single/1-waypoint cubic Hermites.
fn dubins_sweep(leg: &Leg, obs: &ApproachObstacles, margin: f64, best: &mut Best) {
    let h0 = f64::atan2(leg.t0[1], leg.t0[0]);
    let h1 = f64::atan2(leg.t1[1], leg.t1[0]);
    for &r in &[260.0_f64, 220.0, 185.0, 160.0, ACCEPTABLE_RADIUS_M] {
        for way in ways_round((leg.p0, h0), (leg.p1, h1), r).into_iter().flatten() {
            leg.offer(way.sample(leg.p0, leg.p1, 20.0), obs, margin, best);
        }
        if best.m.is_ideal() {
            return;
        }
    }
}

pub(super) fn search_hermite_and_waypoint(
    p0: Pt,
    t0: Pt,
    p1: Pt,
    t1: Pt,
    obs: &ApproachObstacles,
    margin: f64,
) -> (Vec<Pt>, CurveMetrics, f64) {
    let leg = Leg { p0, t0, p1, t1 };
    let pts = eval_hermite(p0, t0, p1, t1, 1.0, 1.0, 20.0);
    let m = eval_with_end_tangents(&pts, t0, t1, obs, margin);
    let mut best = Best { cost: m.cost(), pts, m };
    if !handle_sweep(&leg, obs, margin, &mut best) {
        let c = chord_frame(p0, p1);
        waypoint_sweep(&leg, &c, obs, margin, &mut best);
        if obs.check_plaza && !best.m.is_acceptable() {
            plaza_detour(&leg, &c, obs, margin, &mut best);
        }
        if !best.m.is_acceptable() {
            dubins_sweep(&leg, obs, margin, &mut best);
        }
    }
    (best.pts, best.m, best.cost)
}
