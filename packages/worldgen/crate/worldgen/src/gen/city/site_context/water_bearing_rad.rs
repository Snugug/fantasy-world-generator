//! Port of packages/generator/src/city/site-context/water-bearing-rad.ts.

use super::build_city_site_context_args::SiteBuild;
use super::clip_world_ring_to_local_box::{clip_coords_to_local_runs, extract_route_bearing};
use super::get_world_water_index::{LocalRailCorridor, LocalRoadCorridor, RailStationMode};
use crate::core::{InstitutionKind, LandRouteSurface, RailServiceKind, RouteMedium};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};
use fmg_js::math;
use std::f64::consts::PI;

impl SiteBuild<'_> {
    /// Part of `buildCitySiteContext`: `distinctRailBranches`, `railBranchCount`, `railServiceCount`, `hasThroughAnglePair`, `railStationMode`, `shorelinePoints` and what goes with them.
    pub(crate) fn city_site_context_water_bearing_rad(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
        let sid = settlement.id as i64;
        let radius_m = self.radius_m;
        let probe_dist = self.probe_dist;
        // `allRoutesForCity`: the routes, then the rural routes.
        let all_routes_for_city = state.routes.iter().chain(state.rural_routes.iter().flatten());
        for route in all_routes_for_city {
            let is_from = route.from_settlement_id as i64 == sid;
            let is_to = route.to_settlement_id as i64 == sid;
            let passes_through = !is_from && !is_to && !route.cell_path.is_empty() && route.cell_path.contains(&settlement.cell_id);
            if !is_from && !is_to && !passes_through {
                continue;
            }
            if route.medium == RouteMedium::Rail && (is_from || is_to) {
                self.has_rail_endpoint = true;
            }

            let bearing =
                || extract_route_bearing(&route.coordinates, is_from, settlement.lon, settlement.lat, radius_m, probe_dist);

            if route.medium == RouteMedium::Sea || route.medium == RouteMedium::River {
                if is_from || is_to {
                    if let Some(b) = bearing() {
                        self.water_bearings.push(b);
                    }
                }
                continue;
            }

            if route.medium == RouteMedium::Airship {
                if is_from || is_to {
                    if let Some(b) = bearing() {
                        self.airship_bearings.push(b);
                    }
                }
                continue;
            }

            if route.medium == RouteMedium::Teleportation {
                if is_from || is_to {
                    if let Some(b) = bearing() {
                        self.teleport_bearings.push(b);
                    }
                }
                continue;
            }

            if route.medium != RouteMedium::Land && route.medium != RouteMedium::Rail {
                continue;
            }

            let mut runs = clip_coords_to_local_runs(
                &route.coordinates,
                settlement.lon,
                settlement.lat,
                self.m_per_deg_lon,
                self.m_per_deg_lat,
                self.clip_bound_m,
            );
            if runs.is_empty() {
                continue;
            }

            // Pick run passing closest to settlement center (0, 0)
            let mut best_run_idx = 0usize;
            let mut best_run_dist = f64::INFINITY;
            for (ri, run) in runs.iter().enumerate() {
                for w in run.windows(2) {
                    let d_sq = dist_point_to_segment_sq(0.0, 0.0, w[0][0], w[0][1], w[1][0], w[1][1]);
                    if d_sq < best_run_dist {
                        best_run_dist = d_sq;
                        best_run_idx = ri;
                    }
                }
            }
            let best_run: Vec<Pt> = runs.swap_remove(best_run_idx);

            if route.medium == RouteMedium::Land {
                let mut entry_ang: Option<f64> = if is_from || is_to { bearing() } else { None };
                if entry_ang.is_none() && best_run.len() >= 2 {
                    let first = best_run[0];
                    let last = best_run[best_run.len() - 1];
                    let end_pt = if math::hypot2(first[0], first[1]) >= math::hypot2(last[0], last[1]) { first } else { last };
                    entry_ang = Some(math::atan2(end_pt[1], end_pt[0]));
                }
                if let Some(entry_ang) = entry_ang {
                    self.land_bearings.push(entry_ang);
                    let surf: LandRouteSurface = route.surface.unwrap_or(LandRouteSurface::PavedRoad);
                    let width_m = match surf {
                        LandRouteSurface::PavedRoad => 12.0,
                        LandRouteSurface::UnpavedRoad => 7.5,
                        LandRouteSurface::Trail => 4.5,
                    };
                    self.incoming_roads.push(LocalRoadCorridor {
                        route_id: route.id,
                        pts: best_run,
                        surface: surf,
                        width_m,
                        entry_angle_rad: entry_ang,
                    });
                }
            } else {
                // Rail corridor: compute tangent at closest segment + exit angles
                let mut exit_angles: Vec<f64> = Vec::new();
                if is_from || is_to {
                    if let Some(b) = bearing() {
                        exit_angles.push(b);
                        self.rail_bearings.push(b);
                    }
                } else {
                    let p_first = best_run[0];
                    let p_last = best_run[best_run.len() - 1];
                    if math::hypot2(p_first[0], p_first[1]) > 40.0 {
                        let a0 = math::atan2(p_first[1], p_first[0]);
                        exit_angles.push(a0);
                        self.rail_bearings.push(a0);
                    }
                    if math::hypot2(p_last[0], p_last[1]) > 40.0 {
                        let a1 = math::atan2(p_last[1], p_last[0]);
                        exit_angles.push(a1);
                        self.rail_bearings.push(a1);
                    }
                }

                let mut tangent_angle_rad = exit_angles.first().copied().unwrap_or(0.0);
                let mut seg_min_sq = f64::INFINITY;
                for w in best_run.windows(2) {
                    let a = w[0];
                    let b = w[1];
                    let d_sq = dist_point_to_segment_sq(0.0, 0.0, a[0], a[1], b[0], b[1]);
                    if d_sq < seg_min_sq {
                        seg_min_sq = d_sq;
                        tangent_angle_rad = math::atan2(b[1] - a[1], b[0] - a[0]);
                    }
                }
                self.rail_corridors.push(LocalRailCorridor {
                    route_id: route.id,
                    pts: best_run,
                    tangent_angle_rad,
                    entry_angles: exit_angles,
                });
            }
        }
        // Classify rail station topology:
        // - 'central': multi-line junction (>= 3 angularly distinct rail branches OR >= 2 calling railServices)
        // - 'through': single line passing through (2 angularly distinct exits >= 50 deg apart)
        // - 'terminus': single-branch stub terminus
        let mut distinct_rail_branches: Vec<f64> = Vec::new();
        for &b in &self.rail_bearings {
            let matched = distinct_rail_branches.iter().any(|&u| math::atan2(math::sin(b - u), math::cos(b - u)).abs() < 0.45);
            if !matched {
                distinct_rail_branches.push(b);
            }
        }
        let rail_branch_count = distinct_rail_branches.len() as f64;
        // Passenger lines calling here (goods services run over the same track).
        let rail_service_count = state
            .rail_services
            .iter()
            .flatten()
            .filter(|sv| sv.kind != RailServiceKind::Goods && sv.station_ids.contains(&settlement.id))
            .count() as f64;
        let mut has_through_angle_pair = false;
        let rb = &self.rail_bearings;
        let mut i = 0;
        while i < rb.len() && !has_through_angle_pair {
            for j in i + 1..rb.len() {
                let diff = math::atan2(math::sin(rb[i] - rb[j]), math::cos(rb[i] - rb[j])).abs();
                if diff >= 0.85 {
                    has_through_angle_pair = true;
                    break;
                }
            }
            i += 1;
        }
        let mut rail_station_mode = RailStationMode::None;
        if self.has_rail_endpoint || settlement.institutions.iter().any(|inst| inst.kind == InstitutionKind::RailStation) {
            if rail_branch_count >= 3.0 || rail_service_count >= 2.0 {
                rail_station_mode = RailStationMode::Central;
            } else if has_through_angle_pair {
                rail_station_mode = RailStationMode::Through;
            } else {
                rail_station_mode = RailStationMode::Terminus;
            }
        }
        // Shoreline points & aggregate water bearing (check ocean/lakes & river banks cleanly)
        let mut shoreline_points: Vec<Pt> = Vec::new();
        let mut wx_sum = 0.0;
        let mut wy_sum = 0.0;
        let mut w_count = 0.0;
        if let Some(hw) = &self.harbor_waterfront {
            for &pt in &hw.shore_arc {
                shoreline_points.push(pt);
            }
            wx_sum += hw.water_normal[0] * 3.0;
            wy_sum += hw.water_normal[1] * 3.0;
            w_count += 3.0;
        }
        let base_r = self.base_radius_m;
        if !self.q.full_box_dry_land {
            for k in 0..24 {
                let a = (k as f64 / 24.0) * PI * 2.0;
                let ux = math::cos(a);
                let uy = math::sin(a);
                let mut frac = 0.2;
                while frac <= 1.2 {
                    let px = ux * base_r * frac;
                    let py = uy * base_r * frac;
                    if self.q.is_in_ocean_or_lake(px, py) {
                        let sx = ux * base_r * fmg_js::max(0.05, frac - 0.1);
                        let sy = uy * base_r * fmg_js::max(0.05, frac - 0.1);
                        shoreline_points.push([sx, sy]);
                        wx_sum += ux;
                        wy_sum += uy;
                        w_count += 1.0;
                        break;
                    }
                    frac += 0.2;
                }
            }
        }
        let water_bearing_rad = if w_count > 0.0 && math::hypot2(wx_sum, wy_sum) > 0.1 {
            Some(math::atan2(wy_sum, wx_sum))
        } else {
            self.harbor_waterfront.as_ref().map(|hw| math::atan2(hw.water_normal[1], hw.water_normal[0]))
        };
        // Build dryEnvelope by pulling ocean/lake water vertices — AND unbridged opposite-bank
        // vertices on single-bank wide-estuary cities — radially inward toward `q.center`!
        let [cx0, cy0] = self.q.center;
        let single_bank = self.q.is_single_bank_estuary();
        let dry_envelope: Vec<Pt> = if self.q.full_box_dry_land && !single_bank {
            self.envelope.clone()
        } else {
            self.envelope
                .iter()
                .map(|&[vx, vy]| {
                    let blocked = |x: f64, y: f64| -> bool {
                        self.q.is_in_ocean_or_lake(x, y)
                            || (single_bank && (self.q.is_in_river(x, y, 4.0) || !self.q.is_on_allowed_bank(x, y)))
                    };
                    if !blocked(vx, vy) {
                        return [vx, vy];
                    }
                    let mut lo = 0.05;
                    let mut hi = 1.0;
                    for _ in 0..10 {
                        let mid = (lo + hi) * 0.5;
                        let px = cx0 + (vx - cx0) * mid;
                        let py = cy0 + (vy - cy0) * mid;
                        if blocked(px, py) {
                            hi = mid;
                        } else {
                            lo = mid;
                        }
                    }
                    [cx0 + (vx - cx0) * lo, cy0 + (vy - cy0) * lo]
                })
                .collect()
        };
        // Keep `self.q.center` already resolved onto dry mainland by `resolve_dry_center_and_banks`.
        self.distinct_rail_branches = distinct_rail_branches;
        self.rail_branch_count = rail_branch_count;
        self.rail_service_count = rail_service_count;
        self.rail_station_mode = rail_station_mode;
        self.shoreline_points = shoreline_points;
        self.water_bearing_rad = water_bearing_rad;
        self.dry_envelope = dry_envelope;
    }
}
