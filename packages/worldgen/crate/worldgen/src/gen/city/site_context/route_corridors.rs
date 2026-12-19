//! The routes meeting a settlement, read into bearings and local road and rail corridors
//! (the route loop of water-bearing-rad.ts).

use super::build_city_site_context_args::SiteBuild;
use super::clip_world_ring_to_local_box::{clip_coords_to_local_runs, extract_route_bearing};
use super::get_world_water_index::{LocalRailCorridor, LocalRoadCorridor};
use crate::core::{LandRouteSurface, Route, RouteMedium};
use crate::gen::city::geom_helpers::{dist_point_to_segment_sq, Pt};

/// How a route meets the settlement: as its start, as its end, or neither (passing through).
#[derive(Clone, Copy)]
struct RouteEnd {
    is_from: bool,
    is_to: bool,
}

impl RouteEnd {
    /// Whether the route starts or ends at the settlement.
    fn is_endpoint(self) -> bool {
        self.is_from || self.is_to
    }
}

/// The clipped run passing closest to the settlement centre (0, 0), taken out of `runs`.
fn take_run_closest_to_center(mut runs: Vec<Vec<Pt>>) -> Vec<Pt> {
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
    runs.swap_remove(best_run_idx)
}

impl SiteBuild<'_> {
    /// Reads every route (then every rural route) that starts, ends or passes through the settlement.
    pub(super) fn collect_route_corridors(&mut self) {
        let state = self.state;
        let settlement = self.settlement;
        let sid = settlement.id as i64;
        // `allRoutesForCity`: the routes, then the rural routes.
        let all_routes_for_city = state.routes.iter().chain(state.rural_routes.iter().flatten());
        for route in all_routes_for_city {
            let is_from = route.from_settlement_id as i64 == sid;
            let is_to = route.to_settlement_id as i64 == sid;
            let passes_through = !is_from && !is_to && !route.cell_path.is_empty() && route.cell_path.contains(&settlement.cell_id);
            if !is_from && !is_to && !passes_through {
                continue;
            }
            self.collect_route(route, RouteEnd { is_from, is_to });
        }
    }

    /// The bearing the route leaves the settlement on, measured past the probe distance.
    fn route_bearing(&self, route: &Route, end: RouteEnd) -> Option<f64> {
        let settlement = self.settlement;
        extract_route_bearing(&route.coordinates, end.is_from, settlement.lon, settlement.lat, self.radius_m, self.probe_dist)
    }

    /// Records one route: a bearing for water, air and teleport routes, a corridor for land and rail.
    fn collect_route(&mut self, route: &Route, end: RouteEnd) {
        let settlement = self.settlement;
        if route.medium == RouteMedium::Rail && end.is_endpoint() {
            self.has_rail_endpoint = true;
        }
        if self.push_off_land_bearing(route, end) {
            return;
        }

        if route.medium != RouteMedium::Land && route.medium != RouteMedium::Rail {
            return;
        }

        let runs = clip_coords_to_local_runs(
            &route.coordinates,
            settlement.lon,
            settlement.lat,
            self.m_per_deg_lon,
            self.m_per_deg_lat,
            self.clip_bound_m,
        );
        if runs.is_empty() {
            return;
        }

        // Pick run passing closest to settlement center (0, 0)
        let best_run: Vec<Pt> = take_run_closest_to_center(runs);

        if route.medium == RouteMedium::Land {
            self.push_incoming_road(route, end, best_run);
        } else {
            self.push_rail_corridor(route, end, best_run);
        }
    }

    /// Sea, river, airship and teleport routes only give a bearing, and only at their endpoints.
    /// Returns whether the route was one of those (and so is done with).
    fn push_off_land_bearing(&mut self, route: &Route, end: RouteEnd) -> bool {
        if route.medium == RouteMedium::Sea || route.medium == RouteMedium::River {
            if end.is_endpoint() {
                if let Some(b) = self.route_bearing(route, end) {
                    self.bearings.water.push(b);
                }
            }
            return true;
        }

        if route.medium == RouteMedium::Airship {
            if end.is_endpoint() {
                if let Some(b) = self.route_bearing(route, end) {
                    self.bearings.airship.push(b);
                }
            }
            return true;
        }

        if route.medium == RouteMedium::Teleportation {
            if end.is_endpoint() {
                if let Some(b) = self.route_bearing(route, end) {
                    self.bearings.teleport.push(b);
                }
            }
            return true;
        }
        false
    }

    /// A land route becomes an incoming road, entering along its bearing or its farther run end.
    fn push_incoming_road(&mut self, route: &Route, end: RouteEnd, best_run: Vec<Pt>) {
        let mut entry_ang: Option<f64> = if end.is_endpoint() { self.route_bearing(route, end) } else { None };
        if entry_ang.is_none() && best_run.len() >= 2 {
            let first = best_run[0];
            let last = best_run[best_run.len() - 1];
            let end_pt = if crate::math::len2(first[0], first[1]) >= crate::math::len2(last[0], last[1]) { first } else { last };
            entry_ang = Some(f64::atan2(end_pt[1], end_pt[0]));
        }
        if let Some(entry_ang) = entry_ang {
            self.bearings.land.push(entry_ang);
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
    }

    /// The angles a rail route leaves on (also pushed onto `rail_bearings`): its bearing at an
    /// endpoint, else each run end more than 40 m out.
    fn rail_exit_angles(&mut self, route: &Route, end: RouteEnd, best_run: &[Pt]) -> Vec<f64> {
        let mut exit_angles: Vec<f64> = Vec::new();
        if end.is_endpoint() {
            if let Some(b) = self.route_bearing(route, end) {
                exit_angles.push(b);
                self.bearings.rail.push(b);
            }
        } else {
            let p_first = best_run[0];
            let p_last = best_run[best_run.len() - 1];
            if crate::math::len2(p_first[0], p_first[1]) > 40.0 {
                let a0 = f64::atan2(p_first[1], p_first[0]);
                exit_angles.push(a0);
                self.bearings.rail.push(a0);
            }
            if crate::math::len2(p_last[0], p_last[1]) > 40.0 {
                let a1 = f64::atan2(p_last[1], p_last[0]);
                exit_angles.push(a1);
                self.bearings.rail.push(a1);
            }
        }
        exit_angles
    }

    /// Rail corridor: compute tangent at closest segment + exit angles
    fn push_rail_corridor(&mut self, route: &Route, end: RouteEnd, best_run: Vec<Pt>) {
        let exit_angles = self.rail_exit_angles(route, end, &best_run);

        let mut tangent_angle_rad = exit_angles.first().copied().unwrap_or(0.0);
        let mut seg_min_sq = f64::INFINITY;
        for w in best_run.windows(2) {
            let a = w[0];
            let b = w[1];
            let d_sq = dist_point_to_segment_sq(0.0, 0.0, a[0], a[1], b[0], b[1]);
            if d_sq < seg_min_sq {
                seg_min_sq = d_sq;
                tangent_angle_rad = f64::atan2(b[1] - a[1], b[0] - a[0]);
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
