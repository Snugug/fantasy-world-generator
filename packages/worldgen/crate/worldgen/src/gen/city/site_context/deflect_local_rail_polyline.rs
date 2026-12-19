//! Port of packages/generator/src/city/site-context/deflect-local-rail-polyline.ts.

use super::build_city_site_context_args::SiteBuild;
use super::push_gate_entry::avg_angle;
use super::rail_approach_solver::solve_city_rail_approaches;
use super::rail_bank_guard::guard_same_bank_rail_branch;
use super::station_throat::{guard_rail_plaza_and_harbor, StationThroat};
use crate::core::InstitutionKind;
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use crate::gen::city::station_layout::on_station_footprint;
use std::f64::consts::PI;

impl SiteBuild<'_> {
    /// The polyline with every segment that comes near the city cut into steps of at most
    /// `max_step` metres (36 steps at most); segments well outside are kept whole.
    fn subdivide_near_city(&self, raw_pts: &[Pt], max_step: f64) -> Vec<Pt> {
        let city_keep_bound = self.base_radius_m * 1.25;
        let mut sub: Vec<Pt> = vec![[raw_pts[0][0], raw_pts[0][1]]];
        for w in raw_pts.windows(2) {
            let a = w[0];
            let b = w[1];
            let s_min_x = if a[0] < b[0] { a[0] } else { b[0] };
            let s_max_x = if a[0] > b[0] { a[0] } else { b[0] };
            let s_min_y = if a[1] < b[1] { a[1] } else { b[1] };
            let s_max_y = if a[1] > b[1] { a[1] } else { b[1] };
            if s_max_x < -city_keep_bound || s_min_x > city_keep_bound || s_max_y < -city_keep_bound || s_min_y > city_keep_bound {
                sub.push([b[0], b[1]]);
                continue;
            }
            let len = crate::math::len2(b[0] - a[0], b[1] - a[1]);
            let steps = f64::max(1.0, f64::min(36.0, (len / max_step).ceil()));
            let mut s = 1.0;
            while s <= steps {
                let t = s / steps;
                sub.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
                s += 1.0;
            }
        }
        sub
    }

    /// `deflectLocalRailPolyline(rawPts)`.
    fn deflect_local_rail_polyline(&self, raw_pts: &[Pt]) -> Vec<Pt> {
        if raw_pts.len() < 2 {
            return raw_pts.to_vec();
        }
        let mut min_d2 = f64::INFINITY;
        for w in raw_pts.windows(2) {
            let d2 = dist_point_to_segment_sq(0.0, 0.0, w[0][0], w[0][1], w[1][0], w[1][1]);
            if d2 < min_d2 {
                min_d2 = d2;
            }
        }
        let rail_deflect_radius_m = self.rail_deflect_radius_m;
        let visit_thresh = if self.rail_hub_meters.is_some() && rail_deflect_radius_m > 0.0 {
            f64::min(260.0, rail_deflect_radius_m * 0.28)
        } else {
            0.0
        };
        let should_deflect = self.rail_hub_meters.is_some() && rail_deflect_radius_m > 0.0 && min_d2 <= visit_thresh * visit_thresh;

        let max_step = if should_deflect { f64::max(24.0, f64::min(38.0, rail_deflect_radius_m / 24.0)) } else { 42.0 };
        let mut sub = self.subdivide_near_city(raw_pts, max_step);
        if should_deflect {
            if let Some([hx, hy]) = self.rail_hub_meters {
                let deflect_r = rail_deflect_radius_m;
                for p in sub.iter_mut() {
                    let r = crate::math::len2(p[0], p[1]);
                    if r < deflect_r {
                        let w = 0.5 * (1.0 + f64::cos((PI * r) / deflect_r));
                        p[0] += w * hx;
                        p[1] += w * hy;
                    }
                }
                let mut guarded =
                    guard_same_bank_rail_branch(&self.q, sub, [hx, hy], deflect_r.max(self.base_radius_m * 1.15));
                guard_rail_plaza_and_harbor(&self.q, &mut guarded, raw_pts, self.base_radius_m, self.harbor_waterfront.as_ref());
                return guarded;
            }
        }
        let hub = self.rail_hub_meters.unwrap_or(self.q.center);
        let mut guarded =
            guard_same_bank_rail_branch(&self.q, sub, hub, self.rail_deflect_radius_m.max(self.base_radius_m * 1.15));
        guard_rail_plaza_and_harbor(&self.q, &mut guarded, raw_pts, self.base_radius_m, self.harbor_waterfront.as_ref());
        guarded
    }

    /// `isClearOfMajorCorridors(px, py, roadClearM)`.
    fn is_clear_of_major_corridors(&self, px: f64, py: f64, road_clear_m: f64) -> bool {
        let center = self.q.center;
        let road_clear_sq = road_clear_m * road_clear_m;
        for g in &self.road_gate_entries {
            let ux = f64::cos(g.angle_rad);
            let uy = f64::sin(g.angle_rad);
            let inner_r = f64::max(60.0, f64::min(self.base_radius_m * 0.23, 260.0));
            let ax = center[0] + ux * inner_r;
            let ay = center[1] + uy * inner_r;
            if dist_point_to_segment_sq(px, py, ax, ay, g.pos[0], g.pos[1]) < road_clear_sq {
                return false;
            }
        }
        let rail_clear_sq = (road_clear_m + 10.0) * (road_clear_m + 10.0);
        for pts in &self.deflected_rail_corridors {
            for w in pts.windows(2) {
                let a = w[0];
                let b = w[1];
                if dist_point_to_segment_sq(px, py, a[0], a[1], b[0], b[1]) < rail_clear_sq {
                    return false;
                }
            }
        }
        true
    }

    /// `pickDistinctDryHub(preferredAngle, radiiFrac, maxRadiusM, minClearanceM, marginM)`.
    pub(crate) fn pick_distinct_dry_hub(
        &self,
        preferred_angle: f64,
        radii_frac: &[f64],
        max_radius_m: f64,
        min_clearance_m: f64,
        margin_m: f64,
    ) -> Pt {
        let center = self.q.center;
        let base_r = self.base_radius_m;
        let angle_offsets = [
            0.0, 0.28, -0.28, 0.56, -0.56, 0.88, -0.88, 1.25, -1.25, 1.65, -1.65, 2.1, -2.1, 2.6, -2.6, PI,
        ];
        // Primary pass: strictly off-road (outside the 68m arcane sigil + road width), clear of rail corridors,
        // clear of concentric ring radii, clear of rivers, and well-separated from other hubs
        for &frac in radii_frac {
            let dist = f64::max(95.0, f64::min(base_r * frac, max_radius_m));
            for off in angle_offsets {
                let a = preferred_angle + off;
                let px = center[0] + f64::cos(a) * dist;
                let py = center[1] + f64::sin(a) * dist;
                if !self.q.is_dry(px, py, margin_m) || !self.is_inside_dry(px, py) {
                    continue;
                }
                if self.used_hub_positions.iter().any(|u| crate::math::len2(u[0] - px, u[1] - py) < min_clearance_m) {
                    continue;
                }
                if !self.is_clear_of_major_corridors(px, py, 88.0) {
                    continue;
                }
                if on_station_footprint(self.station_layout.as_ref(), px, py, 60.0, false) {
                    continue;
                }
                return [px, py];
            }
        }
        // Secondary pass: relax road-corridor clearance slightly while keeping dry land & hub separation
        for &frac in radii_frac {
            let dist = f64::max(95.0, f64::min(base_r * frac, max_radius_m));
            for off in angle_offsets {
                let a = preferred_angle + off;
                let px = center[0] + f64::cos(a) * dist;
                let py = center[1] + f64::sin(a) * dist;
                if !self.q.is_dry(px, py, f64::max(14.0, margin_m * 0.65)) || !self.is_inside_dry(px, py) {
                    continue;
                }
                if self.used_hub_positions.iter().any(|u| crate::math::len2(u[0] - px, u[1] - py) < min_clearance_m * 0.8) {
                    continue;
                }
                return [px, py];
            }
        }
        // Relaxed separation pass
        for &frac in radii_frac {
            let dist = f64::max(80.0, f64::min(base_r * frac, max_radius_m));
            for off in angle_offsets {
                let a = preferred_angle + off;
                let px = center[0] + f64::cos(a) * dist;
                let py = center[1] + f64::sin(a) * dist;
                if !self.q.is_dry(px, py, 10.0) || !self.is_inside_dry(px, py) {
                    continue;
                }
                return [px, py];
            }
        }
        let fallback_r = f64::min(base_r * 0.35, max_radius_m);
        [center[0] + f64::cos(preferred_angle) * fallback_r, center[1] + f64::sin(preferred_angle) * fallback_r]
    }

    /// The station throat the overworld line is bent through, when the station has one.
    fn station_throat(&self) -> Option<StationThroat> {
        match (&self.station_layout, self.rail_node, self.rail_hub_meters) {
            (Some(lay), Some(rail_node), Some(rail_hub))
                if self.rail_deflect_radius_m > 0.0 && (lay.throat_ends_m.a > 0.0 || lay.throat_ends_m.b > 0.0) =>
            {
                let throat_ends = lay.throat_ends_m;
                let sx = rail_hub[0] - rail_node[0];
                let sy = rail_hub[1] - rail_node[1];
                let axis_to_a = lay.axis_rad + PI;
                let lead = 60.0;
                let bend = f64::max(320.0, 1.5 * f64::max(throat_ends.a, throat_ends.b));
                Some(StationThroat {
                    cx: rail_node[0],
                    cy: rail_node[1],
                    sx,
                    sy,
                    bell_r: f64::max(self.rail_deflect_radius_m, 2.5 * crate::math::len2(sx, sy)),
                    hx: rail_hub[0],
                    hy: rail_hub[1],
                    ux: f64::cos(axis_to_a),
                    uy: f64::sin(axis_to_a),
                    la: throat_ends.a,
                    lb: throat_ends.b,
                    lead,
                    bend,
                    reach: f64::max(throat_ends.a, throat_ends.b) + lead + bend,
                })
            }
            _ => None,
        }
    }

    /// The rail corridors bent onto the hub one by one: through the station throat when there
    /// is one, else by the plain radial deflection.
    fn deflect_rail_corridors(&self) -> Vec<Vec<Pt>> {
        let station_throat: Option<StationThroat> = self.station_throat();
        let mut deflected_rail_corridors: Vec<Vec<Pt>> = Vec::new();
        for corr in &self.rail_corridors {
            if corr.pts.len() < 2 {
                continue;
            }
            if let Some(st) = &station_throat {
                deflected_rail_corridors.extend(st.deflect_through_throat(
                    &self.q,
                    &corr.pts,
                    self.base_radius_m,
                    self.harbor_waterfront.as_ref(),
                ));
            } else {
                deflected_rail_corridors.push(self.deflect_local_rail_polyline(&corr.pts));
            }
        }
        deflected_rail_corridors
    }

    /// The skyport hub, placed uphill or toward the airship routes on distinct dry ground.
    fn place_skyport_hub(&mut self) {
        let settlement = self.settlement;
        self.skyport_hub_meters = None;
        self.skyport_deflect_radius_m = 0.0;
        let has_airship_hub =
            !self.bearings.airship.is_empty() || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::Skyport);
        if has_airship_hub {
            let pref = avg_angle(&self.bearings.airship, self.uphill_angle_rad);
            let hub = self.pick_distinct_dry_hub(
                pref,
                &[0.50, 0.34, 0.65, 0.48],
                1_080.0,
                f64::max(160.0, f64::min(520.0, self.base_radius_m * 0.26)),
                34.0,
            );
            self.skyport_hub_meters = Some(hub);
            self.skyport_deflect_radius_m =
                f64::min(9_200.0, f64::max(self.base_radius_m * 1.25, crate::math::len2(hub[0], hub[1]) * 2.45));
            self.used_hub_positions.push(hub);
        }
    }

    /// Part of `buildCitySiteContext`: `deflectedRailCorridors`, `deflectLocalRailPolyline`, `throatEnds`, `stationThroat`, `throatSide`, `ontoAxis` and what goes with them.
    pub(crate) fn city_site_context_deflect_local_rail_polyline(&mut self) {
        // Single-source-of-truth dry minimum-radius railway approach solver shared by Rust city
        // generation (`deflected_rail_corridors`) and TS tile compilation (`transitHubs.railApproaches`).
        if let Some((approaches, deflected)) = solve_city_rail_approaches(self) {
            self.rail_approaches = Some(approaches);
            self.deflected_rail_corridors = deflected;
        } else {
            self.rail_approaches = None;
            self.deflected_rail_corridors = self.deflect_rail_corridors();
        }
        self.place_skyport_hub();
    }
}
