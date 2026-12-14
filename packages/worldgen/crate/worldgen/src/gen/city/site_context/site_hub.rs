//! Rail station hub and axis placement split out of `layout_at.rs`.

use super::build_city_site_context_args::SiteBuild;
use crate::gen::city::geom_helpers::Pt;
use fmg_js::math;
use std::f64::consts::PI;

impl SiteBuild<'_> {
    /// Part of `citySiteContextRoadConflictAt` (first half): the hub and axis of the station, before it
    /// is laid out (`railHubMeters`, `railHubAngleRad`, `railSideNormal`).
    pub(crate) fn city_site_context_road_conflict_at_site_hub(&mut self) {
        let base_r = self.base_radius_m;
        let center = self.q.center;
        let corridor = self.rail_corridors.first();
        let distinct_rail_branches = &self.distinct_rail_branches;
        let is_central_station = self.is_central_station;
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
            let bypass_d = if is_central_station {
                fmg_js::max(fmg_js::min(135.0, base_r * 0.42), fmg_js::min(base_r * 0.34, 680.0))
            } else {
                fmg_js::max(fmg_js::min(120.0, base_r * 0.40), fmg_js::min(base_r * 0.36, 720.0))
            };
            let dry_clear_primary = if is_central_station { 36.0 } else { 24.0 };
            let mut best_cand: Option<Pt> = None;
            let mut best_score = f64::NEG_INFINITY;
            if let Some(rail_node) = self.rail_node {
                let min_from_center = fmg_js::min(base_r * 0.3, 220.0);
                let mut best_d = f64::INFINITY;
                for across in [0.0, 30.0, -30.0, 60.0, -60.0, 100.0, -100.0, 150.0, -150.0, 220.0, -220.0, 300.0, -300.0, 420.0, -420.0] {
                    for along in [0.0, 60.0, -60.0, 120.0, -120.0] {
                        let px = rail_node[0] + nx * across + ux * along;
                        let py = rail_node[1] + ny * across + uy * along;
                        let dd = math::hypot2(across, along);
                        if dd >= best_d {
                            continue;
                        }
                        if math::hypot2(px - center[0], py - center[1]) < min_from_center {
                            continue;
                        }
                        if !self.q.is_dry(px, py, dry_clear_primary)
                            || !self.q.is_on_allowed_bank(px, py)
                            || !self.is_inside_dry(px, py)
                        {
                            continue;
                        }
                        best_d = dd;
                        best_cand = Some([px, py]);
                    }
                }
            }
            let dry_clears: &[f64] = if best_cand.is_some() {
                &[]
            } else if is_central_station {
                &[dry_clear_primary, 24.0]
            } else {
                &[dry_clear_primary]
            };
            for &dry_clear in dry_clears {
                for mult in [1.0, 0.78, 1.22, 0.56] {
                    for side in [1.0, -1.0] {
                        for along in [0.0, 75.0, -75.0] {
                            let px = center[0] + nx * bypass_d * mult * side + ux * along;
                            let py = center[1] + ny * bypass_d * mult * side + uy * along;
                            if !self.q.is_dry(px, py, dry_clear)
                                || !self.q.is_on_allowed_bank(px, py)
                                || !self.is_inside_dry(px, py)
                            {
                                continue;
                            }
                            let d_harbor = match &self.harbor_waterfront {
                                Some(hw) => math::hypot2(px - hw.anchor_point[0], py - hw.anchor_point[1]),
                                None => 500.0,
                            };
                            let score = fmg_js::min(d_harbor, 900.0) - (mult - 1.0f64).abs() * 400.0 - (along as f64).abs() * 0.4;
                            if score > best_score {
                                best_score = score;
                                best_cand = Some([px, py]);
                            }
                        }
                    }
                    if best_cand.is_some() {
                        break;
                    }
                }
                if best_cand.is_some() {
                    break;
                }
            }
            if best_cand.is_none() {
                for side in [1.0, -1.0] {
                    let px = center[0] + nx * bypass_d * 0.5 * side;
                    let py = center[1] + ny * bypass_d * 0.5 * side;
                    if self.q.is_dry(px, py, 10.0) && self.q.is_on_allowed_bank(px, py) {
                        best_cand = Some([px, py]);
                        break;
                    }
                }
            }
            if best_cand.is_none() {
                'through_ring: for mult in [0.65, 1.0, 1.4, 0.4] {
                    let r = (bypass_d * mult).clamp(65.0, base_r * 0.82);
                    for k in 0..16 {
                        let a = tang + (k as f64) * (std::f64::consts::TAU / 16.0);
                        let px = center[0] + math::cos(a) * r;
                        let py = center[1] + math::sin(a) * r;
                        if self.q.is_dry(px, py, 12.0) && self.q.is_on_allowed_bank(px, py) && self.is_inside_dry(px, py) {
                            best_cand = Some([px, py]);
                            break 'through_ring;
                        }
                    }
                }
            }
            rail_hub_meters = best_cand.unwrap_or([
                center[0] + nx * fmg_js::min(140.0, base_r * 0.28),
                center[1] + ny * fmg_js::min(140.0, base_r * 0.28),
            ]);
            rail_hub_angle_rad = tang;
        } else {
            let term_d = fmg_js::max(130.0, fmg_js::min(base_r * 0.46, 920.0));
            let in_bearing = self.rail_bearings.first().copied().unwrap_or(self.primary_axis_rad + PI * 0.25);
            let axis_for = |tangent: Option<f64>| -> f64 {
                let mut a = tangent.unwrap_or(in_bearing + PI);
                if math::cos(a - in_bearing) > 0.0 {
                    a += PI;
                }
                math::atan2(math::sin(a), math::cos(a))
            };
            let span_dry = |px: f64, py: f64, axis: f64, margin: f64| -> bool {
                let ux = math::cos(axis);
                let uy = math::sin(axis);
                for s in [-165.0, -90.0, 0.0, 55.0] {
                    let sx = px + ux * s;
                    let sy = py + uy * s;
                    if !self.q.is_dry(sx, sy, margin) || !self.q.is_on_allowed_bank(sx, sy) {
                        return false;
                    }
                }
                true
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
                        if !self.q.is_dry(px, py, 18.0)
                            || !self.q.is_on_allowed_bank(px, py)
                            || !self.is_inside_dry(px, py)
                        {
                            continue;
                        }
                        let d_c = math::hypot2(px - center[0], py - center[1]);
                        if d_c < fmg_js::min(85.0, base_r * 0.20) || d_c > base_r * 0.78 {
                            continue;
                        }
                        let tang = math::atan2(b[1] - a[1], b[0] - a[0]);
                        let span_ok = span_dry(px, py, axis_for(Some(tang)), 14.0);
                        let sc = match self.rail_node {
                            Some(rn) => (math::hypot2(px - rn[0], py - rn[1]) - 45.0).abs(),
                            None => (d_c - term_d).abs(),
                        };
                        if (span_ok && !best_span_ok) || (span_ok == best_span_ok && sc < best_score) {
                            best_span_ok = span_ok;
                            best_score = sc;
                            best_pt = Some([px, py]);
                            best_ang = math::atan2(py - center[1], px - center[0]);
                            best_tangent = Some(tang);
                        }
                    }
                }
            }
            if !best_span_ok {
                let def_axis = axis_for(None);
                let ang_offsets = [0.0, 0.35, -0.35, 0.7, -0.7, 1.15, -1.15, 1.6, -1.6, 2.1, -2.1, 2.6, -2.6, PI];
                let rad_mults = [1.0, 0.72, 1.35, 1.75, 0.48];
                'span_search: for &mult in &rad_mults {
                    let r = (term_d * mult).clamp(75.0, base_r * 0.82);
                    for &d_ang in &ang_offsets {
                        let a = in_bearing + d_ang;
                        let px = center[0] + math::cos(a) * r;
                        let py = center[1] + math::sin(a) * r;
                        if self.is_inside_dry(px, py) && span_dry(px, py, def_axis, 14.0) {
                            best_pt = Some([px, py]);
                            best_ang = a;
                            best_tangent = None;
                            best_span_ok = true;
                            break 'span_search;
                        }
                    }
                }
                if !best_span_ok && best_pt.is_none() {
                    'pt_search: for &mult in &rad_mults {
                        let r = (term_d * mult).clamp(65.0, base_r * 0.85);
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
            rail_hub_angle_rad = axis_for(best_tangent);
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
