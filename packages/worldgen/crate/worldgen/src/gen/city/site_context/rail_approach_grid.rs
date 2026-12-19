//! Local dry-grid A* fallback and string-pulled C1 Hermite fairing for complex coastal/estuary
//! railway approaches split out of `rail_approach_curve.rs`.

use super::rail_approach_curve::{eval_with_end_tangents, ApproachObstacles, CurveMetrics};
use super::rail_approach_helpers::resample_uniform;
use crate::gen::city::geom_helpers::Pt;

pub(crate) fn eval_hermite(p0: Pt, t0: Pt, p1: Pt, t1: Pt, k0: f64, k1: f64, step_m: f64) -> Vec<Pt> {
    let chord = crate::math::len2(p1[0] - p0[0], p1[1] - p0[1]).max(1.0);
    let m0 = [t0[0] * chord * k0, t0[1] * chord * k0];
    let m1 = [t1[0] * chord * k1, t1[1] * chord * k1];
    let steps = ((chord * 1.15 / step_m).ceil() as usize).clamp(6, 140);
    let mut out = Vec::with_capacity(steps + 1);
    for s in 0..=steps {
        let u = s as f64 / steps as f64;
        let u2 = u * u;
        let u3 = u2 * u;
        let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
        let h10 = u3 - 2.0 * u2 + u;
        let h01 = -2.0 * u3 + 3.0 * u2;
        let h11 = u3 - u2;
        out.push([
            h00 * p0[0] + h10 * m0[0] + h01 * p1[0] + h11 * m1[0],
            h00 * p0[1] + h10 * m0[1] + h01 * p1[1] + h11 * m1[1],
        ]);
    }
    out
}

pub(crate) fn signed_turn_rad(a: Pt, b: Pt, c: Pt) -> f64 {
    let v1x = b[0] - a[0];
    let v1y = b[1] - a[1];
    let v2x = c[0] - b[0];
    let v2y = c[1] - b[1];
    let l1 = crate::math::len2(v1x, v1y);
    let l2 = crate::math::len2(v2x, v2y);
    if l1 < 1e-6 || l2 < 1e-6 {
        return 0.0;
    }
    ((v1x * v2y - v1y * v2x) / (l1 * l2)).atan2(((v1x * v2x + v1y * v2y) / (l1 * l2)).clamp(-1.0, 1.0))
}

pub(crate) fn is_sharp_raw_neighborhood(pts: &[Pt], seg: usize) -> bool {
    let lo = seg.saturating_sub(1);
    let hi = (seg + 2).min(pts.len().saturating_sub(1));
    for k in lo..hi {
        if k > 0 && k + 1 < pts.len() && signed_turn_rad(pts[k - 1], pts[k], pts[k + 1]).abs().to_degrees() > 16.0 {
            return true;
        }
    }
    false
}

pub(crate) fn fair_curve_preserving_ends(pts: &mut [Pt], obs: &ApproachObstacles, margin_m: f64, iters: usize) {
    let n = pts.len();
    if n < 5 {
        return;
    }
    for _ in 0..iters {
        let prev = pts.to_vec();
        for i in 2..n - 2 {
            let cand = [
                0.25 * prev[i - 1][0] + 0.5 * prev[i][0] + 0.25 * prev[i + 1][0],
                0.25 * prev[i - 1][1] + 0.5 * prev[i][1] + 0.25 * prev[i + 1][1],
            ];
            let was_ok = !obs.point_blocked(prev[i][0], prev[i][1], margin_m);
            if !was_ok || (!obs.segment_blocked(pts[i - 1], cand, margin_m) && !obs.segment_blocked(cand, prev[i + 1], margin_m)) {
                pts[i] = cand;
            } else {
                // Tight corner (`R < ~140 m`) pinned against an inner obstacle: nudge outward into
                // open dry land so neighboring fairing passes widen the turning radius cleanly.
                let dx = cand[0] - prev[i][0];
                let dy = cand[1] - prev[i][1];
                if crate::math::len2(dx, dy) > 0.72 {
                    let out = [prev[i][0] - dx * 0.45, prev[i][1] - dy * 0.45];
                    if !obs.segment_blocked(pts[i - 1], out, margin_m) && !obs.segment_blocked(out, prev[i + 1], margin_m) {
                        pts[i] = out;
                    }
                }
            }
        }
    }
}

/// Uniformly resamples to `20 m` and runs staged dry-preserving elastic curvature fairing while
/// locking endpoint positions & tangents, keeping the lowest-cost snapshot across fairing stages.
pub(crate) fn polish_approach_curve(
    pts: Vec<Pt>,
    t0: Pt,
    t1: Pt,
    obs: &ApproachObstacles,
    margin: f64,
    iters: usize,
) -> (Vec<Pt>, CurveMetrics) {
    let orig_m = eval_with_end_tangents(&pts, t0, t1, obs, margin);
    if pts.len() < 2 {
        return (pts, orig_m);
    }
    let mut res = resample_uniform(&pts, 20.0);
    let n = res.len();
    if n < 6 {
        return (pts, orig_m);
    }
    let p0 = res[0];
    let p1 = res[n - 1];
    let d0 = crate::math::len2(res[1][0] - p0[0], res[1][1] - p0[1]);
    let d1 = crate::math::len2(p1[0] - res[n - 2][0], p1[1] - res[n - 2][1]);
    let a0 = [p0[0] + t0[0] * d0, p0[1] + t0[1] * d0];
    let a1 = [p1[0] - t1[0] * d1, p1[1] - t1[1] * d1];
    if !obs.segment_blocked(p0, a0, margin) && !obs.segment_blocked(a0, res[2], margin) {
        res[1] = a0;
    }
    if !obs.segment_blocked(res[n - 3], a1, margin) && !obs.segment_blocked(a1, p1, margin) {
        res[n - 2] = a1;
    }
    let mut best_pts = pts;
    let mut best_m = orig_m;
    let mut best_cost = orig_m.cost();
    let chunk = 8usize;
    let mut done = 0usize;
    while done < iters {
        let step = chunk.min(iters - done);
        fair_curve_preserving_ends(&mut res, obs, margin, step);
        done += step;
        let m = eval_with_end_tangents(&res, t0, t1, obs, margin);
        let c = m.cost();
        if c < best_cost {
            best_cost = c;
            best_m = m;
            best_pts = res.clone();
        }
    }
    (best_pts, best_m)
}
