//! Rail station hub and axis placement split out of `layout_at.rs`.

use super::build_city_site_context_args::SiteBuild;
pub(crate) use super::site_hub_corridor::max_hub_from_center;
use crate::gen::city::geom_helpers::Pt;
use std::f64::consts::{PI, TAU};

/// A through station's siting frame: its axis, the ring it is sited on, and how far it reaches out
/// along its axis to its throat ends (a along −axis, b along +axis).
struct ThroughFrame {
    tang: f64,
    u: Pt,
    n: Pt,
    min_from_center: f64,
    max_from_center: f64,
    bypass_d: f64,
    dry_clear_primary: f64,
    span: [f64; 2],
}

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

fn normalized(a: f64) -> f64 {
    f64::atan2(f64::sin(a), f64::cos(a))
}

impl SiteBuild<'_> {
    /// Part of `citySiteContextRoadConflictAt` (first half): the hub and axis of the station, before it
    /// is laid out (`railHubMeters`, `railHubAngleRad`, `railSideNormal`). `span`: how far the station
    /// reaches out to its throat ends (a, b) once a layout of it is known; until then an estimate.
    pub(crate) fn city_site_context_road_conflict_at_site_hub(&mut self, span: Option<[f64; 2]>) {
        let through = self.rail_is_through && (!self.rail_corridors.is_empty() || self.rail_topology.distinct_branches.len() >= 2);
        let (hub, axis) = if through { self.site_through_hub(span) } else { self.site_terminus_hub(span) };
        self.rail_hub_meters = Some(hub);
        self.rail_hub_angle_rad = axis;
        self.set_rail_side_normal(hub);
    }

    /// The side of the axis the town lies on (`railSideNormal`), turned where that side is wet.
    fn set_rail_side_normal(&mut self, hub: Pt) {
        let center = self.q.center;
        let (rux, ruy) = (f64::cos(self.rail_hub_angle_rad), f64::sin(self.rail_hub_angle_rad));
        let (mut snx, mut sny) = (-ruy, rux);
        if (center[0] - hub[0]) * snx + (center[1] - hub[1]) * sny < 0.0 {
            snx = -snx;
            sny = -sny;
        }
        let side_probe_dist = if self.is_central_station { 44.0 } else { 26.0 };
        let px = hub[0] + snx * side_probe_dist;
        let py = hub[1] + sny * side_probe_dist;
        if self.q.is_in_water(px, py, 0.0) || !self.q.is_on_allowed_bank(px, py) {
            snx = -snx;
            sny = -sny;
        }
        self.rail_side_normal = [snx, sny];
    }

    /// The through station's axis: the straightest pair of opposing branches, else the corridor's.
    fn through_tangent(&self) -> f64 {
        let branches = &self.rail_topology.distinct_branches;
        let mut tang = self.rail_corridors.first().map_or(self.rail_hub_angle_rad, |c| c.tangent_angle_rad);
        if branches.len() >= 2 {
            let mut max_pair_diff = -1.0;
            let (mut best_a, mut best_b) = (branches[0], branches[1]);
            for i in 0..branches.len() {
                for j in i + 1..branches.len() {
                    let diff = f64::atan2(f64::sin(branches[i] - branches[j]), f64::cos(branches[i] - branches[j])).abs();
                    if diff > max_pair_diff {
                        max_pair_diff = diff;
                        best_a = branches[i];
                        best_b = branches[j];
                    }
                }
            }
            let cx_diff = f64::cos(best_a) - f64::cos(best_b);
            let cy_diff = f64::sin(best_a) - f64::sin(best_b);
            if crate::math::len2(cx_diff, cy_diff) > 1e-4 {
                tang = f64::atan2(cy_diff, cx_diff);
            }
        }
        tang
    }

    /// A through (or central) station's hub and axis.
    fn site_through_hub(&self, span: Option<[f64; 2]>) -> (Pt, f64) {
        let base_r = self.base_radius_m;
        let is_central = self.is_central_station;
        let max_from_center = max_hub_from_center(base_r, self.rail_is_through);
        let tang = self.through_tangent();
        let min_from_center = f64::min(base_r * 0.24, 190.0);
        let bypass_d = if is_central {
            f64::max(f64::min(135.0, base_r * 0.42), f64::min(base_r * 0.34, 600.0))
        } else {
            f64::max(f64::min(120.0, base_r * 0.40), f64::min(base_r * 0.36, 620.0))
        }
        .clamp(min_from_center, max_from_center);
        let est_span = if is_central { 360.0 } else { 245.0 };
        let f = ThroughFrame {
            tang,
            u: [f64::cos(tang), f64::sin(tang)],
            n: [-f64::sin(tang), f64::cos(tang)],
            min_from_center,
            max_from_center,
            bypass_d,
            dry_clear_primary: if is_central { 28.0 } else { 20.0 },
            span: span.unwrap_or([est_span, est_span]),
        };
        let center = self.q.center;
        let (pt, axis) = self.through_near_node(&f).or_else(|| self.through_in_core(&f)).or_else(|| self.through_ring(&f)).unwrap_or((
            [center[0] + f.n[0] * f64::min(140.0, base_r * 0.28), center[1] + f.n[1] * f64::min(140.0, base_r * 0.28)],
            tang,
        ));
        (pt, normalized(axis))
    }

    /// Pass 1: keep near `rail_node` ONLY when `rail_node` sits inside the realized dry urban core
    /// (`<= max_from_center` from `ctx.center`) AND has clear dry approach corridors on BOTH throat ends.
    fn through_near_node(&self, f: &ThroughFrame) -> Option<(Pt, f64)> {
        let rail_node = self.rail_node?;
        let center = self.q.center;
        let mut best: Option<(Pt, f64)> = None;
        let mut best_d = f64::INFINITY;
        for across in [0.0, 30.0, -30.0, 60.0, -60.0, 100.0, -100.0, 150.0, -150.0, 220.0, -220.0, 300.0, -300.0] {
            for along in [0.0, 60.0, -60.0, 120.0, -120.0] {
                let px = rail_node[0] + f.n[0] * across + f.u[0] * along;
                let py = rail_node[1] + f.n[1] * across + f.u[1] * along;
                let dd = crate::math::len2(across, along);
                if dd >= best_d {
                    continue;
                }
                let dc = crate::math::len2(px - center[0], py - center[1]);
                if dc < f.min_from_center || dc > f.max_from_center {
                    continue;
                }
                if !self.q.is_dry(px, py, f.dry_clear_primary)
                    || !self.q.is_on_allowed_bank(px, py)
                    || !self.is_inside_dry(px, py)
                    || !self.station_corridor_dry(px, py, f.tang, f.span[0], f.span[1], 8.0, 14.0, true)
                {
                    continue;
                }
                best_d = dd;
                best = Some(([px, py], f.tang));
            }
        }
        best
    }

    /// Pass 2: site cleanly inside the realized dry urban core around `ctx.center` with verified dry
    /// throat-end and lead-in clearance on both sides, preferring alignment with the rail corridor
    /// and proximity to the rail-facing side of the city.
    fn through_in_core(&self, f: &ThroughFrame) -> Option<(Pt, f64)> {
        for &(scale, corr_margin, lat_m, allow_tilt, check_plaza) in &[
            (1.0, 8.0, 14.0, false, true),
            (1.0, 6.0, 10.0, true, true),
            (1.0, 6.0, 10.0, true, false),
            (0.72, 2.0, 0.0, true, false),
        ] {
            let tilts: &[f64] = if allow_tilt { &[0.0, 0.22, -0.22, 0.44, -0.44, 0.75, -0.75, 1.1, -1.1, PI * 0.5] } else { &[0.0] };
            let span = [f.span[0] * scale, f.span[1] * scale];
            let found = self.through_in_core_try(f, span, [corr_margin, lat_m], tilts, check_plaza);
            if found.is_some() {
                return found;
            }
        }
        None
    }

    /// One try of pass 2: the best-scored dry site on the core rings at the given clearances
    /// (corridor margin, lateral clearance).
    fn through_in_core_try(&self, f: &ThroughFrame, span: [f64; 2], [corr_margin, lat_m]: [f64; 2], tilts: &[f64], check_plaza: bool) -> Option<(Pt, f64)> {
        let center = self.q.center;
        let rail_ref = self.rail_node.unwrap_or([0.0, 0.0]);
        let mut best: Option<(Pt, f64)> = None;
        let mut best_score = f64::NEG_INFINITY;
        for &mult in &[1.0, 0.78, 1.22, 0.58, 1.42] {
            let r = (f.bypass_d * mult).clamp(f.min_from_center, f.max_from_center);
            for k in 0..16 {
                let a = f.tang + (k as f64) * (TAU / 16.0);
                let (px, py) = (center[0] + f64::cos(a) * r, center[1] + f64::sin(a) * r);
                if !self.q.is_dry(px, py, 14.0) || !self.q.is_on_allowed_bank(px, py) || !self.is_inside_dry(px, py) {
                    continue;
                }
                let d_harbor = self.harbor_waterfront.as_ref().map_or(600.0, |hw| crate::math::len2(px - hw.anchor_point[0], py - hw.anchor_point[1]));
                let d_rail = crate::math::len2(px - rail_ref[0], py - rail_ref[1]);
                for &da in tilts {
                    let axis = f.tang + da;
                    if !self.station_corridor_dry(px, py, axis, span[0], span[1], corr_margin, lat_m, check_plaza) {
                        continue;
                    }
                    let score = f64::min(d_harbor, 700.0) - d_rail * 0.35 - (mult - 1.0_f64).abs() * 240.0 - da.abs() * 520.0;
                    if score > best_score {
                        best_score = score;
                        best = Some(([px, py], axis));
                    }
                }
            }
        }
        best
    }

    /// Pass 3: tight-island fallback — keep the hub strictly inside the dry urban core.
    fn through_ring(&self, f: &ThroughFrame) -> Option<(Pt, f64)> {
        let center = self.q.center;
        for mult in [0.65, 1.0, 0.42, 1.3] {
            let r = (f.bypass_d * mult).clamp(65.0, f.max_from_center);
            for k in 0..16 {
                let a = f.tang + (k as f64) * (TAU / 16.0);
                let (px, py) = (center[0] + f64::cos(a) * r, center[1] + f64::sin(a) * r);
                if self.q.is_dry(px, py, 10.0) && self.q.is_on_allowed_bank(px, py) && self.is_inside_dry(px, py) {
                    return Some(([px, py], f.tang));
                }
            }
        }
        None
    }

    /// A terminus's hub and axis.
    fn site_terminus_hub(&self, span: Option<[f64; 2]>) -> (Pt, f64) {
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
        self.station_corridor_dry(px, py, axis, f.span_in, 60.0, margin, 10.0, true)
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
                    pick = TerminusPick { pt: Some([px, py]), ang: f64::atan2(py - center[1], px - center[0]), tangent: Some(cand_axis), span_ok };
                }
            }
        }
        pick
    }

    /// The terminus sited round the core off the corridor: a point whose span is dry on a tilted
    /// axis, else (with no point yet) any dry point.
    fn terminus_off_corridor(&self, f: &TerminusFrame, pick: TerminusPick) -> TerminusPick {
        let center = self.q.center;
        let def_axis = f.axis_for(None);
        let ang_offsets = [0.0, 0.35, -0.35, 0.7, -0.7, 1.15, -1.15, 1.6, -1.6, 2.1, -2.1, 2.6, -2.6, PI];
        let rad_mults = [1.0, 0.72, 1.35, 0.48];
        let ring = |mult: f64, floor: f64, d_ang: f64| {
            let (r, a) = ((f.term_d * mult).clamp(floor, f.max_from_center), f.in_bearing + d_ang);
            (center[0] + f64::cos(a) * r, center[1] + f64::sin(a) * r, a)
        };
        for &tilt in &[0.0, 0.28, -0.28, 0.56, -0.56, 0.9, -0.9] {
            let cand_axis = def_axis + tilt;
            for &mult in &rad_mults {
                for &d_ang in &ang_offsets {
                    let (px, py, a) = ring(mult, 75.0, d_ang);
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
