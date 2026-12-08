//! Port of packages/generator/src/city/street-networks/sample-adaptive-curve.ts.

use super::generate_street_network::StreetNetworkState;
use super::raw_street_line::angular_dist;
use crate::gen::city::geom_helpers::Pt;
use fmg_js::math;

/// `sampleAdaptiveCurve` (default `segs = 14`): a smooth C1 cubic Bézier leaving `p0` along
/// `startAng` and arriving collinearly at `p3` along `endAng`.
pub(crate) fn sample_adaptive_curve(p0: Pt, start_ang: f64, p3: Pt, end_ang: f64, segs: usize) -> Vec<Pt> {
    let chord_len = math::hypot2(p3[0] - p0[0], p3[1] - p0[1]);
    if chord_len < 4.0 || angular_dist(start_ang, end_ang) < 0.012 {
        return vec![p0, p3];
    }
    let h0 = chord_len * 0.40;
    let h3 = chord_len * 0.34;
    let p1: Pt = [p0[0] + math::cos(start_ang) * h0, p0[1] + math::sin(start_ang) * h0];
    let p2: Pt = [p3[0] - math::cos(end_ang) * h3, p3[1] - math::sin(end_ang) * h3];
    let mut pts: Vec<Pt> = Vec::with_capacity(segs + 1);
    for i in 0..=segs {
        let t = i as f64 / segs as f64;
        let u = 1.0 - t;
        let b0 = u * u * u;
        let b1 = 3.0 * u * u * t;
        let b2 = 3.0 * u * t * t;
        let b3 = t * t * t;
        pts.push([
            b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0],
            b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1],
        ]);
    }
    pts
}

impl StreetNetworkState {
    /// `rayToRectPerim`.
    pub(crate) fn ray_to_rect_perim(&self, angle_rad: f64) -> Pt {
        let lx = math::cos(angle_rad - self.primary_axis_rad);
        let ly = math::sin(angle_rad - self.primary_axis_rad);
        let tx = if lx.abs() > 1e-6 { self.rect_half_w / lx.abs() } else { f64::INFINITY };
        let ty = if ly.abs() > 1e-6 { self.rect_half_h / ly.abs() } else { f64::INFINITY };
        let t = fmg_js::min(tx, ty);
        self.rot_pt(lx * t, ly * t)
    }
}
