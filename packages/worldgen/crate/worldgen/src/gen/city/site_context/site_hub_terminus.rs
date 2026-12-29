//! Terminus station hub and axis placement split out of `site_hub.rs`.

use super::site_build::SiteBuild;
use super::site_hub::normalized;
use super::site_hub_corridor::max_hub_from_center;
use crate::gen::city::geom_helpers::Pt;
use std::f64::consts::PI;

/// A terminus's siting frame: the bearing its lines come in on, the distance it is sited at, and
/// how far it reaches out to its throat end.
struct TerminusFrame {
    in_bearing: f64,
    term_d: f64,
    max_from_center: f64,
    span_in: f64,
}

/// The terminus site found so far: its point, its axis (None: the default), and whether its span is dry.
#[derive(Default)]
struct TerminusPick {
    pt: Option<Pt>,
    ang: f64,
    tangent: Option<f64>,
    span_ok: bool,
}

impl TerminusFrame {
    /// The axis for a line along `tangent` (else straight out from the bearing lines come in on),
    /// pointing away from the way they come in.
    fn axis_for(&self, tangent: Option<f64>) -> f64 {
        let mut a = tangent.unwrap_or(self.in_bearing + PI);
        if f64::cos(a - self.in_bearing) > 0.0 {
            a += PI;
        }
        f64::atan2(f64::sin(a), f64::cos(a))
    }
}

impl SiteBuild<'_> {
    /// A terminus's hub and axis.
    pub(super) fn site_terminus_hub(&self, span: Option<[f64; 2]>) -> (Pt, f64) {
        let base_r = self.base_radius_m;
        let center = self.q.center;
        let max_from_center = max_hub_from_center(base_r, self.rail_is_through);
        let f = TerminusFrame {
            in_bearing: self.bearings.rail.first().copied().unwrap_or(self.primary_axis_rad + PI * 0.25),
            term_d: f64::max(130.0, f64::min(base_r * 0.46, max_from_center)),
            max_from_center,
            span_in: span.map_or(240.0, |[a, _]| a),
        };
        let mut pick = self.terminus_on_corridor(&f);
        if !pick.span_ok {
            pick = self.terminus_off_corridor(&f, pick);
        }
        let hub = pick.pt.unwrap_or([
            center[0] + f64::cos(pick.ang) * f64::min(f.term_d, base_r * 0.42),
            center[1] + f64::sin(pick.ang) * f64::min(f.term_d, base_r * 0.42),
        ]);
        (hub, pick.tangent.map_or_else(|| f.axis_for(None), normalized))
    }

    /// Whether the terminus's span (in along −axis, a buffer beyond) is dry at `(px, py)`.
    fn terminus_span_dry(&self, f: &TerminusFrame, px: f64, py: f64, axis: f64, margin: f64) -> bool {
        self.station_corridor_dry([px, py], axis, [f.span_in, 60.0], margin, 10.0, true)
    }

    /// The terminus sited on the rail corridor: the dry point best placed, preferring one whose span is dry.
    fn terminus_on_corridor(&self, f: &TerminusFrame) -> TerminusPick {
        let (base_r, center) = (self.base_radius_m, self.q.center);
        let mut pick = TerminusPick { ang: f.in_bearing, ..TerminusPick::default() };
        let mut best_score = f64::INFINITY;
        let Some(corridor) = self.rail_corridors.first().filter(|c| c.pts.len() >= 2) else { return pick };
        for w in corridor.pts.windows(2) {
            let (a, b) = (w[0], w[1]);
            let steps = f64::max(1.0, (crate::math::len2(b[0] - a[0], b[1] - a[1]) / 24.0).ceil());
            let mut s = 0.0;
            while s <= steps {
                let t = s / steps;
                s += 1.0;
                let (px, py) = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t);
                if !self.q.is_dry(px, py, 16.0) || !self.q.is_on_allowed_bank(px, py) || !self.is_inside_dry(px, py) {
                    continue;
                }
                let d_c = crate::math::len2(px - center[0], py - center[1]);
                if d_c < f64::min(85.0, base_r * 0.20) || d_c > f.max_from_center {
                    continue;
                }
                let cand_axis = f.axis_for(Some(f64::atan2(b[1] - a[1], b[0] - a[0])));
                let span_ok = self.terminus_span_dry(f, px, py, cand_axis, 10.0);
                let sc = match self.rail_node {
                    Some(rn) => (crate::math::len2(px - rn[0], py - rn[1]) - 45.0).abs(),
                    None => (d_c - f.term_d).abs(),
                };
                if (span_ok && !pick.span_ok) || (span_ok == pick.span_ok && sc < best_score) {
                    best_score = sc;
                    pick = TerminusPick {
                        pt: Some([px, py]),
                        ang: f64::atan2(py - center[1], px - center[0]),
                        tangent: Some(cand_axis),
                        span_ok,
                    };
                }
            }
        }
        pick
    }

    /// The terminus sited round the core off the corridor: a point whose span is dry on a tilted
    /// axis oriented toward the rail landing, else (with no point yet) any dry point.
    fn terminus_off_corridor(&self, f: &TerminusFrame, pick: TerminusPick) -> TerminusPick {
        let center = self.q.center;
        let rail_ref = self.rail_node.unwrap_or([0.0, 0.0]);
        let def_axis = f.axis_for(None);
        let d_center_rail = crate::math::len2(rail_ref[0] - center[0], rail_ref[1] - center[1]);
        let ring_bearing = if d_center_rail > 160.0 {
            f64::atan2(rail_ref[1] - center[1], rail_ref[0] - center[0])
        } else {
            f.in_bearing
        };
        let ang_offsets = [0.0, 0.35, -0.35, 0.7, -0.7, 1.15, -1.15, 1.6, -1.6, 2.1, -2.1, 2.6, -2.6, PI];
        let rad_mults = [1.0, 0.72, 1.35, 0.48];
        let ring = |mult: f64, floor: f64, d_ang: f64| {
            let (r, a) = ((f.term_d * mult).clamp(floor, f.max_from_center), ring_bearing + d_ang);
            (center[0] + f64::cos(a) * r, center[1] + f64::sin(a) * r, a)
        };
        for &tilt in &[0.0, 0.28, -0.28, 0.56, -0.56, 0.9, -0.9] {
            for &mult in &rad_mults {
                for &d_ang in &ang_offsets {
                    let (px, py, a) = ring(mult, 75.0, d_ang);
                    let base_axis = if crate::math::len2(rail_ref[0] - px, rail_ref[1] - py) > 260.0 {
                        f64::atan2(rail_ref[1] - py, rail_ref[0] - px) + PI
                    } else {
                        def_axis
                    };
                    let cand_axis = base_axis + tilt;
                    if self.is_inside_dry(px, py) && self.terminus_span_dry(f, px, py, cand_axis, 8.0) {
                        return TerminusPick { pt: Some([px, py]), ang: a, tangent: Some(cand_axis), span_ok: true };
                    }
                }
            }
        }
        if pick.pt.is_some() {
            return pick;
        }
        for &mult in &rad_mults {
            for &d_ang in &ang_offsets {
                let (px, py, a) = ring(mult, 65.0, d_ang);
                if self.q.is_dry(px, py, 12.0) && self.q.is_on_allowed_bank(px, py) && self.is_inside_dry(px, py) {
                    return TerminusPick { pt: Some([px, py]), ang: a, tangent: None, span_ok: false };
                }
            }
        }
        pick
    }
}
