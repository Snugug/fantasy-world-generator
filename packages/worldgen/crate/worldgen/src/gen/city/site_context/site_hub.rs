//! Rail station hub and axis placement split out of `layout_at.rs`.

use super::build_city_site_context_args::SiteBuild;
pub(crate) use super::site_hub_corridor::max_hub_from_center;
use crate::gen::city::geom_helpers::Pt;
use fmg_js::math;
use std::f64::consts::{PI, TAU};

impl SiteBuild<'_> {
    /// Part of `citySiteContextRoadConflictAt` (first half): the hub and axis of the station, before it
    /// is laid out (`railHubMeters`, `railHubAngleRad`, `railSideNormal`).
    pub(crate) fn city_site_context_road_conflict_at_site_hub(&mut self) {
        let base_r = self.base_radius_m;
        let center = self.q.center;
        let corridor = self.rail_corridors.first();
        let distinct_rail_branches = &self.distinct_rail_branches;
        let is_central_station = self.is_central_station;
        let max_from_center = max_hub_from_center(base_r, self.rail_is_through);
        let rail_hub_meters: Pt;
        let rail_hub_angle_rad: f64;
        if self.rail_is_through && (corridor.is_some() || distinct_rail_branches.len() >= 2) {
            // Align through/central station axis with the straightest pair of opposing branches
            let mut tang = corridor.map_or(self.rail_hub_angle_rad, |c| c.tangent_angle_rad);
            if distinct_rail_branches.len() >= 2 {
                let mut max_pair_diff = -1.0;
                let mut best_a = distinct_rail_branches[0];
                let mut best_b = distinct_rail_branches[1];
                for i in 0..distinct_rail_branches.len() {
                    for j in i + 1..distinct_rail_branches.len() {
                        let diff = math::atan2(
                            math::sin(distinct_rail_branches[i] - distinct_rail_branches[j]),
                            math::cos(distinct_rail_branches[i] - distinct_rail_branches[j]),
                        )
                        .abs();
                        if diff > max_pair_diff {
                            max_pair_diff = diff;
                            best_a = distinct_rail_branches[i];
                            best_b = distinct_rail_branches[j];
                        }
                    }
                }
                let cx_diff = math::cos(best_a) - math::cos(best_b);
                let cy_diff = math::sin(best_a) - math::sin(best_b);
                if math::hypot2(cx_diff, cy_diff) > 1e-4 {
                    tang = math::atan2(cy_diff, cx_diff);
                }
            }
            let ux = math::cos(tang);
            let uy = math::sin(tang);
            let nx = -uy;
            let ny = ux;
            let min_from_center = fmg_js::min(base_r * 0.24, 190.0);
            let bypass_d = if is_central_station {
                fmg_js::max(fmg_js::min(135.0, base_r * 0.42), fmg_js::min(base_r * 0.34, 600.0))
            } else {
                fmg_js::max(fmg_js::min(120.0, base_r * 0.40), fmg_js::min(base_r * 0.36, 620.0))
            }
            .clamp(min_from_center, max_from_center);
            let dry_clear_primary = if is_central_station { 28.0 } else { 20.0 };
            let est_span = if is_central_station { 360.0 } else { 245.0 };
            let mut best_cand: Option<(Pt, f64)> = None;
            let mut best_score = f64::NEG_INFINITY;

            // Pass 1: Keep near `rail_node` ONLY when `rail_node` sits inside the realized dry
            // urban core (`<= max_from_center` from `ctx.center`) AND has clear dry approach
            // corridors on BOTH throat ends.
            if let Some(rail_node) = self.rail_node {
                let mut best_d = f64::INFINITY;
                for across in [0.0, 30.0, -30.0, 60.0, -60.0, 100.0, -100.0, 150.0, -150.0, 220.0, -220.0, 300.0, -300.0] {
                    for along in [0.0, 60.0, -60.0, 120.0, -120.0] {
                        let px = rail_node[0] + nx * across + ux * along;
                        let py = rail_node[1] + ny * across + uy * along;
                        let dd = math::hypot2(across, along);
                        if dd >= best_d {
                            continue;
                        }
                        let dc = math::hypot2(px - center[0], py - center[1]);
                        if dc < min_from_center || dc > max_from_center {
                            continue;
                        }
                        if !self.q.is_dry(px, py, dry_clear_primary)
                            || !self.q.is_on_allowed_bank(px, py)
                            || !self.is_inside_dry(px, py)
                            || !self.station_corridor_dry(px, py, tang, est_span, est_span, 8.0, 14.0, true)
                        {
                            continue;
                        }
                        best_d = dd;
                        best_cand = Some(([px, py], tang));
                    }
                }
            }

            // Pass 2: Site cleanly inside the realized dry urban core around `ctx.center` with
            // verified dry throat-end and lead-in clearance on both sides, preferring alignment
            // with the rail corridor and proximity to the rail-facing side of the city.
            if best_cand.is_none() {
                let rail_ref = self.rail_node.unwrap_or([0.0, 0.0]);
                for &(span, corr_margin, lat_m, allow_tilt, check_plaza) in &[
                    (est_span, 8.0, 14.0, false, true),
                    (est_span, 6.0, 10.0, true, true),
                    (est_span, 6.0, 10.0, true, false),
                    (est_span * 0.72, 2.0, 0.0, true, false),
                ] {
                    let tilts: &[f64] = if allow_tilt {
                        &[0.0, 0.22, -0.22, 0.44, -0.44, 0.75, -0.75, 1.1, -1.1, PI * 0.5]
                    } else {
                        &[0.0]
                    };
                    for &mult in &[1.0, 0.78, 1.22, 0.58, 1.42] {
                        let r = (bypass_d * mult).clamp(min_from_center, max_from_center);
                        for k in 0..16 {
                            let a = tang + (k as f64) * (TAU / 16.0);
                            let px = center[0] + math::cos(a) * r;
                            let py = center[1] + math::sin(a) * r;
                            if !self.q.is_dry(px, py, 14.0)
                                || !self.q.is_on_allowed_bank(px, py)
                                || !self.is_inside_dry(px, py)
                            {
                                continue;
                            }
                            let d_harbor = match &self.harbor_waterfront {
                                Some(hw) => math::hypot2(px - hw.anchor_point[0], py - hw.anchor_point[1]),
                                None => 600.0,
                            };
                            let d_rail = math::hypot2(px - rail_ref[0], py - rail_ref[1]);
                            for &da in tilts {
                                let axis = tang + da;
                                if !self.station_corridor_dry(px, py, axis, span, span, corr_margin, lat_m, check_plaza) {
                                    continue;
                                }
                                let score = fmg_js::min(d_harbor, 700.0)
                                    - d_rail * 0.35
                                    - (mult - 1.0_f64).abs() * 240.0
                                    - da.abs() * 520.0;
                                if score > best_score {
                                    best_score = score;
                                    best_cand = Some(([px, py], axis));
                                }
                            }
                        }
                    }
                    if best_cand.is_some() {
                        break;
                    }
                }
            }

            // Pass 3: Tight-island fallback — keep hub strictly inside dry urban core.
            if best_cand.is_none() {
                'through_ring: for mult in [0.65, 1.0, 0.42, 1.3] {
                    let r = (bypass_d * mult).clamp(65.0, max_from_center);
                    for k in 0..16 {
                        let a = tang + (k as f64) * (TAU / 16.0);
                        let px = center[0] + math::cos(a) * r;
                        let py = center[1] + math::sin(a) * r;
                        if self.q.is_dry(px, py, 10.0) && self.q.is_on_allowed_bank(px, py) && self.is_inside_dry(px, py) {
                            best_cand = Some(([px, py], tang));
                            break 'through_ring;
                        }
                    }
                }
            }
            let (chosen_pt, chosen_axis) = best_cand.unwrap_or((
                [
                    center[0] + nx * fmg_js::min(140.0, base_r * 0.28),
                    center[1] + ny * fmg_js::min(140.0, base_r * 0.28),
                ],
                tang,
            ));
            rail_hub_meters = chosen_pt;
            rail_hub_angle_rad = math::atan2(math::sin(chosen_axis), math::cos(chosen_axis));
        } else {
            let term_d = fmg_js::max(130.0, fmg_js::min(base_r * 0.46, max_from_center));
            let in_bearing = self.rail_bearings.first().copied().unwrap_or(self.primary_axis_rad + PI * 0.25);
            let axis_for = |tangent: Option<f64>| -> f64 {
                let mut a = tangent.unwrap_or(in_bearing + PI);
                if math::cos(a - in_bearing) > 0.0 {
                    a += PI;
                }
                math::atan2(math::sin(a), math::cos(a))
            };
            let span_dry = |px: f64, py: f64, axis: f64, margin: f64| -> bool {
                self.station_corridor_dry(px, py, axis, 240.0, 60.0, margin, 10.0, true)
            };
            let mut best_pt: Option<Pt> = None;
            let mut best_score = f64::INFINITY;
            let mut best_ang = in_bearing;
            let mut best_tangent: Option<f64> = None;
            let mut best_span_ok = false;
            if let Some(corridor) = corridor.filter(|c| c.pts.len() >= 2) {
                for w in corridor.pts.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let seg_len = math::hypot2(b[0] - a[0], b[1] - a[1]);
                    let steps = fmg_js::max(1.0, (seg_len / 24.0).ceil());
                    let mut s = 0.0;
                    while s <= steps {
                        let t = s / steps;
                        s += 1.0;
                        let px = a[0] + (b[0] - a[0]) * t;
                        let py = a[1] + (b[1] - a[1]) * t;
                        if !self.q.is_dry(px, py, 16.0)
                            || !self.q.is_on_allowed_bank(px, py)
                            || !self.is_inside_dry(px, py)
                        {
                            continue;
                        }
                        let d_c = math::hypot2(px - center[0], py - center[1]);
                        if d_c < fmg_js::min(85.0, base_r * 0.20) || d_c > max_from_center {
                            continue;
                        }
                        let tang = math::atan2(b[1] - a[1], b[0] - a[0]);
                        let cand_axis = axis_for(Some(tang));
                        let span_ok = span_dry(px, py, cand_axis, 10.0);
                        let sc = match self.rail_node {
                            Some(rn) => (math::hypot2(px - rn[0], py - rn[1]) - 45.0).abs(),
                            None => (d_c - term_d).abs(),
                        };
                        if (span_ok && !best_span_ok) || (span_ok == best_span_ok && sc < best_score) {
                            best_span_ok = span_ok;
                            best_score = sc;
                            best_pt = Some([px, py]);
                            best_ang = math::atan2(py - center[1], px - center[0]);
                            best_tangent = Some(cand_axis);
                        }
                    }
                }
            }
            if !best_span_ok {
                let def_axis = axis_for(None);
                let ang_offsets = [0.0, 0.35, -0.35, 0.7, -0.7, 1.15, -1.15, 1.6, -1.6, 2.1, -2.1, 2.6, -2.6, PI];
                let rad_mults = [1.0, 0.72, 1.35, 0.48];
                'span_search: for &tilt in &[0.0, 0.28, -0.28, 0.56, -0.56, 0.9, -0.9] {
                    let cand_axis = def_axis + tilt;
                    for &mult in &rad_mults {
                        let r = (term_d * mult).clamp(75.0, max_from_center);
                        for &d_ang in &ang_offsets {
                            let a = in_bearing + d_ang;
                            let px = center[0] + math::cos(a) * r;
                            let py = center[1] + math::sin(a) * r;
                            if self.is_inside_dry(px, py) && span_dry(px, py, cand_axis, 8.0) {
                                best_pt = Some([px, py]);
                                best_ang = a;
                                best_tangent = Some(cand_axis);
                                best_span_ok = true;
                                break 'span_search;
                            }
                        }
                    }
                }
                if !best_span_ok && best_pt.is_none() {
                    'pt_search: for &mult in &rad_mults {
                        let r = (term_d * mult).clamp(65.0, max_from_center);
                        for &d_ang in &ang_offsets {
                            let a = in_bearing + d_ang;
                            let px = center[0] + math::cos(a) * r;
                            let py = center[1] + math::sin(a) * r;
                            if self.q.is_dry(px, py, 12.0) && self.q.is_on_allowed_bank(px, py) && self.is_inside_dry(px, py) {
                                best_pt = Some([px, py]);
                                best_ang = a;
                                best_tangent = None;
                                break 'pt_search;
                            }
                        }
                    }
                }
            }
            rail_hub_meters = best_pt.unwrap_or([
                center[0] + math::cos(best_ang) * fmg_js::min(term_d, base_r * 0.42),
                center[1] + math::sin(best_ang) * fmg_js::min(term_d, base_r * 0.42),
            ]);
            rail_hub_angle_rad = match best_tangent {
                Some(t) => math::atan2(math::sin(t), math::cos(t)),
                None => axis_for(None),
            };
        }
        self.rail_hub_meters = Some(rail_hub_meters);
        self.rail_hub_angle_rad = rail_hub_angle_rad;
        let rux = math::cos(rail_hub_angle_rad);
        let ruy = math::sin(rail_hub_angle_rad);
        let mut snx = -ruy;
        let mut sny = rux;
        let to_center_dot = (center[0] - rail_hub_meters[0]) * snx + (center[1] - rail_hub_meters[1]) * sny;
        if to_center_dot < 0.0 {
            snx = -snx;
            sny = -sny;
        }
        let side_probe_dist = if is_central_station { 44.0 } else { 26.0 };
        let px = rail_hub_meters[0] + snx * side_probe_dist;
        let py = rail_hub_meters[1] + sny * side_probe_dist;
        if self.q.is_in_water(px, py, 0.0) || !self.q.is_on_allowed_bank(px, py) {
            snx = -snx;
            sny = -sny;
        }
        self.rail_side_normal = [snx, sny];
    }
}
