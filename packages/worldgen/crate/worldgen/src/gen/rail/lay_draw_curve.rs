//! Curve sampling and minimum-radius checks for `lay_draw`.

use std::f64::consts::PI;

use crate::core::geo::haversine_meters;
use crate::gen::rail::lay_rules::ARC_STEP_RAD;
use crate::math::{clamp_acos, dot};

/// Where a curve round a bend leaves the chord before (`fa`) and meets the one after (`fb`);
/// its inner points live in `Draw::cand_pts` to avoid per-trial heap allocations.
#[derive(Clone, Copy)]
pub(crate) struct CurveSpan {
    pub(crate) fa: f64,
    pub(crate) fb: f64,
}

/// Tightest radius of a drawn curve, m: each inner point's shorter piece over the angle it turns.
pub(crate) fn tightest_radius(planet_radius: f64, pts: &[[f64; 2]]) -> f64 {
    let mut best = f64::INFINITY;
    let mut k = 1;
    while k + 1 < pts.len() {
        let [x0, y0] = pts[k - 1];
        let [x1, y1] = pts[k];
        let [x2, y2] = pts[k + 1];
        k += 1;
        let cos_lat = f64::cos((y1 * PI) / 180.0);
        let ax = (x1 - x0) * cos_lat;
        let ay = y1 - y0;
        let bx = (x2 - x1) * cos_lat;
        let by = y2 - y1;
        let la = (ax * ax + ay * ay).sqrt();
        let lb = (bx * bx + by * by).sqrt();
        if la == 0.0 || lb == 0.0 {
            continue;
        }
        let turn = clamp_acos(dot([ax, ay], [bx, by]) / (la * lb));
        if turn <= 1e-6 {
            continue;
        }
        let piece = f64::min(haversine_meters(x0, y0, x1, y1, planet_radius), haversine_meters(x1, y1, x2, y2, planet_radius));
        best = f64::min(best, piece / turn);
    }
    best
}

/// Inner points of the quadratic Bézier p0–ctrl–p2 written into `out` (cleared first), placed so
/// the heading turns at most ARC_STEP_RAD between them.
pub(crate) fn bezier_by_angle_into(p0: [f64; 2], ctrl: [f64; 2], p2: [f64; 2], out: &mut Vec<[f64; 2]>) {
    let cos_lat = f64::cos((ctrl[1] * PI) / 180.0);
    let at = |t: f64| -> [f64; 2] {
        let u = 1.0 - t;
        [u * u * p0[0] + 2.0 * u * t * ctrl[0] + t * t * p2[0], u * u * p0[1] + 2.0 * u * t * ctrl[1] + t * t * p2[1]]
    };
    let dir_at = |t: f64| -> [f64; 2] {
        let dx = (2.0 * (1.0 - t) * (ctrl[0] - p0[0]) + 2.0 * t * (p2[0] - ctrl[0])) * cos_lat;
        let dy = 2.0 * (1.0 - t) * (ctrl[1] - p0[1]) + 2.0 * t * (p2[1] - ctrl[1]);
        let l = (dx * dx + dy * dy).sqrt();
        if l > 0.0 {
            [dx / l, dy / l]
        } else {
            [0.0, 0.0]
        }
    };
    out.clear();
    const FINE: usize = 256;
    let cos_arc = f64::cos(ARC_STEP_RAD);
    let mut last = dir_at(0.0);
    let mut prev_t = 0.0;
    for k in 1..FINE {
        let t = k as f64 / FINE as f64;
        let d = dir_at(t);
        let dot_v = crate::math::clamp_nan_hi(dot(d, last), -1.0, 1.0);
        // `acos` is strictly decreasing on [-1, 1], so it is only worked out inside the 1e-12 band at the step.
        let stepped = if dot_v < cos_arc - 1e-12 {
            true
        } else if dot_v > cos_arc + 1e-12 {
            false
        } else {
            f64::acos(dot_v) >= ARC_STEP_RAD
        };
        // Emit the point half way (in angle) between the last kept tangent and here, once the step is full.
        if stepped {
            out.push(at((prev_t + t) / 2.0));
            last = d;
            prev_t = t;
        }
    }
    out.push(at((prev_t + 1.0) / 2.0));
}
